import assert from "node:assert/strict";
import test from "node:test";
import { multipleCardChoices } from "../lib/recognition/index.mjs";

const cards = [
  { printing_id: "en/a/1", painting_id: "first", language: "en", set_id: "en/a" },
  { printing_id: "ja/b/3", painting_id: "first", language: "ja", set_id: "ja/b" },
  { printing_id: "en/a/2", painting_id: "second", language: "en", set_id: "en/a" },
  { printing_id: "en/a/3", painting_id: null, language: "en", set_id: "en/a" },
];
const catalog = { get: (id) => cards.find((card) => card.printing_id === id) || null };
const ranked = (printingId, similarity = 0.96, artwork = "group-a") => ({
  printingId,
  similarity,
  artwork,
});
const first = ranked(cards[0].printing_id);
const second = ranked(cards[2].printing_id, 0.94, "group-b");
const sibling = ranked(cards[1].printing_id, 0.92);
const foreign = ranked("fr/c/1", 0.97);
const detected = (core, worldwide = core) => ({ core, worldwide });
const blank = detected([]);
const unknown = { status: "unknown", candidates: [], reason: "multiple_cards" };

test("multiple faces offer distinct representative illustrations in detector order", () => {
  const result = multipleCardChoices([detected([second]), detected([first, sibling])], catalog);
  assert.deepEqual(result, {
    status: "ambiguous",
    reason: "multiple_cards",
    candidates: [
      { ...cards[2], similarity: 0.94 },
      { ...cards[0], similarity: 0.96 },
    ],
  });
  assert.deepEqual(
    multipleCardChoices([detected([first]), detected([sibling])], catalog).candidates,
    [{ ...cards[0], similarity: 0.96 }],
  );
});

test("a strong worldwide equivalent offers a local illustration respecting both filters", () => {
  const fronts = [detected([first, sibling], [foreign, first, sibling]), blank];
  const result = multipleCardChoices(fronts, catalog, { selected: "ja", setId: "ja/b" });
  assert.equal(result.status, "ambiguous");
  assert.deepEqual(result.candidates, [{ ...cards[1], similarity: 0.92 }]);
  assert.deepEqual(multipleCardChoices(fronts, catalog, { selected: "zh-Hans" }), unknown);
  assert.deepEqual(
    multipleCardChoices(fronts, catalog, { selected: "en", setId: "ja/b" }),
    unknown,
  );
});

test("omits poor matches, close different art, missing artwork and empty faces", () => {
  const nearForeignRival = ranked("fr/c/2", 0.93, "group-b");
  for (const drawing of [
    blank,
    detected([ranked(cards[3].printing_id)]),
    detected([ranked(cards[0].printing_id, 0.87)]),
    detected([ranked(cards[0].printing_id, 0.83)], [ranked("fr/c/1", 0.9)]),
    detected([first], [foreign, first, nearForeignRival]),
    detected([first, second], [foreign, first]),
    detected(
      [first, ranked(cards[2].printing_id, 0.93)],
      [first, ranked(cards[2].printing_id, 0.93)],
    ),
  ]) {
    assert.deepEqual(multipleCardChoices([blank, drawing], catalog), unknown);
  }
  assert.deepEqual(multipleCardChoices([detected([first])], catalog), unknown);
});
