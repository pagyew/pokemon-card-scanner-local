import assert from "node:assert/strict";
import { test } from "node:test";
import { literalPaddedNumber, matchPaddedPrinting } from "../lib/recognition/padded-number.mjs";

function consensus(...groups) {
  const lines = [];
  const positions = [];
  for (const [slot, [side, words]] of groups.entries()) {
    for (const [text, count] of Object.entries(words)) {
      for (let i = 0; i < count; i++) {
        lines.push(text);
        positions.push({ slot, side });
      }
    }
  }
  return literalPaddedNumber(lines, positions);
}

test("a full padded number is observed in two distinct templates on one corner", () => {
  assert.equal(
    consensus(["left", { "0904/07": 8, "0004/07": 1 }], ["left", { "0904/07": 18 }]),
    "0904/07",
  );
  assert.equal(consensus(["left", { "0904/07": 42 }]), null);
  assert.equal(consensus(["left", { "0904/07": 20 }], ["right", { "0904/07": 20 }]), null);
  assert.equal(consensus(["left", { "904/07": 14 }], ["left", { "904/07": 20 }]), null);
});

test("competing readings prevent evidence rather than letting an overall count hide them", () => {
  assert.equal(
    consensus(["left", { "0904/07": 8, "0905/07": 5 }], ["left", { "0904/07": 18 }]),
    null,
  );
  assert.equal(
    consensus(["left", { "0904/07": 8 }], ["left", { "0904/07": 18 }], ["right", { "0905/07": 6 }]),
    null,
  );
});

const card = {
  printing_id: "zh-hans/gem-pack-volume-3/0904",
  set_id: "zh-hans/gem-pack-volume-3",
  painting_id: "mismagius-e3ic",
  number: "0904/07",
  similarity: 0.861,
  language: "zh-Hans",
};
const masterBall = {
  ...card,
  printing_id: "zh-hans/gem-pack-volume-3/0905",
  number: "0905/07",
  similarity: 0.745,
};
const ja = { printing_id: "japanese/triplet-beat/035", title: "ムウマージ", language: "ja" };
const own = { printing_id: card.printing_id, title: "梦妖魔", language: card.language };
const defaultRead = { padded: card.number, general: { value: "904/7", votes: 42 }, corner: null };
const defaultObservation = { language: card.language, confidence: 0.94 };
function prove({
  read = defaultRead,
  observation = defaultObservation,
  worldwide = [card, masterBall],
  rows = [own, ja],
  numberMatches = { "zh-Hans": [card] },
  selected = null,
  setId = null,
} = {}) {
  const catalog = {
    number: (painting, language, number) => {
      assert.equal(painting, card.painting_id);
      assert.equal(number, "904/7");
      return numberMatches[language] ?? [];
    },
    textGroup: () => rows,
  };
  return matchPaddedPrinting(read, worldwide, observation, catalog, {
    minimum: 0.84,
    margin: 0.06,
    selected,
    setId,
  });
}

test("one full literal selects the matching printing, not another foil of the same art", () => {
  assert.equal(prove(), card);
  assert.equal(prove({ worldwide: [masterBall, card] }), null);
  assert.equal(prove({ read: { ...defaultRead, padded: "0905/07" } }), null);
  assert.equal(prove({ read: { ...defaultRead, corner: "905/7" } }), null);
  assert.equal(prove({ read: { ...defaultRead, padded: "904/7" } }), null);
});

test("a strong independent language, a decisive art and the requested set must agree", () => {
  assert.equal(prove({ observation: { ...defaultObservation, confidence: 0.89 } }), null);
  assert.equal(prove({ selected: "ja" }), null);
  assert.equal(prove({ setId: "zh-hans/gem-pack-volume-2" }), null);
  assert.equal(
    prove({ worldwide: [card, { ...masterBall, painting_id: "other", similarity: 0.82 }] }),
    null,
  );
});

test("stamped duplicates, known translations with the same print number and incomplete source rows block exact", () => {
  assert.equal(
    prove({
      numberMatches: { "zh-Hans": [card, { ...card, printing_id: "zh-hans/promo/0904" }] },
      setId: card.set_id,
    }),
    null,
  );
  assert.equal(prove({ numberMatches: { "zh-Hans": [card], ja: [ja] } }), null);
  assert.equal(prove({ rows: [own, { ...ja, title: null }] }), null);
  assert.equal(prove({ rows: [own, { ...ja, title: own.title }] }), null);
  assert.equal(
    prove({ rows: [own, { ...ja, printing_id: "japanese/gem-pack-volume-3/0904" }] }),
    null,
  );
  assert.equal(prove({ rows: [] }), null);
});
