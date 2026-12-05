import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { displayCard } from "./catalog.mjs";

const artColumn =
  "COALESCE(json_extract(card,'$.painting_id'),'print:' || json_extract(card,'$.printing_id'))";
const policies = new Set(["all", "ask", "skip"]);
function id(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
    throw Error("Некорректный идентификатор экземпляра.");
  return value.toLowerCase();
}
function unpack(row) {
  return row ? { ...row, card: displayCard(JSON.parse(row.card)) } : null;
}
export class Store {
  constructor(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dir, "collection.sqlite3"));
    this.db.exec(`PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS copies(id TEXT PRIMARY KEY,created INTEGER NOT NULL,painting_id TEXT NOT NULL,printing_id TEXT,language TEXT,card TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,copy_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS duplicate_outcomes(id TEXT PRIMARY KEY,result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS copies_printing ON copies(printing_id);
      CREATE INDEX IF NOT EXISTS copies_catalog_painting ON copies(${artColumn});`);
  }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  all() {
    return this.db.prepare("SELECT * FROM copies ORDER BY created DESC,id DESC").all().map(unpack);
  }
  recentPrintingIds() {
    return this.db
      .prepare(
        "SELECT printing_id FROM copies WHERE printing_id IS NOT NULL GROUP BY printing_id ORDER BY MAX(created) DESC, printing_id LIMIT 24",
      )
      .all()
      .map((row) => row.printing_id);
  }
  get(uid) {
    return unpack(this.db.prepare("SELECT * FROM copies WHERE id=?").get(id(uid)));
  }
  option(key, fallback = null) {
    const row = this.db.prepare("SELECT value FROM settings WHERE key=?").get(key);
    return row ? JSON.parse(row.value) : fallback;
  }
  put(key, value) {
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(key, JSON.stringify(value));
  }
  preferences(changes = null) {
    if (changes)
      return this.transaction(() => {
        if ("duplicate_policy" in changes) {
          if (!policies.has(changes.duplicate_policy)) throw Error("Выбери правило для повторов.");
          this.put("duplicate_policy", changes.duplicate_policy);
        }
        if ("scan_language" in changes) {
          if (!["", "en", "ja", "zh-Hans"].includes(changes.scan_language))
            throw Error("Выбери язык стопки.");
          this.put("scan_language", changes.scan_language);
        }
        if ("split_languages" in changes)
          this.put("preferences", {
            ...this.option("preferences", {}),
            split_languages: !!changes.split_languages,
          });
        return this.preferences();
      });
    const policy = this.option("duplicate_policy", "all");
    return {
      ...this.option("preferences", {}),
      scan_language: this.option("scan_language", ""),
      duplicate_policy: policies.has(policy) ? policy : "all",
    };
  }
  add(card, input) {
    const requestId = id(input.request_id);
    return this.transaction(() => {
      const previous = this.db.prepare("SELECT copy_id FROM requests WHERE id=?").get(requestId);
      if (previous) return this.get(previous.copy_id);
      const printing = card.printing_id,
        artOnly = !!input.art_only;
      let painting = card.painting_id || "print:" + printing;
      if (input.duplicate_of != null) {
        const original = this.get(input.duplicate_of);
        if (
          !input.allow_duplicate ||
          !original ||
          original.card.printing_id !== printing ||
          !original.printing_id !== artOnly
        )
          throw Error("Исходный экземпляр изменился.");
        card = original.card;
        painting = original.painting_id;
      }
      if (input.allow_duplicate === true)
        this.db.prepare("DELETE FROM duplicate_outcomes WHERE id=?").run(requestId);
      else {
        const prior = this.db
          .prepare("SELECT result FROM duplicate_outcomes WHERE id=?")
          .get(requestId);
        if (prior) return JSON.parse(prior.result);
        const policy = this.preferences().duplicate_policy;
        if (input.check_duplicates === true && policy !== "all") {
          const match = this.db
            .prepare(
              `SELECT *,count(*) OVER() AS n FROM copies WHERE ${artOnly ? artColumn : "printing_id"}=? ORDER BY created DESC,id DESC LIMIT 1`,
            )
            .get(artOnly ? painting : printing);
          if (match) {
            const { n, ...row } = match;
            const result = {
              disposition: policy === "ask" ? "confirm_duplicate" : "skipped",
              duplicate_count: n,
              match: artOnly ? "art" : "printing",
              existing: unpack(row),
            };
            this.db
              .prepare("INSERT INTO duplicate_outcomes VALUES (?,?)")
              .run(requestId, JSON.stringify(result));
            return result;
          }
        }
      }
      const uid = randomUUID();
      this.db
        .prepare("INSERT INTO copies VALUES(?,?,?,?,?,?)")
        .run(
          uid,
          Date.now(),
          painting,
          artOnly ? null : printing,
          artOnly ? null : card.language,
          JSON.stringify(card),
        );
      this.db.prepare("INSERT INTO requests VALUES(?,?)").run(requestId, uid);
      return this.get(uid);
    });
  }
  remove(uid) {
    return !!this.db.prepare("DELETE FROM copies WHERE id=?").run(id(uid)).changes;
  }
  edit(uid, card, group) {
    return this.transaction(() => {
      if (!this.get(uid)) throw Error("Экземпляр уже удалён.");
      if (card)
        this.db
          .prepare("UPDATE copies SET printing_id=?,language=?,painting_id=?,card=? WHERE id=?")
          .run(
            card.printing_id,
            card.language,
            card.painting_id || "print:" + card.printing_id,
            JSON.stringify(card),
            uid,
          );
      else {
        if (typeof group !== "string" || !group.trim() || group.length > 300)
          throw Error("Выбери стопку.");
        this.db.prepare("UPDATE copies SET painting_id=? WHERE id=?").run(group, uid);
      }
      return this.get(uid);
    });
  }
  resolve(uid, card) {
    return this.transaction(() => {
      this.db
        .prepare(
          "UPDATE copies SET printing_id=?,language=?,card=? WHERE id=? AND printing_id IS NULL AND json_extract(card,'$.painting_id')=?",
        )
        .run(
          card.printing_id,
          card.language,
          JSON.stringify(card),
          id(uid),
          card.painting_id ?? null,
        );
      return this.get(uid);
    });
  }
  backup() {
    return this.transaction(() => ({
      format: "pokelocal",
      version: 1,
      copies: this.db.prepare("SELECT * FROM copies ORDER BY created,id").all().map(unpack),
      settings: Object.fromEntries(
        this.db
          .prepare("SELECT * FROM settings")
          .all()
          .map((r) => [r.key, JSON.parse(r.value)]),
      ),
    }));
  }
  restore(data) {
    if (
      data?.format !== "pokelocal" ||
      data.version !== 1 ||
      !Array.isArray(data.copies) ||
      !data.settings ||
      Array.isArray(data.settings) ||
      typeof data.settings !== "object"
    )
      throw Error("Нужна резервная копия Картотеки версии 1.");
    return this.transaction(() => {
      this.db.exec(
        "DELETE FROM copies; DELETE FROM requests; DELETE FROM duplicate_outcomes; DELETE FROM settings;",
      );
      const put = this.db.prepare("INSERT INTO copies VALUES(?,?,?,?,?,?)");
      for (const row of data.copies) {
        if (
          !Number.isSafeInteger(row?.created) ||
          typeof row.painting_id !== "string" ||
          typeof row.card?.printing_id !== "string" ||
          (row.printing_id != null && row.printing_id !== row.card.printing_id)
        )
          throw Error("Повреждена запись карты.");
        put.run(
          id(row.id),
          row.created,
          row.painting_id,
          row.printing_id ?? null,
          row.language ?? null,
          JSON.stringify(row.card),
        );
      }
      for (const [key, value] of Object.entries(data.settings)) this.put(key, value);
      return { restored: true };
    });
  }
}
