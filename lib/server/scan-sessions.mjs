import { captureEntryLabels } from "../capture-entry.mjs";
import {
  parseDiagnostic,
  PRINTING_UNRESOLVED,
  sanitizeDiagnostic,
} from "../recognition/diagnostic.mjs";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const slug = "[\\p{L}\\p{N}._+~-]+";
const printingId = new RegExp(`^${slug}/${slug}/${slug}$`, "u");
const paintingId = new RegExp(`^(?:${slug}|print:${slug}/${slug}/${slug})$`, "u");
const scanStatuses = ["exact", "art", "ambiguous", "unknown", "error", "busy", "cancelled"];
const manualActions = new Set([
  "confirm",
  "choose_printing",
  "choose_art",
  "skip",
  "plus",
  "minus",
  "undo",
  "unsupported",
  "error",
]);
const actionKinds = [...manualActions, "add", "resolve", "remove"];
const reasons = new Set([
  "no_card",
  "card_cut_off",
  "multiple_cards",
  "visual_mismatch",
  "no_confident_match",
  "printing_unconfirmed",
  "check_language",
  "choose_printing",
  "busy",
  "cancelled",
  "unavailable",
  "invalid_request",
  "recognition_error",
]);
const error = (status, message) => Object.assign(Error(message), { status });
const key = Symbol.for("pokelocal.scan-sessions");
const value = (type, input) =>
  typeof input === "string" && input.length <= 160 && type.test(input) ? input : null;
export const validSessionId = (id) => typeof id === "string" && uuid.test(id);
export function scanEventId(input) {
  const num = typeof input === "string" && /^\d+$/u.test(input) ? Number(input) : input;
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}
const duration = (start, end) => Math.max(0, end - start);
const fields = `id, kind, at_ms, scan_event_id, status, reason, elapsed_ms,
  printing_id, painting_id, selected_language, http_status, print_evidence, copy_id,
  capture_samples, glare_score, peak_glare_score, capture_entry, diagnostic`;
const eventTables =
  "events LEFT JOIN scan_capture USING(id) LEFT JOIN scan_entry USING(id) LEFT JOIN scan_diagnostic USING(id)";
function publicEvent(row) {
  if (!row) return row;
  const { diagnostic: raw, ...event } = row;
  const diagnostic = parseDiagnostic(raw);
  return diagnostic ? { ...event, diagnostic } : event;
}
const countKeys = (keys) => Object.fromEntries(keys.map((item) => [item, 0]));
const previewKeys = ["empty", "settling", "presentations"];
const captureKeys = ["attempts", "manual", "discarded", "submitted"];
function validCounters(input, keys) {
  return (
    input &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    keys.every((key) => Number.isSafeInteger(input[key]) && input[key] >= 0)
  );
}

function validPreview(preview) {
  if (!validCounters(preview, previewKeys)) return false;
  const capture = preview.capture;
  if (capture === undefined) return Object.keys(preview).length === previewKeys.length;
  return (
    Object.keys(preview).length === previewKeys.length + 1 &&
    validCounters(capture, captureKeys) &&
    Object.keys(capture).length === captureKeys.length &&
    capture.manual <= capture.attempts &&
    capture.discarded + capture.submitted <= capture.attempts
  );
}
const eventKeys = new Set(["kind", "scan_event_id", "printing_id", "painting_id", "request_id"]);

export function getScanSessions(directory) {
  if (globalThis[key]?.directory !== directory) {
    globalThis[key]?.journal.close();
    globalThis[key] = { directory, journal: new ScanSessions(directory) };
  }
  return globalThis[key].journal;
}

export class ScanSessions {
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, "scan-sessions.sqlite3");
    closeSync(openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 1500;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, device TEXT NOT NULL, mode TEXT NOT NULL, version TEXT NOT NULL,
        started_at_ms INTEGER NOT NULL, ended_at_ms INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
        kind TEXT NOT NULL, at_ms INTEGER NOT NULL, scan_event_id INTEGER REFERENCES events(id),
        status TEXT, reason TEXT, elapsed_ms INTEGER, printing_id TEXT, painting_id TEXT,
        selected_language TEXT, http_status INTEGER, print_evidence TEXT, copy_id TEXT, dedupe TEXT,
        UNIQUE(session_id, dedupe)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scan_capture (
        id INTEGER PRIMARY KEY REFERENCES events(id), capture_samples INTEGER NOT NULL,
        glare_score INTEGER NOT NULL, peak_glare_score INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scan_entry (
        id INTEGER PRIMARY KEY REFERENCES events(id), capture_entry TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scan_diagnostic (
        id INTEGER PRIMARY KEY REFERENCES events(id), diagnostic TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS session_preview (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id),
        empty INTEGER NOT NULL, settling INTEGER NOT NULL, presentations INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS session_capture (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id),
        attempts INTEGER NOT NULL, manual INTEGER NOT NULL,
        discarded INTEGER NOT NULL, submitted INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS scan_sessions_start ON sessions(started_at_ms DESC, id DESC);
      CREATE INDEX IF NOT EXISTS scan_events_session ON events(session_id,id DESC);
    `);
    this.put = this.db.prepare(`
      INSERT INTO events(session_id,kind,at_ms,scan_event_id,status,reason,elapsed_ms,printing_id,
        painting_id,selected_language,http_status,print_evidence,copy_id,dedupe)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session_id,dedupe) DO NOTHING RETURNING id
    `);
  }
  close() {
    this.db.close();
  }
  session(row) {
    return { ...row, state: row.ended_at_ms === null ? "active" : "completed" };
  }
  open(device, mode, version) {
    if (!["stack", "single"].includes(mode)) throw error(400, "Выбери стопку или один кадр.");
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO sessions VALUES (?,?,?,?,?,NULL)")
      .run(id, device, mode, version, Date.now());
    return this.lookup(id);
  }
  lookup(id) {
    if (!validSessionId(id)) throw error(404, "Сеанс не найден.");
    const row = this.db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
    if (!row) throw error(404, "Сеанс не найден.");
    return this.session(row);
  }
  owner(id, device) {
    const session = this.lookup(id);
    if (session.device !== device) throw error(403, "Этот сеанс открыт на другом устройстве.");
    return session;
  }
  end(id, device, preview) {
    const session = this.owner(id, device);
    if (preview !== undefined && !validPreview(preview))
      throw error(400, "Неверные счётчики камеры.");
    if (session.ended_at_ms !== null) return session;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const completed = this.db
        .prepare("UPDATE sessions SET ended_at_ms=? WHERE id=? AND ended_at_ms IS NULL")
        .run(Date.now(), id);
      if (completed.changes && preview)
        this.db
          .prepare("INSERT INTO session_preview VALUES(?,?,?,?)")
          .run(id, ...previewKeys.map((key) => preview[key]));
      if (completed.changes && preview?.capture)
        this.db
          .prepare("INSERT INTO session_capture VALUES(?,?,?,?,?)")
          .run(id, ...captureKeys.map((key) => preview.capture[key]));
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
    return this.lookup(id);
  }
  linked(id, input) {
    if (input === undefined || input === null) return null;
    const eventId = scanEventId(input);
    if (
      !eventId ||
      !this.db
        .prepare("SELECT id FROM events WHERE session_id=? AND id=? AND kind='scan'")
        .get(id, eventId)
    )
      throw error(400, "Кадр отсутствует в этом сеансе.");
    return eventId;
  }
  duplicate(id, dedupe) {
    return dedupe
      ? this.db.prepare("SELECT id FROM events WHERE session_id=? AND dedupe=?").get(id, dedupe)?.id
      : null;
  }
  insert(id, event, dedupe = null) {
    return (
      this.put.get(
        id,
        event.kind,
        Date.now(),
        event.scan_event_id ?? null,
        event.status ?? null,
        event.reason ?? null,
        event.elapsed_ms ?? null,
        value(printingId, event.printing_id),
        value(paintingId, event.painting_id),
        event.selected_language ?? null,
        event.http_status ?? null,
        value(printingId, event.print_evidence),
        validSessionId(event.copy_id) ? event.copy_id : null,
        dedupe,
      )?.id ?? this.duplicate(id, dedupe)
    );
  }
  raw(id, device, event) {
    if (event.kind === "scan") {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const session = this.owner(id, device);
        const recorded = session.state === "active" ? this.insertScan(id, event) : null;
        this.db.exec("COMMIT");
        return recorded;
      } catch (cause) {
        this.db.exec("ROLLBACK");
        throw cause;
      }
    }
    const session = this.owner(id, device);
    if (!["add", "resolve", "remove"].includes(event.kind)) return null;
    const link = event.scan_event_id == null ? null : this.linked(id, event.scan_event_id);
    if (session.state !== "active" && !link) return null;
    const copy = event.copy;
    return this.insert(
      id,
      {
        kind: event.kind,
        scan_event_id: link,
        printing_id: copy?.printing_id,
        painting_id:
          copy?.card?.painting_id ??
          (copy?.card?.printing_id ? "print:" + copy.card.printing_id : null),
        copy_id: copy?.id,
      },
      validSessionId(copy?.id) ? `copy:${event.kind}:${copy.id}` : null,
    );
  }
  feedback(id, device, body, verifyIdentity) {
    const session = this.owner(id, device);
    if (!manualActions.has(body.kind) || Object.keys(body).some((field) => !eventKeys.has(field)))
      throw error(400, "Неизвестное событие журнала.");
    const linked = this.linked(id, body.scan_event_id);
    if (body.request_id != null && !validSessionId(body.request_id))
      throw error(400, "Неверный ID операции.");
    const dedupe = body.request_id
      ? "feedback:" + createHash("sha256").update(body.request_id).digest("hex")
      : null;
    const previous = this.duplicate(id, dedupe);
    if (previous) return this.event(id, previous);
    if (session.state !== "active" && !linked)
      throw error(409, "Для завершённого сеанса укажи кадр.");
    const printing = value(printingId, body.printing_id);
    const painting = value(paintingId, body.painting_id);
    if (body.kind === "choose_art" && (!linked || !painting || body.printing_id != null))
      throw error(400, "Для выбора рисунка нужны исходный кадр и ID иллюстрации.");
    if ((body.printing_id != null && !printing) || (body.painting_id != null && !painting))
      throw error(400, "Нужен ID из локального каталога.");
    if ((printing || painting) && !verifyIdentity(printing, painting))
      throw error(400, "Нужен ID из локального каталога.");
    const created = this.insert(
      id,
      { kind: body.kind, scan_event_id: linked, printing_id: printing, painting_id: painting },
      dedupe,
    );
    return this.event(id, created);
  }
  insertScan(id, event) {
    const first = event.result?.candidates?.[0];
    const recorded = this.insert(id, {
      kind: "scan",
      status: scanStatuses.includes(event.result?.status) ? event.result.status : "error",
      reason: reasons.has(event.result?.reason) ? event.result.reason : null,
      elapsed_ms: Math.round(event.elapsed_ms),
      printing_id: first?.printing_id,
      painting_id: first?.painting_id,
      selected_language: event.selected_language,
      http_status: event.http_status,
      print_evidence: event.result?.print_evidence,
    });
    const diagnostic = PRINTING_UNRESOLVED.has(event.result?.status)
      ? sanitizeDiagnostic(event.result.diagnostic)
      : null;
    if (diagnostic)
      this.db
        .prepare("INSERT INTO scan_diagnostic VALUES (?,?)")
        .run(recorded, JSON.stringify(diagnostic));
    const { samples, glare, peak, entry } = event.capture || {};
    if (typeof entry === "string" && Object.hasOwn(captureEntryLabels, entry))
      this.db
        .prepare("INSERT INTO scan_entry (id,capture_entry) VALUES (?,?)")
        .run(recorded, entry);
    if (
      /^[1-5]$/u.test(samples) &&
      /^\d{1,4}$/u.test(glare) &&
      /^\d{1,4}$/u.test(peak) &&
      Number(glare) <= Number(peak) &&
      Number(peak) <= 1000
    )
      this.db
        .prepare("INSERT INTO scan_capture VALUES (?,?,?,?)")
        .run(recorded, Number(samples), Number(glare), Number(peak));
    return recorded;
  }
  event(id, eventId) {
    return publicEvent(
      this.db
        .prepare(`SELECT ${fields} FROM ${eventTables} WHERE session_id=? AND id=?`)
        .get(id, eventId),
    );
  }
  summary(session) {
    const scans = { total: 0, ...countKeys(scanStatuses) };
    const actions = countKeys(actionKinds);
    for (const { kind, status, count } of this.db
      .prepare(
        `
      SELECT kind,status,COUNT(*) AS count FROM events WHERE session_id=? GROUP BY kind,status
    `,
      )
      .all(session.id)) {
      if (kind === "scan") {
        scans.total += count;
        scans[status] = count;
      } else actions[kind] = count;
    }
    const reasons = Object.fromEntries(
      this.db
        .prepare(
          `SELECT reason,COUNT(*) AS count FROM events
        WHERE session_id=? AND kind='scan' AND reason IS NOT NULL GROUP BY reason`,
        )
        .all(session.id)
        .map(({ reason, count }) => [reason, count]),
    );
    const reviews = this.db
      .prepare(
        `SELECT
        COUNT(DISTINCT CASE WHEN kind='choose_printing' THEN scan_event_id END) AS manual_choice_requests,
        COUNT(DISTINCT scan_event_id) AS confirmed_requests,
        COUNT(CASE WHEN kind='choose_printing' AND scan_event_id IS NULL THEN 1 END) AS unlinked_choices
      FROM events WHERE session_id=? AND kind IN ('confirm','choose_printing')`,
      )
      .get(session.id);
    const latencyFilter = "FROM events WHERE session_id=? AND kind='scan' AND http_status=200";
    const { count } = this.db.prepare(`SELECT COUNT(*) AS count ${latencyFilter}`).get(session.id);
    const orderedLatency = this.db.prepare(
      `SELECT elapsed_ms ${latencyFilter} ORDER BY elapsed_ms LIMIT 1 OFFSET ?`,
    );
    const valueAt = (offset) => orderedLatency.get(session.id, offset).elapsed_ms;
    const preview = this.db
      .prepare("SELECT empty,settling,presentations FROM session_preview WHERE session_id=?")
      .get(session.id);
    if (preview) {
      const capture = this.db
        .prepare(
          "SELECT attempts,manual,discarded,submitted FROM session_capture WHERE session_id=?",
        )
        .get(session.id);
      if (capture) preview.capture = capture;
    }
    return {
      duration_ms: duration(session.started_at_ms, session.ended_at_ms ?? Date.now()),
      scans,
      actions,
      reasons,
      reviews,
      latency_ms: {
        count,
        p50: count
          ? (valueAt(Math.floor((count - 1) / 2)) + valueAt(Math.floor(count / 2))) / 2
          : null,
        p95: count ? valueAt(Math.ceil(count * 0.95) - 1) : null,
      },
      preview: preview ?? null,
    };
  }

  lastStack(device = null) {
    const row = this.db
      .prepare(
        `
      SELECT id, device, ended_at_ms FROM sessions
      WHERE ended_at_ms IS NOT NULL AND mode='stack' AND (? IS NULL OR device=?)
      ORDER BY ended_at_ms DESC, id DESC LIMIT 1
    `,
      )
      .get(device, device);
    if (!row) return null;
    const copies = this.db
      .prepare(
        `
      SELECT e.copy_id FROM events e WHERE e.session_id=? AND e.kind='add'
        AND NOT EXISTS (SELECT 1 FROM events r WHERE r.session_id=e.session_id
          AND r.kind='remove' AND r.copy_id=e.copy_id)
      ORDER BY e.id DESC
    `,
      )
      .all(row.id);
    return { ...row, copy_ids: copies.map(({ copy_id }) => copy_id) };
  }

  stackBatches() {
    const rows = this.db
      .prepare(
        `
      SELECT s.id, s.started_at_ms, s.device, e.copy_id
      FROM sessions s JOIN events e ON e.session_id=s.id
      WHERE s.mode='stack' AND e.kind IN ('add','remove') AND e.copy_id IS NOT NULL
      GROUP BY s.id,e.copy_id
      HAVING COUNT(*) FILTER (WHERE e.kind='remove')=0
      ORDER BY s.started_at_ms DESC,s.id DESC,MIN(e.id)
    `,
      )
      .iterate();
    const batches = new Map();
    for (const { copy_id, ...session } of rows) {
      if (!batches.has(session.id)) batches.set(session.id, { ...session, copy_ids: [] });
      batches.get(session.id).copy_ids.push(copy_id);
    }
    return [...batches.values()];
  }

  list({ limit = 50, before } = {}) {
    const cursor = /^(\d+):([0-9a-f-]{36})$/iu.exec(before ?? "");
    const maxTime = cursor ? Number(cursor[1]) : (scanEventId(before) ?? Number.MAX_SAFE_INTEGER);
    const maxId = cursor?.[2] ?? "";
    const rows = this.db
      .prepare(
        `
      SELECT * FROM sessions WHERE started_at_ms < ? OR (started_at_ms=? AND id < ?)
      ORDER BY started_at_ms DESC,id DESC LIMIT ?
    `,
      )
      .all(maxTime, maxTime, maxId, limit + 1);
    const hasNext = rows.length > limit;
    if (hasNext) rows.pop();
    const last = rows.at(-1);
    return {
      sessions: rows.map((row) => {
        const session = this.session(row);
        return { ...session, summary: this.summary(session) };
      }),
      next_before: hasNext ? `${last.started_at_ms}:${last.id}` : null,
    };
  }
  details(id, { limit = 200, before, full = false } = {}) {
    const session = this.lookup(id);
    const events = full
      ? this.db
          .prepare(`SELECT ${fields} FROM ${eventTables} WHERE session_id=? ORDER BY id`)
          .all(id)
      : this.db
          .prepare(
            `SELECT ${fields} FROM ${eventTables} WHERE session_id=? AND id < ? ORDER BY id DESC LIMIT ?`,
          )
          .all(id, scanEventId(before) ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const hasNext = !full && events.length > limit;
    if (hasNext) events.pop();
    return {
      session,
      summary: this.summary(session),
      events: events.map(publicEvent),
      next_before: hasNext ? events.at(-1).id : null,
    };
  }
}
