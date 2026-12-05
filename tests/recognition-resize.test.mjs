import assert from "node:assert/strict";
import { test } from "node:test";
import { resize, resizeGrayInto } from "../lib/recognition/pixels.mjs";

test("grayscale tensor values and neutral padding equal legacy bytes across edge/scale cases", () => {
  const sources = [
    { width: 5, height: 7 },
    { width: 1, height: 5 },
    { width: 8, height: 1 },
    { width: 1, height: 1 },
    { width: 38, height: 52 },
  ];
  let seed = 1;
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return seed >>> 24;
  }
  for (const dimensions of sources) {
    const src = {
      ...dimensions,
      channels: 1,
      data: Uint8Array.from({ length: dimensions.width * dimensions.height }, next),
    };
    for (const [w, h] of [
      [384, 48],
      [17, 48],
      [31, 8],
      [12, 24],
      [1, 1],
    ]) {
      const windows = [
        [0, 0, src.width, src.height],
        [-8, -7, 4.5, 6.6],
        [-0.5, -0.5, src.width + 0.5, src.height + 0.5],
        [-8, -10, -1, -1],
        [src.width + 1, src.height + 1, src.width + 2, src.height + 2],
        [0.2, 0.3, 1.52, 1.25],
        [0, 0, 0, 0],
      ];
      for (const box of windows) {
        const offset = 11,
          stride = w + 6;
        const expected = new Float32Array(offset + stride * h + 13).fill(0.5);
        const actual = expected.slice();
        const sample = resize(src, w, h, box);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++)
            expected[offset + y * stride + x] = sample.data[y * w + x] / 255;
        resizeGrayInto(src, w, h, box, actual, offset, stride);
        assert.ok(
          Buffer.from(expected.buffer).equals(Buffer.from(actual.buffer)),
          JSON.stringify({ source: dimensions, w, h, box }),
        );
      }
    }
  }
});
