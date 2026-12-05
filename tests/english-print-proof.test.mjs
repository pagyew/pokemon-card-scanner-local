import assert from "node:assert/strict";
import { test } from "node:test";
import {
  englishPrintProof,
  readsEnglishAttacks,
  readsEnglishTitle,
} from "../lib/recognition/text.mjs";

const target = {
  printing_id: "english/battle-styles/064",
  painting_id: "dottler-s9gb",
  language: "en",
  name: "Dottler",
  number: "064/163",
  number_short: "064",
};
const en = { ...target, title: "dottler", moves: '["radar","ram"]' };
const es = {
  printing_id: "spanish/battle-styles/064",
  language: "es",
  title: "dottler",
  moves: '["apisonar","radar"]',
};
const ja = {
  printing_id: "japanese/rapid-strike-master/037",
  language: "ja",
  title: "レドームシ",
  moves: '["ぶつかる","レーダー"]',
};
const reading = (text, confidence = 0.99, minConfidence = 0.99) => ({
  text,
  confidence,
  minConfidence,
});
function proof({
  rows = [en, es, ja],
  siblings = [target],
  number = () => [],
  read = {},
  candidates = [],
} = {}) {
  return englishPrintProof(target, rows, { siblings: () => siblings, number }, read, candidates);
}

test("a pair identifies the edition even if another language shares the title and one attack", () => {
  const match = proof();
  assert.ok(match);
  assert.equal(
    readsEnglishTitle(match, [
      reading("Dottler", 0.95, 0.72),
      reading("Dotler"),
      reading("Dottler"),
    ]),
    true,
  );
  assert.equal(readsEnglishAttacks(match, [reading("Radar"), reading("Ram")]), true);
  assert.equal(readsEnglishTitle(match, [reading("Dottler"), reading("Dottler 2")]), false);
  assert.equal(
    readsEnglishTitle(match, [reading("Dottler"), reading("Dottler"), reading("レドームシ")]),
    false,
  );
  assert.equal(
    readsEnglishAttacks(match, [reading("Radar"), reading("Radar"), reading("Rarn")]),
    false,
  );
  assert.equal(readsEnglishAttacks(match, [reading("Radar"), reading("Ramming Ram")]), false);
  assert.equal(readsEnglishAttacks(match, [reading("Radar"), reading("Ram", 0.93, 0.65)]), false);
});

test("incomplete text, a borrowed pair, and an English reprint all prevent exact", () => {
  assert.equal(proof({ rows: [en, { ...es, moves: null }, ja] }), null);
  assert.equal(proof({ rows: [en, { ...es, title: " " }, ja] }), null);
  assert.equal(proof({ rows: [en, { ...es, moves: '["radar"]' }, ja] }), null);
  assert.equal(proof({ rows: [en, { ...es, moves: '["radar",""]' }, ja] }), null);
  assert.equal(
    proof({ rows: [en, { ...es, moves: '["radar","ram"]', title: "another name" }, ja] }),
    null,
  );
  assert.equal(proof({ rows: [{ ...en, moves: '["radar"]' }, es, ja] }), null);
  assert.equal(
    proof({ siblings: [target, { ...target, printing_id: "english/prize-pack/064" }] }),
    null,
  );
  assert.equal(
    proof({ rows: [en, { ...en, printing_id: "english/prize-pack/064" }, es, ja] }),
    null,
  );
});

test("literal footer contradictions and known other printing numbers block exact", () => {
  assert.ok(proof({ read: { corner: "064" } }));
  assert.equal(proof({ read: { corner: "10/106" } }), null);
  assert.equal(proof({ read: { general: { value: "65/163", votes: 8 } } }), null);
  assert.equal(
    proof({
      read: { general: { value: "37/70", votes: 9 } },
      number: (_, language) => (language === "ja" ? [ja] : []),
    }),
    null,
  );
  assert.ok(proof({ read: { general: { value: "1/123", votes: 8 } } }));
});
