import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalCatalog } from "../lib/recognition/assets.mjs";
import assert from "node:assert/strict";
import {
  eligibleHighFooter,
  highMatch,
  readHighFraction,
} from "../lib/recognition/high-footer.mjs";

const good = {
  printing_id: "zh-hans/example/055",
  painting_id: "cat-1",
  set_code: "ABC",
  set_id: "zh-hans/example",
  language: "zh-Hans",
};
const decision = { status: "art", reason: "printing_unconfirmed", candidates: [good] };
const candidates = [{ ...good, similarity: 0.949 }];
const mark = { language: "zh-Hans", code: "ABC" };
const observation = { language: "zh-Hans", confidence: 0.94 };
const catalog = {
  siblings: () => [good, { ...good, printing_id: "sibling" }],
  printedCodeNumber: () => [good],
};
const settings = { codes: { "zh-hans/example": "ABC" } };
const input = {
  number: "55/122",
  mark,
  settings,
  catalog,
  expected: good.painting_id,
  observation,
};
const glyphs = (text, perGlyph = {}) => ({
  glyphs: [...text].map((s, i) => [s, perGlyph[i] ?? 0.95]),
});

test("high footer only supplements unresolved art with supported observed locale and two siblings", () => {
  const applies = (d = decision, rows = candidates, l = observation, n = {}, cat = catalog) =>
    eligibleHighFooter(d, rows, l, n, cat);
  assert.equal(applies(), true);
  assert.equal(applies({ ...decision, status: "ambiguous", reason: "multiple_cards" }), false);
  assert.equal(applies({ ...decision, status: "exact" }), false);
  assert.equal(applies(decision, candidates, { ...observation, language: "fr" }), false);
  assert.equal(applies(decision, candidates, { ...observation, confidence: 0.89 }), false);
  assert.equal(applies(decision, candidates, observation, { corner: "99/123" }), false);
  assert.equal(
    applies(decision, candidates, observation, {}, { ...catalog, siblings: () => [good] }),
    false,
  );
  assert.equal(
    applies(decision, [...candidates, { painting_id: "another-1", similarity: 0.93 }]),
    false,
  );
});

test("both strips need an exact literal fraction with per-glyph confidence", () => {
  assert.equal(readHighFraction([glyphs("055/122RR"), glyphs("055/122")]), "55/122");
  assert.equal(readHighFraction([glyphs("055/122", { 4: 0.6 }), glyphs("055/122")]), null);
  assert.equal(readHighFraction([glyphs("055/122"), glyphs("055/170")]), null);
  assert.equal(readHighFraction([glyphs("55/122"), glyphs("55/122")]), null);
  assert.equal(readHighFraction([glyphs("CS3C 055/122"), glyphs("055/122")]), null);
});

test("complete physical mark must identify one expected painting across the catalog", () => {
  assert.equal(highMatch(input), good);
  assert.equal(highMatch({ ...input, mark: { ...mark, language: null } }), null);
  assert.equal(highMatch({ ...input, observation: { language: "ja" } }), null);
  assert.equal(highMatch({ ...input, mark: { ...mark, code: "ABG" } }), null);
  assert.equal(highMatch({ ...input, expected: "other" }), null);
  assert.equal(highMatch({ ...input, catalog: { printedCodeNumber: () => [good, good] } }), null);
  assert.equal(
    highMatch({ ...input, settings: { codes: { ...settings.codes, "korean/example": "ABC" } } }),
    null,
  );
});

test("rejects a same-code, same-number printing absent from the model's set dictionary", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "high-footer-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const db = new DatabaseSync(join(temp, "catalog.sqlite3"));
  db.exec(`CREATE TABLE cards (printing_id TEXT, language TEXT, set_id TEXT, painting_id TEXT,
    number TEXT, number_short TEXT, search_text TEXT, record TEXT);
    CREATE INDEX cards_number ON cards(number_short, number)`);
  const insert = db.prepare("INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const add = (card) =>
    insert.run(
      card.printing_id,
      card.language,
      card.set_id,
      card.painting_id,
      "55/122",
      "55",
      "",
      JSON.stringify(card),
    );
  add(good);
  const local = new LocalCatalog(temp);
  try {
    assert.equal(highMatch({ ...input, catalog: local }).printing_id, good.printing_id);
    add({ ...good, set_id: "zh-hans/later-promos", printing_id: "outside-model-dictionary" });
    assert.equal(highMatch({ ...input, catalog: local }), null);
  } finally {
    local.close();
    db.close();
  }
});
