import { dexCardEvidence } from "../dex/form-evidence.mjs";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import printedNames from "../preparation/printed-names.json" with { type: "json" };
import setReleaseDates from "../preparation/set-release-dates.json" with { type: "json" };

const promoIds = [109, 110, 111, 112].map((n) => "zh-hans/swsh-chinese-promos/" + n);
const fold = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .trim();
export const normalizeNumber = (value) =>
  fold(value)
    .replace(/\s/g, "")
    .replace(/(^|\/)0+(?=\d)/g, "$1");
export function catalogCard(record) {
  if (record.original_name?.trim()) return { ...record, name: record.original_name.trim() };
  if (
    promoIds.includes(record.printing_id) &&
    (!record.name || fold(record.name) === "pikachu v-union")
  )
    return {
      ...record,
      name: "皮卡丘V-UNION",
      english_name: "Pikachu V-UNION",
      name_source: "https://www.pokemon.cn/tcg/product/15977.html",
    };
  return record;
}
export const hasNativeScript = (text) =>
  /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(text ?? "");
export function displayCard(record) {
  const card = catalogCard(record);
  const printed = Object.hasOwn(printedNames, card.printing_id) && printedNames[card.printing_id];
  if (!printed || !["ja", "zh-Hans"].includes(card.language) || hasNativeScript(card.name))
    return card;
  return {
    ...card,
    name: printed,
    original_name: printed,
    english_name: card.english_name || card.name,
  };
}
const localizedSearch = [
  ...Object.entries(printedNames).map(([id, name]) => [id, fold(name)]),
  ...promoIds.map((id) => [id, "皮卡丘v-union"]),
];
const referenceKey = /^[a-f0-9]{32}$/;
const cachedReferenceFile = /^s1_480_([a-f0-9]{32})\.avif$/;
const emptyReferenceIndex = { keys: new Set() };
const fromRow = (row) => (row ? displayCard(JSON.parse(row.record)) : null);
export class Catalog {
  dexPrintings() {
    if (!this.ready) return null;
    if (!this.dexPrintingIndex) {
      const printings = new Map();
      const page = this.db.prepare(
        "SELECT printing_id, record FROM cards WHERE printing_id > ? ORDER BY printing_id LIMIT 512",
      );
      let after = "";
      for (;;) {
        const rows = page.all(after);
        for (const row of rows) {
          const evidence = dexCardEvidence(JSON.parse(row.record));
          if (evidence) printings.set(row.printing_id, evidence);
        }
        if (rows.length < 512) break;
        after = rows.at(-1).printing_id;
      }
      this.dexPrintingIndex = printings;
    }
    return this.dexPrintingIndex;
  }
  constructor(dataDir) {
    this.file = path.join(dataDir, "catalog.sqlite3");
    this.images = path.join(dataDir, "images");
    this.pending = new Map();
  }
  get ready() {
    return existsSync(this.file);
  }
  get db() {
    if (!this.connection) {
      const db = new DatabaseSync(this.file, { readOnly: true });
      db.function("set_release_date", { deterministic: true }, (id) =>
        Object.hasOwn(setReleaseDates, id) ? setReleaseDates[id] : null,
      );
      this.connection = db;
    }
    return this.connection;
  }
  get(id) {
    return this.ready && typeof id === "string"
      ? fromRow(this.db.prepare("SELECT record FROM cards WHERE printing_id=?").get(id))
      : null;
  }
  cachedReferences() {
    try {
      const directory = statSync(this.images, { bigint: true });
      const revision = `${directory.ino}/${directory.mtimeNs}/${directory.ctimeNs}`;
      if (revision !== this.referenceIndex?.revision) {
        const keys = new Set(
          readdirSync(this.images, { withFileTypes: true }).flatMap((entry) => {
            const key = entry.isFile() && cachedReferenceFile.exec(entry.name)?.[1];
            return key ? [key] : [];
          }),
        );
        this.referenceIndex = { revision, keys };
      }
      return this.referenceIndex;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) throw error;
      this.referenceIndex = null;
      return emptyReferenceIndex;
    }
  }
  search(query = "", options = {}) {
    if (!this.ready) return [];
    const refs = this.cachedReferences();
    const filters = [],
      params = [];
    for (const key of ["language", "painting_id", "set_id"])
      if (options[key]) {
        filters.push(key + "=?");
        params.push(options[key]);
      }
    if (options.printing_ids) {
      filters.push("printing_id IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(options.printing_ids));
    }
    if (options.number) {
      filters.push("(number=? OR number_short=?)");
      const n = normalizeNumber(options.number);
      params.push(n, n);
    }
    for (const term of fold(query).slice(0, 150).split(/\s+/).filter(Boolean).slice(0, 8)) {
      const localizedIds = localizedSearch
        .filter(([, name]) => name.includes(term))
        .map(([id]) => id);
      if (localizedIds.length) {
        filters.push("(instr(search_text,?) OR printing_id IN (SELECT value FROM json_each(?)))");
        params.push(term, JSON.stringify(localizedIds));
      } else {
        filters.push("instr(search_text,?)");
        params.push(term);
      }
    }
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 40)),
      offset = Math.max(0, Number(options.offset) || 0);
    return this.db
      .prepare(
        "SELECT record FROM cards WHERE " +
          (filters.join(" AND ") || "1") +
          " ORDER BY printing_id != ?, set_release_date(set_id) DESC, printing_id LIMIT ? OFFSET ?",
      )
      .all(...params, fold(query), Math.trunc(limit), Math.trunc(offset))
      .map((row) => {
        const record = fromRow(row);
        const image_status = refs.keys.has(record.image_id)
          ? "local"
          : !options.offline && referenceKey.test(record.image_id ?? "")
            ? "remote"
            : "unavailable";
        return { ...record, image_status };
      });
  }

  async image(id, variant, offline) {
    const card = this.get(id);
    const key = variant ? card?.variants?.find((v) => v.id === variant)?.image_id : card?.image_id;
    return this.imageByKey(key, offline);
  }
  async artReference(id, variant, painting, offline) {
    const card = id ? this.get(id) : null;
    if (id && !card) return null;
    if (variant) return card ? this.image(id, variant, offline) : null;
    const own = await this.imageByKey(card?.image_id, true);
    if (own) return own;
    const group = id ? card.painting_id : painting;
    let remoteKey = referenceKey.test(card?.image_id ?? "") ? card.image_id : null;
    if (group && this.ready) {
      const cached = this.cachedReferences().keys;
      const siblings = this.db
        .prepare(
          "SELECT json_extract(record, '$.image_id') AS image_id FROM cards WHERE painting_id=? ORDER BY language != ?, printing_id",
        )
        .all(group, card?.language ?? "");
      for (const { image_id } of siblings) {
        if (!remoteKey && referenceKey.test(image_id ?? "")) remoteKey = image_id;
        if (image_id === card?.image_id || !cached.has(image_id)) continue;
        const sibling = await this.imageByKey(image_id, true);
        if (sibling) return sibling;
      }
    }
    // At most one public reference is fetched when the local group has no image.
    return offline ? null : this.imageByKey(remoteKey, false);
  }
  async imageByKey(key, offline) {
    if (!referenceKey.test(key || "")) return null;
    const target = path.join(this.images, `s1_480_${key}.avif`);
    try {
      return await readFile(target);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (offline) return null;
    if (!this.pending.has(key))
      this.pending.set(
        key,
        this.download(key, target).finally(() => this.pending.delete(key)),
      );
    return this.pending.get(key);
  }
  async download(key, target) {
    try {
      const r = await fetch(`https://img.cardcorpus.com/s1/480/${key}.avif`, {
        signal: AbortSignal.timeout(8000),
        redirect: "error",
        cache: "no-store",
      });
      if (!r.ok || Number(r.headers.get("content-length")) > 4 * 1024 * 1024) return null;
      const chunks = [];
      let total = 0;
      for await (const part of r.body) {
        total += part.byteLength;
        if (total > 4 * 1024 * 1024) return null;
        chunks.push(part);
      }
      const bytes = Buffer.concat(chunks);
      if (
        bytes.toString("ascii", 4, 8) !== "ftyp" ||
        !["avif", "avis"].includes(bytes.toString("ascii", 8, 12))
      )
        return null;
      await mkdir(this.images, { recursive: true });
      const tmp = target + "." + randomUUID() + ".tmp";
      await writeFile(tmp, bytes);
      await rename(tmp, target);
      return bytes;
    } catch {
      return null;
    }
  }
}
