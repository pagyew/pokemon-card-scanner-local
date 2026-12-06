import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalCatalog } from "../lib/recognition/assets.mjs";
import { PrintedText, contradictsTextPrinting } from "../lib/recognition/text.mjs";

const target = {
  printing_id: "en/target",
  painting_id: "picture",
  language: "en",
  name: "Zapdos",
  number: "215/200",
  similarity: 0.94,
  variants: [{ role: "standard" }],
};
const observation = { language: "en", confidence: 0.95 };
const decision = { status: "art", reason: "printing_unconfirmed", candidates: [target] };
const record = (printing_id, language, title, moves) => ({
  printing_id,
  language,
  title,
  moves: moves && JSON.stringify(moves),
});
const expected = record(target.printing_id, "en", "Zapdos", ["Lightning Charge", "Electric Wing"]);
const foreign = record("fr/other", "fr", "Électhor", ["Charge Foudre", "Aile Électrique"]);
const reading = (text, confidence = 0.99) => ({ text, confidence, minConfidence: confidence });

function confirm(rows = [expected, foreign], overrides = {}) {
  const {
    hp,
    rivalNumbers = [],
    card = target,
    language = observation,
    read = {},
    textNumber,
    moves,
    candidates = [card],
  } = overrides;
  const printer = new PrintedText({}, { printedSiblings: () => rows, number: () => rivalNumbers });
  const evidence = {
    titles: async () => [reading(card.name)],
    body: async () => moves ?? [reading("Lightning Charge"), reading("Electric Wing")],
    hp: async () => hp ?? [],
  };
  return printer.confirmPrinting(decision, candidates, language, null, read, textNumber, evidence);
}

test("recovers one release using literal printed text checked against the entire roster", async () => {
  assert.deepEqual(await confirm(), { status: "exact", candidates: [target], reason: null });
  assert.equal(
    await confirm(undefined, {
      moves: [reading("Lightning Charge"), reading("Electric Wing", 0.8)],
    }),
    null,
  );
  assert.equal(
    await confirm(undefined, {
      moves: [reading("Lightning Charge"), reading("Electric Wing"), reading("Charge Foudre")],
    }),
    null,
  );
  assert.equal(await confirm(undefined, { language: { language: "en", confidence: 0.87 } }), null);
  assert.equal(
    await confirm(undefined, {
      candidates: [target, { painting_id: "different-art", similarity: 0.9 }],
    }),
    null,
  );
});

test("identical wording and incomplete off-language metadata stay art", async () => {
  for (const [locale, title] of [
    ["en", "Zapdos"],
    ["id", "Zapdos ex"],
  ]) {
    const other = record("other/set/24", locale, title, ["Lightning Charge", "Electric Wing"]);
    assert.equal(await confirm([expected, foreign, other]), null);
  }
  assert.equal(await confirm([expected, foreign, record("nl/other", "nl", null, null)]), null);
  assert.equal(
    await confirm([
      expected,
      foreign,
      { ...foreign, printing_id: "invalid/json", moves: "{broken" },
    ]),
    null,
  );
  const card = { ...target, variants: [{ role: "standard" }, { role: "print_run" }] };
  assert.equal((await confirm(undefined, { card })).status, "exact");
});

test("catalog-only and text-only sibling records remain in the comparison", () => {
  const source = {
    textGroup: () => [expected, foreign, record("bad/lang", "fr", "Some title", ["Other Move"])],
    allByPainting: {
      all: () => [
        { printing_id: target.printing_id, language: "en" },
        { printing_id: "missing", language: "ja" },
        { printing_id: "bad/lang", language: "en" },
      ],
    },
  };
  const rows = LocalCatalog.prototype.printedSiblings.call(source, "picture");
  assert.deepEqual(rows, [
    expected,
    foreign,
    { printing_id: "bad/lang", language: "en" },
    { printing_id: "missing", language: "ja" },
  ]);
});

test("strong conflicting fraction or independently read collector number blocks text promotion", async () => {
  for (const over of [
    { read: { corner: "213/200" } },
    { textNumber: "213/200" },
    { read: { general: { value: "213/200", votes: 16 } } },
    { read: { padded: "0215/200" } },
  ])
    assert.equal(await confirm(undefined, over), null);
  assert.equal(contradictsTextPrinting(target, { corner: "215" }), false);
  assert.equal(contradictsTextPrinting(target, { corner: "213" }), true);
  assert.equal(
    (await confirm(undefined, { read: { general: { value: "213/200", votes: 4 } } })).status,
    "exact",
  );
});

test("one independently read attack and HP distinguish printings with different stats", async () => {
  const rival = { ...expected, printing_id: "en/unequal" };
  const observations = {
    moves: [reading("Lightning Charge")],
    hp: [reading("200 HP"), reading("200")],
  };
  const rows = [
    { ...expected, hp: 200 },
    { ...rival, hp: 220 },
    { ...foreign, hp: 200 },
  ];
  assert.equal((await confirm(rows, observations)).status, "exact");
  assert.equal(
    await confirm(
      [
        { ...expected, hp: 200 },
        { ...rival, hp: 200 },
        { ...foreign, hp: 200 },
      ],
      observations,
    ),
    null,
  );
  assert.equal(
    await confirm([{ ...expected, hp: 200 }, rival, { ...foreign, hp: 200 }], observations),
    null,
  );
  assert.equal(await confirm(rows, { ...observations, hp: [reading("200")] }), null);
  assert.equal(
    await confirm(undefined, {
      read: { general: { value: "213/200", votes: 6 } },
      rivalNumbers: [rival],
    }),
    null,
  );
});
