import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cosine,
  normalizeLanguage,
  normalizeNumber,
  numpyMatrix,
} from "../lib/recognition/assets.mjs";
import { parseDiagnostic, withScanDiagnostic } from "../lib/recognition/diagnostic.mjs";
import { coverage, cutOff, orderQuad } from "../lib/recognition/geometry.mjs";
import { InvalidFrame, ScannerUnavailable, hint, scan, warmup } from "../lib/recognition/index.mjs";
import { PrintedText } from "../lib/recognition/text.mjs";
import { warp } from "../lib/recognition/pixels.mjs";

function matrix() {
  const prefix = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 0, 0]);
  const dict = "{'descr': '<f2', 'fortran_order': False, 'shape': (2, 2), }";
  const header = Buffer.from(dict.padEnd(69, " ") + "\n");
  prefix.writeUInt16LE(header.length, 8);
  return Buffer.concat([
    prefix,
    header,
    Buffer.from([0x00, 0x3c, 0x00, 0xbc, 0x00, 0x38, 0x00, 0x40]),
  ]);
}

test("scan diagnostics retain only bounded model attributes and leave exact results intact", () => {
  const result = { status: "art", candidates: [], print_evidence: "zh-hans/deck/181" };
  const observations = {
    language: { language: "zh-Hans", confidence: 0.899847 },
    anchor: { similarity: 0.84804 },
    read: { corner: "11/151", corner_votes: 14, general: { value: "41/151", votes: 9 } },
    setCode: "CSM1BC",
  };
  assert.deepEqual(withScanDiagnostic(result, observations), {
    ...result,
    diagnostic: {
      observed_language: "zh-Hans",
      language_confidence: 0.8998,
      visual_similarity: 0.848,
      corner_number: "11/151",
      corner_votes: 14,
      general_number: "41/151",
      general_votes: 9,
      set_code: "CSM1BC",
    },
  });
  const exact = { ...result, status: "exact" };
  assert.equal(withScanDiagnostic(exact, observations), exact);
  assert.equal(
    parseDiagnostic(
      '{"observed_language":"outside","language_confidence":2,"visual_similarity":19,"corner_number":"1234","general_number":"other text","set_code":"https://example.test/","picture":"private"}',
    ),
    null,
  );
  assert.deepEqual(parseDiagnostic('{"general_number":"58/132","general_votes":181}'), {
    general_number: "58/132",
  });
});

test("loads the prepared half-precision matrix without any conversion service", () => {
  const bytes = matrix();
  const parsed = numpyMatrix(bytes);
  assert.deepEqual([parsed.rowCount, parsed.columnCount], [2, 2]);
  assert.equal(cosine(parsed, 0, new Float32Array([1, 1])), 0);
  assert.equal(cosine(parsed, 1, new Float32Array([1, 1])), 2.5);
  assert.throws(() => numpyMatrix(bytes.subarray(0, -2)), ScannerUnavailable);
});

test("retains a full card beyond the edge hint while detecting a separate sliver", () => {
  const full = {
    confidence: 0.9,
    quad: orderQuad([
      [190, 160],
      [60, 350],
      [50, 160],
      [190, 350],
    ]),
  };
  const sliver = {
    confidence: 0.8,
    quad: [
      [0, 40],
      [16, 40],
      [16, 200],
      [0, 200],
    ],
  };
  assert.deepEqual(
    cutOff([full, sliver], 400, 400, 0.2).map((box) => box.cutOff),
    [false, true],
  );
  const enclosed = [
    [55, 170],
    [120, 170],
    [120, 230],
    [55, 230],
  ];
  assert.ok(coverage(enclosed, full.quad) > 0.9);
  assert.equal(coverage(sliver.quad, full.quad), 0);
});

test("suggests moving closer for only a small, complete art match with room in the source frame", () => {
  const frame = { width: 720, height: 720 };
  const result = {
    status: "art",
    reason: "printing_unconfirmed",
    candidates: [{ printing_id: "english/double-crisis/9", painting_id: "example" }],
  };
  const box = {
    confidence: 0.7,
    quad: [
      [180, 120],
      [520, 120],
      [520, 600],
      [180, 600],
    ],
  };
  const closer = hint(result, box, false, frame);
  assert.deepEqual(closer, { ...result, capture_hint: "card_too_small" });
  assert.equal(closer.candidates, result.candidates);
  assert.deepEqual(
    hint(result, { ...box, quad: [...box.quad.slice(1), box.quad[0]] }, false, frame),
    closer,
  );

  for (const [candidate, detection, cutOff, image] of [
    [result, box, true, frame],
    [result, { ...box, cutOff: true }, false, frame],
    [result, { ...box, confidence: 0.67 }, false, frame],
    [result, { ...box, quad: box.quad.slice(1) }, false, frame],
    [result, { ...box, quad: box.quad.map(([x, y]) => [x, y === 600 ? 601 : y]) }, false, frame],
    [result, box, false, { width: 720, height: 630 }],
    [{ ...result, print_evidence: "english/double-crisis/9" }, box, false, frame],
    [{ ...result, reason: "check_language" }, box, false, frame],
    [{ ...result, status: "exact" }, box, false, frame],
  ])
    assert.equal(hint(candidate, detection, cutOff, image), candidate);
});

test("keeps the existing unknown and ambiguous guidance below 240 source pixels", () => {
  const frame = { width: 161, height: 240 };
  const detected = {
    confidence: 0.68,
    quad: [
      [0, 0],
      [161, 0],
      [161, 239],
      [0, 239],
    ],
  };
  for (const status of ["unknown", "ambiguous"]) {
    const result = { status, candidates: [] };
    assert.equal(hint(result, detected, false, frame).capture_hint, "card_too_small");
    assert.equal(hint(result, detected, true, frame), result);
  }
});

test("rectifies a complete axis-aligned view without shifting its pixels", () => {
  const data = Uint8Array.from([9, 0, 0, 18, 0, 0, 27, 0, 0, 36, 0, 0]);
  const card = warp(
    { data, width: 2, height: 2, channels: 3 },
    [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ],
    2,
    2,
  );
  assert.deepEqual(card.data, data);
});

test("validates input and does not infer a supported scan language from a foreign tag", async () => {
  assert.equal(normalizeLanguage("zh-CN"), "zh-Hans");
  assert.throws(() => normalizeLanguage("zh-Hant"), RangeError);
  assert.equal(normalizeNumber("００２ / ０６７"), "2/67");
  await assert.rejects(scan(Buffer.from("not an image")), InvalidFrame);
  await assert.rejects(warmup("/this-scanner-fixture-does-not-exist"), ScannerUnavailable);
});

test("free OCR retains a four-digit printed fraction without accepting embedded numbers", async () => {
  const read = async (...lines) => {
    const text = new PrintedText();
    text.lines = async () => lines.map((text) => ({ text, confidence: 0.99, minConfidence: 0.88 }));
    return text.freeNumber(null);
  };
  assert.equal(await read("０７０４ ／ ０９ ★", "0704/09"), "0704/09");
  assert.equal(await read("002/067", "2 / 67"), "2/67");
  assert.equal(await read("0704/09", "0705/09"), null);
  for (const raw of ["00704/09", "0704/0009", "0704/09 / 1", "1 / 0704/09", "A0704/09"]) {
    assert.equal(await read(raw, raw), null);
  }
  assert.deepEqual(parseDiagnostic('{"corner_number":"0704/09","general_number":"00704/09"}'), {
    corner_number: "0704/09",
  });
});
