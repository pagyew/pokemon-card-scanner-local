import assert from "node:assert/strict";
import test from "node:test";
import { createCaptureBurst, inspectCapture } from "../components/scanner/capture-burst.mjs";

const quad = [
  [0.08, 0.06],
  [0.92, 0.06],
  [0.92, 0.94],
  [0.08, 0.94],
];

function pixels(width = 72, height = 96, band = null) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const shine = band && y >= band[0] && y <= band[1];
      const value = shine ? 254 : (Math.trunc(x / 4) + Math.trunc(y / 4)) % 2 ? 80 : 155;
      pixels.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  return pixels;
}

function virtualCapture(frames, afterFrame = () => {}) {
  let time = 0;
  let encoded = 0;
  let cleared = 0;
  const transforms = [];
  const video = { videoWidth: 1200, videoHeight: 1800, readyState: 2, currentTime: 0 };
  const source = () => [0, 0, 1200, 1800];
  const read = createCaptureBurst({
    wait: async (ms) => {
      time += ms;
      video.currentTime = Math.min(video.currentTime + 1, frames.length - 1);
      afterFrame(video, time);
    },
    clock: () => time,
    createCanvas: () => {
      let drawnFrame = null;
      return {
        getContext: () => ({
          drawImage(v) {
            drawnFrame = v.currentTime;
          },
          clearRect() {
            cleared++;
          },
          getImageData() {
            return { data: frames[drawnFrame] };
          },
          save() {},
          translate(x, y) {
            transforms.push([x, y]);
          },
          scale(x, y) {
            transforms.push([x, y]);
          },
          restore() {},
        }),
        toBlob(resolve) {
          encoded++;
          resolve({ frame: drawnFrame });
        },
      };
    },
  });
  return {
    read,
    video,
    source,
    encoded: () => encoded,
    cleared: () => cleared,
    transforms,
    time: () => time,
  };
}

test("scores broad glare on the card, including a bright band over its lower print", () => {
  const clean = inspectCapture(pixels(), 72, 96, quad);
  const top = inspectCapture(pixels(72, 96, [12, 31]), 72, 96, quad, clean.luma);
  const bottom = inspectCapture(pixels(72, 96, [65, 87]), 72, 96, quad);
  assert.equal(clean.quality.glare, 0);
  assert.ok(top.quality.glare > 0.1);
  assert.ok(bottom.quality.glare > 0.1);
  assert.ok(top.quality.motion > 0);
});

test("encodes one original image from a bounded moving-glare burst", async () => {
  const clean = pixels();
  const moving = [pixels(72, 96, [12, 31]), pixels(72, 96, [65, 87]), clean, clean];
  const { read, video, source, encoded, time } = virtualCapture(moving);
  const result = await read(video, source, () => true, {
    observe: () => ({ epoch: 1, state: "present", card: { quad } }),
  });
  assert.ok(result.blob.frame >= 2);
  assert.equal(result.quality.glare, 0);
  assert.ok(result.quality.peakGlare > 0.1);
  assert.equal(result.quality.samples, 4);
  assert.equal(result.pixels.length, 72 * 96);
  assert.equal(encoded(), 1);
  assert.ok(time() <= 260);
});

test("keeps the original motion choice for stationary glare and replaces it only for lower glare", async () => {
  const glare = pixels(72, 96, [12, 31]);
  const stationary = virtualCapture([glare, glare, glare, glare, glare]);
  const same = await stationary.read(stationary.video, stationary.source, () => true, {
    aim: quad,
  });
  assert.equal(same.blob.frame, 1);
  assert.ok(same.quality.glare > 0.1);
  assert.equal(stationary.encoded(), 1);
  assert.equal(stationary.cleared(), 3);

  const clean = pixels();
  const receding = virtualCapture([glare, glare, clean, clean]);
  const better = await receding.read(receding.video, receding.source, () => true, { aim: quad });
  assert.ok(better.blob.frame >= 2);
  assert.equal(better.quality.glare, 0);
  assert.equal(receding.encoded(), 1);
  assert.equal(receding.cleared(), 3);
});

test("mirrors only the capture when requested and never re-encodes a stalled video frame", async () => {
  const { read, video, source, encoded, transforms } = virtualCapture([pixels()]);
  const result = await read(video, source, () => true, { aim: quad, flipX: true });
  assert.equal(result.blob.frame, 0);
  assert.equal(result.quality.samples, 1);
  assert.deepEqual(transforms, [
    [1200, 0],
    [-1, 1],
  ]);
  assert.equal(await read(video, source, () => true, { aim: quad }), null);
  assert.equal(encoded(), 1);
});

test("discards a retained image if the card, geometry or capture activity changes", async () => {
  const frame = pixels();
  const changed = virtualCapture([frame, frame]);
  assert.equal(
    await changed.read(changed.video, changed.source, () => true, {
      observe: () => ({ epoch: changed.video.currentTime, card: { quad } }),
    }),
    null,
  );
  assert.equal(changed.encoded(), 0);
  const resized = virtualCapture([frame, frame], (video) => {
    video.videoWidth++;
  });
  assert.equal(await resized.read(resized.video, resized.source, () => true, { aim: quad }), null);
  const cancelled = virtualCapture([frame, frame]);
  assert.equal(
    await cancelled.read(cancelled.video, cancelled.source, () => cancelled.time() === 0, {
      aim: quad,
    }),
    null,
  );
  assert.equal(resized.encoded() + cancelled.encoded(), 0);
});
