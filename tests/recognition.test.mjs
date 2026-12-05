import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cosine,
  normalizeLanguage,
  normalizeNumber,
  numpyMatrix,
} from "../lib/recognition/assets.mjs";
import { coverage, cutOff, orderQuad } from "../lib/recognition/geometry.mjs";
import { InvalidFrame, ScannerUnavailable, scan, warmup } from "../lib/recognition/index.mjs";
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
