import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scanEventId, validSessionId } from "./scan-sessions.mjs";
import { parseDiagnostic } from "../recognition/diagnostic.mjs";

const part = "[\\p{L}\\p{N}._+~-]+";
const printing = new RegExp(`^${part}/${part}/${part}$`, "u");
const painting = new RegExp(`^(?:${part}|print:${part}/${part}/${part})$`, "u");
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
const statuses = new Set(["exact", "art", "ambiguous", "unknown", "error", "busy", "cancelled"]);
const languages = new Set(["en", "ja", "zh-Hans"]);
const identifier = (pattern, value) =>
  typeof value === "string" && value.length <= 160 && pattern.test(value) ? value : null;

const columns = {
  sessions: ["id", "ended_at_ms", "device", "mode"],
  events: [
    "id",
    "session_id",
    "scan_event_id",
    "kind",
    "at_ms",
    "status",
    "reason",
    "printing_id",
    "painting_id",
    "selected_language",
    "http_status",
  ],
};

function addGroup(groups, category, issue, reason = null, httpStatus = null) {
  const key = [category, reason, httpStatus].join("/");
  if (!groups.has(key))
    groups.set(key, { category, reason, http_status: httpStatus, count: 0, examples: [] });
  const group = groups.get(key);
  group.count++;
  if (group.examples.length < 3) group.examples.push(issue);
}

function caseMetadata(row) {
  const diagnostic = parseDiagnostic(row.diagnostic);
  return {
    session_id: validSessionId(row.session_id) ? row.session_id : null,
    scan_event_id: scanEventId(row.scan_id),
    event_id: scanEventId(row.id),
    at_ms: scanEventId(row.at_ms),
    mode: ["single", "stack"].includes(row.mode) ? row.mode : null,
    device: ["desktop", "phone"].includes(row.device) ? row.device : null,
    status: statuses.has(row.status) ? row.status : null,
    selected_language: languages.has(row.selected_language) ? row.selected_language : null,
    printing_id: identifier(printing, row.printing_id),
    painting_id: identifier(painting, row.painting_id),
    ...(diagnostic ? { diagnostic } : {}),
  };
}

function choiceKind(scan, choice) {
  if (choice.kind === "choose_art") return "manual_art";
  if (choice.kind === "unsupported")
    return ["art", "exact", "ambiguous"].includes(scan.status)
      ? "unsupported_identification"
      : null;
  if (!choice.printing_id) return null;
  if (scan.status === "exact")
    return scan.printing_id && scan.printing_id !== choice.printing_id ? "wrong_exact" : null;
  if (scan.status === "art") {
    if (!scan.painting_id || !choice.painting_id) return "manual_choice";
    return scan.painting_id === choice.painting_id ? "art_resolved" : "art_corrected";
  }
  return "manual_choice";
}

function countPrintingFeedback(devices, scan, choice) {
  if (!scan.device || !scan.printing_id || !["exact", "art", "ambiguous"].includes(scan.status))
    return;
  const groups = (devices[scan.device] ??= {});
  const group = scan.status === "exact" ? "exact" : "suggestion";
  const totals = (groups[group] ??= { first: 0, other: 0, unsupported: 0, unverified: 0 });
  if (choice?.kind === "unsupported") totals.unsupported++;
  else if (choice?.kind === "choose_printing" && choice.printing_id)
    totals[scan.printing_id === choice.printing_id ? "first" : "other"]++;
  else if (
    group === "exact" &&
    choice?.kind === "confirm" &&
    scan.printing_id === choice.printing_id
  )
    totals.first++;
  else totals.unverified++;
}

export function reviewScans(dataDir) {
  const report = {
    schema: "kartoteka-scan-review-v1",
    source: "missing",
    completed_sessions: 0,
    scans: 0,
    reviewed: [],
    groups: [],
    printing_feedback: {},
  };
  const path = join(dataDir, "scan-sessions.sqlite3");
  if (!existsSync(path)) return report;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("BEGIN");
    for (const [table, required] of Object.entries(columns)) {
      const actual = new Set(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map(({ name }) => name),
      );
      if (required.some((name) => !actual.has(name))) {
        report.source = "legacy";
        return report;
      }
    }
    report.source = "ready";
    report.completed_sessions = db
      .prepare("SELECT COUNT(*) AS count FROM sessions WHERE ended_at_ms IS NOT NULL")
      .get().count;
    if (
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_capture' AND type='table'").get()
    ) {
      const row = db
        .prepare(
          `
        SELECT COUNT(*) AS sessions, TOTAL(c.attempts) AS attempts,
          TOTAL(c.manual) AS manual, TOTAL(c.discarded) AS discarded,
          TOTAL(c.submitted) AS submitted
        FROM session_capture c JOIN sessions s ON s.id=c.session_id
        WHERE s.ended_at_ms IS NOT NULL AND s.mode='stack'
      `,
        )
        .get();
      if (row.sessions) report.capture = { ...row };
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='scan_entry' AND type='table'").get()) {
      const entries = db
        .prepare(
          `
        SELECT c.capture_entry AS name, COUNT(*) AS count
        FROM scan_entry c JOIN events e ON e.id=c.id JOIN sessions s ON s.id=e.session_id
        WHERE s.ended_at_ms IS NOT NULL AND s.mode='stack'
        GROUP BY c.capture_entry ORDER BY c.capture_entry
      `,
        )
        .all();
      if (entries.length)
        report.capture_entries = Object.fromEntries(
          entries.map(({ name, count }) => [name, count]),
        );
    }
    const hasDiagnostic = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='scan_diagnostic' AND type='table'")
      .get();
    const groups = new Map();
    const rows = db.prepare(`
      WITH choices AS (
        SELECT c.session_id,c.scan_event_id,
          COALESCE(MAX(CASE WHEN c.kind!='confirm' THEN c.id END),MAX(c.id)) AS last_id
        FROM events c JOIN sessions s ON s.id=c.session_id AND s.ended_at_ms IS NOT NULL
        WHERE c.scan_event_id IS NOT NULL
          AND (c.kind='unsupported' OR (c.kind='choose_art' AND c.painting_id IS NOT NULL)
            OR (c.kind IN ('choose_printing','confirm') AND c.printing_id IS NOT NULL))
        GROUP BY c.session_id,c.scan_event_id
      )
      SELECT e.id, e.kind, e.session_id, e.at_ms, e.status, e.reason, e.printing_id,
        e.painting_id, e.selected_language, e.http_status,
        ${hasDiagnostic ? "diagnostic.diagnostic" : "NULL"} AS diagnostic,
        CASE WHEN e.kind='scan' THEN e.id ELSE origin.id END AS scan_id,
        s.mode, s.device, choice.id AS choice_id, choice.kind AS choice_kind,
        choice.at_ms AS choice_at_ms, choice.printing_id AS choice_print, choice.painting_id AS choice_art
      FROM sessions s JOIN events e ON e.session_id=s.id
      LEFT JOIN events origin ON origin.id=e.scan_event_id AND origin.session_id=s.id AND origin.kind='scan'
      LEFT JOIN choices picked ON picked.session_id=s.id AND picked.scan_event_id=e.id AND e.kind='scan'
      LEFT JOIN events choice ON choice.id=picked.last_id
      ${hasDiagnostic ? "LEFT JOIN scan_diagnostic diagnostic ON diagnostic.id=e.id" : ""}
      WHERE s.ended_at_ms IS NOT NULL AND e.kind IN ('scan','skip','unsupported','error')
      ORDER BY e.id DESC
    `);
    for (const row of rows.iterate()) {
      const item = caseMetadata(row);
      if (row.kind !== "scan") {
        addGroup(
          groups,
          { skip: "manual_skip", unsupported: "manual_unsupported", error: "manual_error" }[
            row.kind
          ],
          item,
        );
        continue;
      }
      report.scans++;
      const reason = reasons.has(row.reason) ? row.reason : null;
      const code =
        Number.isSafeInteger(row.http_status) && row.http_status >= 100 && row.http_status <= 599
          ? row.http_status
          : null;
      if (code === 429 || item.status === "busy") addGroup(groups, "busy", item, reason, code);
      else if (item.status === "error" || item.status === "cancelled")
        addGroup(groups, item.status, item, reason, code);
      else if (item.status === "unknown" || item.status === "ambiguous")
        addGroup(groups, item.status, item, reason);
      const choice = row.choice_id
        ? {
            event_id: scanEventId(row.choice_id),
            at_ms: scanEventId(row.choice_at_ms),
            kind: row.choice_kind,
            printing_id: identifier(printing, row.choice_print),
            painting_id: identifier(painting, row.choice_art),
          }
        : null;
      countPrintingFeedback(report.printing_feedback, item, choice);
      if (!choice || choice.kind === "confirm") continue;
      const category = choiceKind(item, choice);
      if (category) report.reviewed.push({ ...item, category, choice });
    }
    report.groups = [...groups.values()].sort(
      (a, b) => b.count - a.count || a.category.localeCompare(b.category),
    );
    return report;
  } finally {
    db.close();
  }
}
