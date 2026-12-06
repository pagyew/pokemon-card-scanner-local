import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import {
  InvalidFrame,
  ScannerRuntime,
  releaseRecognition,
  scan,
  scanBurst,
} from "../lib/recognition/index.mjs";

const firstCard = {
  printing_id: "english/first/1",
  painting_id: "one",
  number: "1/100",
  language: "en",
  set_id: "english/first",
};
const reprint = {
  ...firstCard,
  printing_id: "english/later/2",
  number: "2/100",
  set_id: "english/later",
};
const otherArt = { ...reprint, printing_id: "english/later/3", painting_id: "two" };
const art = {
  status: "art",
  reason: "printing_unconfirmed",
  candidates: [firstCard, reprint],
  capture_hint: "card_too_small",
};
const exact = { status: "exact", reason: null, candidates: [reprint, firstCard] };
const unknown = { status: "unknown", reason: "no_card", candidates: [] };
const noMatch = { status: "unknown", reason: "no_confident_match", candidates: [] };

function front(card, { x = 120, similarity = 0.96 } = {}) {
  const ranking = [{ printingId: card.printing_id, artwork: card.painting_id, similarity }];
  return {
    confidence: 0.94,
    core: ranking,
    worldwide: ranking,
    quad: [
      [x, 65],
      [x + 160, 65],
      [x + 160, 290],
      [x, 290],
    ],
  };
}

function scene(fronts, hasCutOff = false) {
  return { fronts, hasCutOff };
}

function setup({ first = art, next = exact, primary = scene([front(firstCard)]), alternate } = {}) {
  const calls = [];
  const cards = new Map([firstCard, reprint, otherArt].map((card) => [card.printing_id, card]));
  const runtime = new ScannerRuntime(
    { corners: { codes: { "english/first": "FIRST", "english/later": "LATER" } } },
    null,
    {
      get: (id) => cards.get(id),
      languages: new Set(["en"]),
      number: (painting, language, number) =>
        [...cards.values()].filter(
          (card) =>
            card.painting_id === painting && card.language === language && card.number === number,
        ),
    },
    {},
  );
  const primaryImage = {
    width: 400,
    height: 360,
    data: Buffer.from([1]),
  };
  const alternateImage = { ...primaryImage, data: Buffer.from([2]) };
  runtime.locate = async (image) => {
    if (image.data[0] === 1) {
      calls.push("locate primary");
      return primary;
    }
    calls.push("locate alternate");
    return alternate ?? scene([front(reprint, { x: 128 })]);
  };
  runtime.decide = async (_image, _front, _language, _setId, { numberOnly = false } = {}) => {
    calls.push(numberOnly ? "verify alternate number" : "decide primary");
    return numberOnly ? next : first;
  };
  return {
    runtime,
    primaryImage,
    alternateImage,
    calls,
    burst: () => runtime.scanBurst(primaryImage, async () => alternateImage, "en"),
  };
}

test("scan keeps its single-frame result and an exact burst never decodes the alternate", async () => {
  const { runtime, primaryImage, calls } = setup({ first: exact });
  assert.equal(await runtime.scan(primaryImage, "en"), exact);
  calls.length = 0;
  const readAlternate = () => assert.fail("exact first frame must not use the alternate");
  assert.deepEqual(await runtime.scanBurst(primaryImage, readAlternate, "en"), {
    ...exact,
    frames_used: 1,
  });
  assert.deepEqual(calls, ["locate primary", "decide primary"]);
});

test("the alternate can independently confirm the print of the same visible artwork", async () => {
  const { burst, calls } = setup();
  assert.deepEqual(await burst(), { ...exact, frames_used: 2 });
  assert.deepEqual(calls, [
    "locate primary",
    "decide primary",
    "locate alternate",
    "verify alternate number",
  ]);
});

test("same-art print choices can be resolved but mixed-art choices cannot", async () => {
  const choices = { ...art, status: "ambiguous", reason: "choose_printing" };
  assert.deepEqual(await setup({ first: choices }).burst(), { ...exact, frames_used: 2 });
  const differentArt = { ...choices, candidates: [firstCard, otherArt] };
  assert.deepEqual(await setup({ first: differentArt }).burst(), {
    ...differentArt,
    frames_used: 1,
  });
  const doubtful = scene([front(firstCard, { similarity: 0.89 })]);
  assert.deepEqual(await setup({ first: choices, primary: doubtful }).burst(), {
    ...choices,
    frames_used: 1,
  });
});

test("unknown, cut-off and inconclusive alternates add no printing and preserve the original reason", async () => {
  for (const alternate of [
    scene([]),
    scene([front(reprint)], true),
    scene([front(reprint, { similarity: 0.89 })]),
  ]) {
    const { burst, calls } = setup({ alternate });
    assert.deepEqual(await burst(), { ...art, frames_used: 2 });
    assert.equal(calls.includes("verify alternate number"), false);
  }
  assert.deepEqual(await setup({ next: null }).burst(), { ...art, frames_used: 2 });
  const { burst, calls } = setup({ primary: scene([]) });
  assert.deepEqual(await burst(), { ...unknown, frames_used: 1 });
  assert.deepEqual(calls, ["locate primary"]);
});

test("another art or a displaced card does not get the first card saved as artwork", async () => {
  for (const candidate of [front(otherArt), front(reprint, { x: 222 })]) {
    const { burst, calls } = setup({ alternate: scene([candidate]) });
    assert.deepEqual(await burst(), { ...noMatch, frames_used: 2 });
    assert.equal(calls.includes("verify alternate number"), false);
  }
  const mismatchedExact = { ...exact, candidates: [otherArt] };
  assert.deepEqual(await setup({ next: mismatchedExact }).burst(), { ...noMatch, frames_used: 2 });
});

test("printing or language conflicts from the first view force manual review", async () => {
  for (const evidence of [
    { print_evidence: firstCard.printing_id },
    { diagnostic: { corner_number: "1/100", corner_votes: 14 } },
    { diagnostic: { general_number: "1/100", general_votes: 5 } },
    { diagnostic: { corner_number: "0002/100" } },
    { diagnostic: { set_code: "FIRST" } },
  ]) {
    const conflict = await setup({ first: { ...art, ...evidence } }).burst();
    assert.equal(conflict.status, "ambiguous");
    assert.equal(conflict.reason, "choose_printing");
    assert.equal(conflict.frames_used, 2);
    assert.equal(conflict.print_evidence, undefined);
  }
  const first = { ...art, diagnostic: { observed_language: "ja", language_confidence: 0.91 } };
  const conflict = await setup({ first }).burst();
  assert.equal(conflict.status, "ambiguous");
  assert.equal(conflict.reason, "check_language");
  const oppositeLanguage = {
    ...noMatch,
    diagnostic: { observed_language: "ja", language_confidence: 0.92 },
  };
  assert.deepEqual(await setup({ next: oppositeLanguage }).burst(), {
    status: "ambiguous",
    reason: "check_language",
    candidates: art.candidates,
    frames_used: 2,
  });

  const noise = { ...art, diagnostic: { general_number: "8/150", general_votes: 5 } };
  assert.deepEqual(await setup({ first: noise }).burst(), { ...exact, frames_used: 2 });
});

test("multiple cards on either used frame keep the existing manual-choice reason", async () => {
  const multiple = scene([front(firstCard), front(otherArt, { x: 222 })]);
  const expected = {
    status: "ambiguous",
    reason: "multiple_cards",
    candidates: [
      { ...firstCard, similarity: 0.96 },
      { ...otherArt, similarity: 0.96 },
    ],
  };
  assert.deepEqual(await setup({ primary: multiple }).burst(), { ...expected, frames_used: 1 });
  assert.deepEqual(await setup({ alternate: multiple }).burst(), { ...expected, frames_used: 2 });
});

test("a missing or identical alternate and a different frame geometry need no second inference", async () => {
  const { runtime, primaryImage, alternateImage, calls } = setup();
  for (const load of [
    null,
    async () => null,
    async () => ({ ...primaryImage, data: Buffer.from(primaryImage.data) }),
    async () => ({ ...alternateImage, width: 401 }),
  ]) {
    assert.deepEqual(await runtime.scanBurst(primaryImage, load, "en"), {
      ...art,
      frames_used: 1,
    });
  }
  assert.equal(calls.includes("locate alternate"), false);
});

test("the byte entry point uses one runtime queue and an optional invalid alternate leaves the first scan", async (t) => {
  const { runtime, calls } = setup();
  const dataDir = "/recognition-burst-test";
  t.mock.method(ScannerRuntime, "load", async () => runtime);
  const queue = t.mock.method(runtime, "queue");
  t.mock.method(runtime, "close", async () => {});
  const encode = (r) =>
    sharp({ create: { width: 400, height: 360, channels: 3, background: { r, g: 0, b: 0 } } })
      .png()
      .toBuffer();
  const [first, alternate] = await Promise.all([encode(1), encode(2)]);

  try {
    assert.deepEqual(await scanBurst(first, alternate, { dataDir, language: "en" }), {
      ...exact,
      frames_used: 2,
    });
    assert.equal(queue.mock.callCount(), 1);
    assert.deepEqual(await scanBurst(first, Buffer.from("invalid"), { dataDir }), {
      ...art,
      frames_used: 1,
    });
    assert.deepEqual(await scanBurst(first, Buffer.from(first), { dataDir }), {
      ...art,
      frames_used: 1,
    });
    assert.deepEqual(await scan(first, { dataDir }), art);
    assert.equal(calls.filter((entry) => entry === "locate alternate").length, 1);
    await assert.rejects(scanBurst(Buffer.from("invalid"), alternate, { dataDir }), InvalidFrame);
    assert.equal(queue.mock.callCount(), 4);
  } finally {
    await releaseRecognition(dataDir);
  }
});
