import assert from "node:assert/strict";
import test from "node:test";
import { createFrameSampler } from "../components/scanner/camera-frame.mjs";

function fixture(frames) {
  let index = 0;
  let captured;
  let probeFrame;
  let encoded = 0;
  const video = {
    videoWidth: 2400,
    videoHeight: 1800,
    readyState: 4,
    getVideoPlaybackQuality() {
      const current = frames[Math.min(index++, frames.length - 1)];
      probeFrame = current;
      return { totalVideoFrames: current.number };
    },
  };
  let created = 0;
  const probe = {
    drawImage() {},
    getImageData(_x, _y, width, height) {
      const frame = probeFrame || frames[0];
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        const value = frame.light + (frame.stripes && i % 2 ? 80 : 0);
        pixels.set([value, value, value, 255], i * 4);
      }
      return { data: pixels };
    },
  };
  globalThis.document = {
    createElement() {
      const isProbe = created++ === 0;
      return {
        getContext: () =>
          isProbe
            ? probe
            : {
                drawImage(_video, ...rect) {
                  captured = { frame: probeFrame.number, rect };
                },
              },
        toBlob(resolve) {
          encoded++;
          resolve(captured);
        },
      };
    },
  };
  const read = createFrameSampler();
  const source = () => [0, 0, 2400, 1800];
  return {
    read: (current, confirmed) => read(video, source, current || (() => true), confirmed),
    prefetch: (current = () => true) => read.prefetch(video, source, current),
    encoded: () => encoded,
  };
}

test("a stationary preview can provide one picture, never two confirmations of one decoded frame", async () => {
  const { read } = fixture([{ number: 12, light: 140 }]);
  assert.equal((await read()).blob.frame, 12);
  assert.equal(await read(), null);
});

test("hand motion still yields the clearest recent shot bounded by 1920 pixels", async () => {
  const { read } = fixture([
    { number: 1, light: 110 },
    { number: 2, light: 90, stripes: true },
    { number: 3, light: 20 },
    { number: 4, light: 210 },
  ]);
  const shot = await read();
  assert.equal(shot.blob.frame, 2);
  assert.deepEqual(shot.blob.rect.slice(-2), [1920, 1440]);
});

test("stopping the stream while waiting for the next frame discards the burst", async () => {
  const { read } = fixture([
    { number: 1, light: 140 },
    { number: 2, light: 140 },
  ]);
  let active = true;
  const pending = read(() => active);
  active = false;
  assert.equal(await pending, null);
});

test("only a just-confirmed unchanged view may skip work; a changed card wakes immediately", async () => {
  const steady = (n) => ({ number: n, light: 140 });
  const { read } = fixture([
    steady(1),
    steady(2),
    steady(3),
    steady(4),
    { number: 5, light: 40 },
    { number: 6, light: 40 },
  ]);
  const first = await read();
  const confirmed = { pixels: first.pixels, until: performance.now() + 650 };
  assert.equal(await read(null, confirmed), null);
  assert.equal((await read(null, confirmed)).blob.frame, 6);
});

test("inference overlaps selection while only the sharp retained frame is encoded", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const { prefetch, encoded } = fixture([
    { number: 1, light: 140 },
    { number: 2, light: 140, stripes: true },
    { number: 3, light: 20 },
  ]);
  const producer = prefetch();
  now = 70;
  t.mock.timers.tick(70);
  now = 140;
  t.mock.timers.tick(70);
  assert.equal(encoded(), 0);
  const consume = producer.finish();
  assert.equal((await consume()).blob.frame, 2);
  assert.equal(await consume(), null);
  assert.equal(encoded(), 1);
});

test("an expired or invalidated retained frame never reaches the encoder", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let now = 0;
  let current = true;
  t.mock.method(performance, "now", () => now);
  const samples = [
    { number: 1, light: 100 },
    { number: 2, light: 120 },
    { number: 3, light: 150 },
    { number: 4, light: 120 },
    { number: 5, light: 130 },
    { number: 6, light: 150 },
  ];
  const { prefetch, encoded } = fixture(samples);

  const producer = prefetch(() => current);
  t.mock.timers.tick(70);
  now = 500;
  assert.equal(producer.finish(), null);

  const next = prefetch(() => current);
  t.mock.timers.tick(70);
  const consume = next.finish();
  current = false;
  assert.equal(await consume(), null);
  assert.equal(encoded(), 0);

  current = true;
  const stopped = prefetch(() => current);
  t.mock.timers.tick(70);
  stopped.stop();
  assert.equal(stopped.finish(), null);
  assert.equal(encoded(), 0);
});
