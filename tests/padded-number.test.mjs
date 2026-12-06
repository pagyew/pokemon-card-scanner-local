import assert from "node:assert/strict";
import { test } from "node:test";
import { ScannerRuntime } from "../lib/recognition/index.mjs";
import { LocalCatalog } from "../lib/recognition/assets.mjs";
import { numberEvidence } from "../lib/recognition/readers.mjs";
import { literalPaddedNumber, matchPaddedPrinting } from "../lib/recognition/padded-number.mjs";

function readings(...groups) {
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
  return [lines, positions];
}

function consensus(...groups) {
  return literalPaddedNumber(...readings(...groups));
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
const defaultRead = { padded: card.number, general: { value: "0904/07", votes: 42 }, corner: null };
const defaultObservation = { language: card.language, confidence: 0.94 };
function prove({
  read = defaultRead,
  observation = defaultObservation,
  worldwide = [card, masterBall],
  rows = [own, ja],
  numberMatches = { "zh-Hans": [card] },
  selected = null,
  setId = null,
  mark,
  marked = [],
} = {}) {
  const catalog = {
    number: (painting, language, number) => {
      assert.equal(painting, card.painting_id);
      assert.equal(number, "904/7");
      return numberMatches[language] ?? [];
    },
    textGroup: () => rows,
    printedCodeNumber: () => marked,
  };
  return matchPaddedPrinting(read, worldwide, observation, catalog, {
    minimum: 0.84,
    margin: 0.06,
    selected,
    setId,
    readKnownMark: () => mark,
    codes: { [card.set_id]: "CBB3C" },
  });
}

test("one full literal selects the matching printing, not another foil of the same art", async () => {
  assert.equal(await prove(), card);
  assert.equal(await prove({ worldwide: [masterBall, card] }), null);
  assert.equal(await prove({ read: { ...defaultRead, padded: "0905/07" } }), null);
  assert.equal(await prove({ read: { ...defaultRead, corner: "905/7" } }), null);
  assert.equal(await prove({ read: { ...defaultRead, padded: "904/7" } }), null);
});

test("a strong independent language, a decisive art and the requested set must agree", async () => {
  assert.equal(await prove({ observation: { ...defaultObservation, confidence: 0.89 } }), null);
  assert.equal(await prove({ selected: "ja" }), null);
  assert.equal(await prove({ setId: "zh-hans/gem-pack-volume-2" }), null);
  assert.equal(
    await prove({ worldwide: [card, { ...masterBall, painting_id: "other", similarity: 0.82 }] }),
    null,
  );
});

test("stamped duplicates, known translations with the same print number and incomplete source rows block exact", async () => {
  assert.equal(
    await prove({
      numberMatches: { "zh-Hans": [card, { ...card, printing_id: "zh-hans/promo/0904" }] },
      setId: card.set_id,
    }),
    null,
  );
  assert.equal(await prove({ numberMatches: { "zh-Hans": [card], ja: [ja] } }), null);
  assert.equal(await prove({ rows: [own, { ...ja, title: null }] }), null);
  assert.equal(await prove({ rows: [own, { ...ja, title: own.title }] }), null);
  assert.equal(
    await prove({ rows: [own, { ...ja, printing_id: "japanese/gem-pack-volume-3/0904" }] }),
    null,
  );
  assert.equal(await prove({ rows: [] }), null);
});

test("extended CTC fractions keep their printed padding and reject malformed numeric codes", () => {
  const sources = readings(
    ["left", { "0704/09": 10, "00704/09": 15, "0704/0009": 15 }],
    ["left", { "0704/09": 15, "0704/09/1": 15 }],
  );
  assert.deepEqual(numberEvidence(...sources), {
    general: { value: "0704/09", votes: 25 },
    corner: null,
    padded: "0704/09",
  });
  assert.equal(numberEvidence(...readings(["left", { "0704/09": 20 }])).padded, null);
  assert.equal(
    numberEvidence(...readings(["left", { "1001/04": 8 }], ["left", { "1001/04": 8 }])).padded,
    "1001/04",
  );
});

test("a missing catalog title needs a separate unambiguous set mark", async () => {
  const incomplete = { rows: [{ ...own, title: null }], marked: [card] };
  const mark = { code: "CBB3C", language: "zh-Hans" };
  assert.equal(await prove(incomplete), null);
  assert.equal(await prove({ ...incomplete, mark: { ...mark, code: "CBB1C" } }), null);
  assert.equal(await prove({ ...incomplete, mark: { ...mark, language: "ja" } }), null);
  assert.equal(await prove({ ...incomplete, mark, marked: [card, masterBall] }), null);
  assert.equal(await prove({ ...incomplete, mark, rows: [...incomplete.rows, ja] }), null);
  assert.equal(await prove({ ...incomplete, mark }), card);
});

test(
  "the installed Gem Pack catalog confirms the literal printing and refuses a same-art variant",
  { skip: !process.env.POKELOCAL_CATALOG_DIR },
  async (t) => {
    const catalog = new LocalCatalog(process.env.POKELOCAL_CATALOG_DIR);
    t.after(() => catalog.close());
    const set = "zh-hans/gem-pack-volume-1";
    const wanted = catalog.get(set + "/0704");
    const sibling = catalog.get(set + "/0705");
    assert.equal(wanted.number, "0704/09");
    assert.equal(wanted.painting_id, sibling.painting_id);
    assert.deepEqual(catalog.number(wanted.painting_id, "zh-Hans", "704/9"), [wanted]);
    const read = numberEvidence(
      ...readings(["left", { "0704/09": 10 }], ["left", { "0704/09": 15 }]),
    );
    const options = {
      minimum: 0.84,
      margin: 0.06,
      codes: { [set]: "CBB1C" },
      readKnownMark: () => ({ code: "CBB1C", language: "zh-Hans" }),
    };
    const anchor = { ...wanted, similarity: 0.92 };
    const sameArt = { ...sibling, similarity: 0.91 };
    assert.deepEqual(
      await matchPaddedPrinting(read, [anchor, sameArt], defaultObservation, catalog, options),
      anchor,
    );
    assert.equal(
      await matchPaddedPrinting(read, [sameArt, anchor], defaultObservation, catalog, options),
      null,
    );
    assert.equal(
      await matchPaddedPrinting(read, [anchor], defaultObservation, catalog, {
        ...options,
        readKnownMark: () => null,
      }),
      null,
    );
  },
);

const quaxly = {
  printing_id: "zh-hans/gem-pack-volume-1/0502",
  set_id: "zh-hans/gem-pack-volume-1",
  painting_id: "quaxly-n4qn",
  number: "0502/09",
  similarity: 0.964,
  language: "zh-Hans",
};
const quaxlyOtherFoil = {
  ...quaxly,
  printing_id: "zh-hans/gem-pack-volume-1/0501",
  number: "0501/09",
  similarity: 0.947,
};

function verifyLeadingZero({
  literal = quaxly.number,
  worldwide = [quaxly, quaxlyOtherFoil],
  matches = [quaxly],
  votes = 27,
  corner = null,
  padded = null,
} = {}) {
  const runtime = {
    catalog: {
      number: (painting, language, number) => {
        assert.equal(painting, quaxly.painting_id);
        assert.equal(language, quaxly.language);
        assert.equal(number, "502/9");
        return matches;
      },
    },
  };
  return ScannerRuntime.prototype.verifiedNumber.call(
    runtime,
    { general: { value: literal, votes }, corner, padded },
    () => assert.fail("This established full fraction needs no set mark"),
    worldwide,
    worldwide,
    quaxly.language,
    null,
  );
}

test("preserves exact Quaxly when literal and catalog match the original full number evidence", async () => {
  const result = await verifyLeadingZero();
  assert.equal(result?.status, "exact");
  assert.equal(result?.candidates[0].printing_id, quaxly.printing_id);
});

test("rejects a wrong foil and requires the same printed literal on the returned catalog row", async () => {
  assert.equal(await verifyLeadingZero({ worldwide: [quaxlyOtherFoil] }), null);
  assert.equal(await verifyLeadingZero({ matches: [quaxlyOtherFoil] }), null);
  assert.equal(await verifyLeadingZero({ matches: [{ ...quaxly, number: "502/9" }] }), null);
  assert.equal(await verifyLeadingZero({ worldwide: [{ ...quaxly, number: "502/9" }] }), null);
});

test("a short number, contradictory print evidence or few votes cannot prove a padded print", async () => {
  assert.equal(await verifyLeadingZero({ literal: "502/9" }), null);
  const extended = { ...quaxly, printing_id: "zh-hans/gem-pack-volume-1/1202", number: "1202/05" };
  assert.equal(
    await verifyLeadingZero({
      literal: extended.number,
      worldwide: [extended],
      matches: [extended],
    }),
    null,
  );
  assert.equal(await verifyLeadingZero({ corner: "501/9" }), null);
  assert.equal(await verifyLeadingZero({ padded: "0501/09" }), null);
  assert.equal(await verifyLeadingZero({ votes: 4 }), null);
});

test("the literal branch still requires a direct strong match and unique catalog result", async () => {
  assert.equal(
    await verifyLeadingZero({ worldwide: [quaxlyOtherFoil, { ...quaxly, similarity: 0.89 }] }),
    null,
  );
  assert.equal(await verifyLeadingZero({ matches: [quaxly, quaxlyOtherFoil] }), null);
});
