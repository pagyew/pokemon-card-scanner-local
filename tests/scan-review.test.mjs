import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { reviewScans } from "../lib/server/scan-review.mjs";
import { ScanSessions } from "../lib/server/scan-sessions.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "kartoteka-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "scan-sessions.sqlite3") };
}

test("unstarted or legacy data remains byte-for-byte unchanged", (t) => {
  const { dir, file } = fixture(t);
  const old = join(dir, "legacy-data");
  mkdirSync(old);
  assert.equal(reviewScans(old).source, "missing");
  assert.deepEqual(readdirSync(old), []);
  const legacy = new DatabaseSync(file);
  legacy.exec("CREATE TABLE sessions (id TEXT); CREATE TABLE events (id INTEGER);");
  legacy.close();
  const before = readFileSync(file);
  assert.equal(reviewScans(dir).source, "legacy");
  assert.deepEqual(readdirSync(dir).sort(), ["legacy-data", "scan-sessions.sqlite3"]);
  assert.deepEqual(readFileSync(file), before);
});

test("review separates actual linked corrections, manual choices, and raw gaps", (t) => {
  const { dir, file } = fixture(t);
  const journal = new ScanSessions(dir);
  const session = journal.open("desktop", "stack", "0.6.13").id;
  const active = journal.open("phone", "single", "0.6.13").id;
  const portrait = { printing_id: "english/set/007", painting_id: "portrait" };
  const localized = { ...portrait, printing_id: "zh-hans/deck/皮卡丘" };
  const other = { printing_id: "english/set/008", painting_id: "other" };
  const verify = () => true;
  function scan(status, reason = null, card = portrait, httpStatus = 200, id = session) {
    return journal.raw(id, id === session ? "desktop" : "phone", {
      kind: "scan",
      result: {
        status,
        reason,
        candidates: card ? [card] : [],
        ...(status === "ambiguous" && reason === "choose_printing"
          ? { diagnostic: { general_number: "11/151", general_votes: 12, raw_read: "private OCR" } }
          : {}),
      },
      http_status: httpStatus,
      selected_language: "en",
      elapsed_ms: 50,
    });
  }
  function feedback(kind, id, card) {
    return journal.feedback(session, "desktop", { kind, scan_event_id: id, ...card }, verify);
  }
  try {
    const correct = scan("exact");
    feedback("choose_printing", correct, portrait);
    const wrong = scan("exact");
    feedback("choose_printing", wrong, other);
    feedback("confirm", wrong, other);
    const artwork = scan("art");
    feedback("choose_printing", artwork, localized);
    feedback("choose_printing", scan("art"), other);
    feedback("unsupported", scan("exact"));
    feedback("choose_printing", scan("ambiguous", "choose_printing"), other);
    feedback("choose_art", scan("ambiguous", "multiple_cards"), { painting_id: "other" });
    feedback("skip", scan("unknown", "no_card", null));
    for (let i = 0; i < 5; i++) scan("busy", "busy", null, 429);
    scan("error", "unavailable", null, 503);
    scan("cancelled", "cancelled", null, 499);
    scan("exact", null, other, 200, active);
    feedback("choose_printing", null, other);
    journal.end(session, "desktop");
  } finally {
    journal.close();
  }

  const bytes = readFileSync(file);
  const report = reviewScans(dir);
  assert.equal(report.source, "ready");
  assert.equal(report.completed_sessions, 1);
  assert.equal(report.scans, 15);
  assert.deepEqual(report.printing_feedback.desktop, {
    exact: { first: 1, other: 1, unsupported: 1, unverified: 0 },
    suggestion: { first: 0, other: 3, unsupported: 0, unverified: 1 },
  });
  assert.equal(report.printing_feedback.phone, undefined);
  assert.deepEqual(
    report.reviewed.map(({ category }) => category),
    [
      "manual_art",
      "manual_choice",
      "unsupported_identification",
      "art_corrected",
      "art_resolved",
      "wrong_exact",
    ],
  );
  assert.equal(
    report.reviewed.find(({ category }) => category === "art_resolved").choice.printing_id,
    "zh-hans/deck/皮卡丘",
  );
  const groups = Object.fromEntries(report.groups.map((group) => [group.category, group]));
  assert.equal(groups.busy.http_status, 429);
  assert.equal(groups.busy.count, 5);
  assert.equal(groups.busy.examples.length, 3);
  assert.equal(groups.unknown.reason, "no_card");
  const ambiguous = report.groups.find(
    ({ category, reason }) => category === "ambiguous" && reason === "choose_printing",
  );
  assert.deepEqual(ambiguous.examples[0].diagnostic, {
    general_number: "11/151",
    general_votes: 12,
  });
  assert.equal(groups.manual_skip.count, 1);
  assert.equal(groups.error.http_status, 503);
  assert.equal(groups.cancelled.count, 1);
  assert.deepEqual(readFileSync(file), bytes);
});

test("a printing is verified only by linked explicit feedback, once per scan", (t) => {
  const { dir } = fixture(t);
  const journal = new ScanSessions(dir);
  t.after(() => journal.close());
  const { id } = journal.open("phone", "stack", "0.6.23");
  const first = { printing_id: "english/set/007", painting_id: "art" };
  const other = { printing_id: "english/set/008", painting_id: "art" };
  const scan = (status) =>
    journal.raw(id, "phone", {
      kind: "scan",
      result: { status, candidates: [first] },
      elapsed_ms: 20,
      http_status: 200,
    });
  const feedback = (kind, frame, card) =>
    journal.feedback(
      id,
      "phone",
      {
        kind,
        scan_event_id: frame,
        ...card,
      },
      () => true,
    );
  const accepted = scan("exact");
  feedback("confirm", accepted, first);
  feedback("confirm", accepted, first);
  const corrected = scan("exact");
  feedback("choose_printing", corrected, other);
  feedback("confirm", corrected, first);
  feedback("plus", scan("exact"), first);
  feedback("confirm", scan("art"), { painting_id: "art" });
  const chosen = scan("ambiguous");
  feedback("choose_printing", chosen, other);
  journal.end(id, "phone");
  feedback("choose_printing", chosen, first);
  assert.deepEqual(reviewScans(dir).printing_feedback.phone, {
    exact: { first: 1, other: 1, unsupported: 0, unverified: 1 },
    suggestion: { first: 1, other: 0, unsupported: 0, unverified: 1 },
  });
});

test("capture counters preserve older sessions and distinguish unavailable data from zero", (t) => {
  const { dir } = fixture(t);
  const journal = new ScanSessions(dir);
  t.after(() => journal.close());
  const preview = { empty: 3, settling: 2, presentations: 1 };
  const old = journal.open("desktop", "stack", "0.6.15");
  journal.end(old.id, "desktop", preview);
  assert.deepEqual({ ...journal.summary(old).preview }, preview);
  assert.equal(reviewScans(dir).capture, undefined);
  const next = journal.open("phone", "stack", "0.6.16");
  const capture = { attempts: 5, manual: 1, discarded: 2, submitted: 2 };
  for (const invalid of [
    { ...capture, raw: "private" },
    { ...capture, attempts: 1 },
  ])
    assert.throws(
      () => journal.end(next.id, "phone", { ...preview, capture: invalid }),
      /счётчики/,
    );
  journal.end(next.id, "phone", { ...preview, capture });
  assert.deepEqual({ ...journal.summary(next).preview.capture }, capture);
  assert.deepEqual(reviewScans(dir).capture, { sessions: 1, ...capture });
});

test("capture triggers count only completed stacks, including journals created before trigger logging", (t) => {
  const { dir, file } = fixture(t);
  const journal = new ScanSessions(dir);
  try {
    for (const [mode, complete, entries] of [
      ["stack", true, ["first", "contour", "contour", "unrecognised"]],
      ["stack", false, ["visible_gap"]],
      ["single", true, ["manual"]],
    ]) {
      const { id } = journal.open("desktop", mode, "0.6.19");
      for (const entry of entries)
        journal.raw(id, "desktop", {
          kind: "scan",
          result: { status: "art" },
          elapsed_ms: 20,
          http_status: 200,
          capture: { entry },
        });
      if (complete) journal.end(id, "desktop");
    }
  } finally {
    journal.close();
  }
  assert.deepEqual(reviewScans(dir).capture_entries, { first: 1, contour: 2 });
  const legacy = new DatabaseSync(file);
  legacy.exec("DROP TABLE scan_entry");
  legacy.close();
  const before = readFileSync(file);
  assert.equal(reviewScans(dir).capture_entries, undefined);
  assert.deepEqual(readFileSync(file), before);
});
