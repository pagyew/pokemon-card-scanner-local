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

function varied(frame, dx = 1) {
  return frame.map((value, i) => (i % 4 === 3 ? value : value + dx));
}

const present = (shape = quad) => ({ epoch: 1, state: "present", card: { quad: shape } });

function virtualCapture(frames, afterFrame = () => {}, encode) {
  let time = 0;
  let encoded = 0;
  let cleared = 0;
  const transforms = [];
  const draws = [];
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
          drawImage(v, ...crop) {
            drawnFrame = v.currentTime;
            draws.push({ frame: drawnFrame, crop });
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
        toBlob(resolve, mime) {
          encoded++;
          const blob = { frame: drawnFrame, mime };
          if (encode) encode(resolve, blob);
          else resolve(blob);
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
    draws,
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

test("keeps the previous usable frame when glare and motion both select the new one", async () => {
  const first = pixels().map((n, i) => (i % 4 === 3 ? n : n === 80 ? 110 : 130));
  const second = first.map((n, i) => (i % 4 === 3 ? n : n === 110 ? 107 : 133));
  const capture = virtualCapture([first, second]);
  const shot = await capture.read(capture.video, capture.source, () => true, {
    observe: () => present(),
  });
  assert.equal(shot.blob.frame, 1);
  assert.equal(shot.alternateBlob.frame, 0);
  assert.equal(capture.draws.filter(({ crop }) => crop[6] === 1200).length, 2);
});

test("pairs distinct original frames with the same crop and reflection", async () => {
  const clean = pixels();
  const { read, video, encoded, draws, transforms } = virtualCapture([clean, varied(clean)]);
  const result = await read(
    video,
    () => [130, 210, 900, 1200],
    () => true,
    {
      observe: () => present(),
      flipX: true,
    },
  );
  assert.equal(encoded(), 2);
  assert.notEqual(result.blob.frame, result.alternateBlob.frame);
  assert.equal(result.blob.mime, "image/jpeg");
  assert.equal(result.alternateBlob.mime, "image/jpeg");
  assert.deepEqual(
    draws.filter(({ crop }) => crop[6] === 900),
    [0, 1].map((frame) => ({
      frame,
      crop: [130, 210, 900, 1200, 0, 0, 900, 1200],
    })),
  );
  assert.deepEqual(transforms, [
    [900, 0],
    [-1, 1],
    [900, 0],
    [-1, 1],
  ]);
});

test("keeps a single frame when the original samples are identical or capture is manual", async () => {
  const clean = pixels();
  const same = virtualCapture([clean, clean]);
  assert.equal(
    (await same.read(same.video, same.source, () => true, { observe: () => present() }))
      .alternateBlob,
    undefined,
  );
  const manual = virtualCapture([clean, varied(clean)]);
  assert.equal(
    (await manual.read(manual.video, manual.source, () => true, { aim: quad })).alternateBlob,
    undefined,
  );
  assert.equal(same.encoded(), 1);
  assert.equal(manual.encoded(), 1);
});

test("keeps a single frame when the outline shifts or disappears within a burst", async () => {
  const clean = pixels();
  for (const late of [{ ...present(), card: null }, present(quad.map(([x, y]) => [x + 0.03, y]))]) {
    const { read, video, source, encoded } = virtualCapture([clean, varied(clean)]);
    const result = await read(video, source, () => true, {
      aim: quad,
      observe: () => (video.currentTime === 0 ? present() : late),
    });
    assert.equal(result.alternateBlob, undefined);
    assert.equal(encoded(), 1);
  }
});

test("rejects a second card in the same position, including a change confined to a corner", async () => {
  const clean = pixels();
  const changed = varied(clean);
  for (let y = 12; y <= 20; y++) {
    for (let x = 14; x <= 22; x++) {
      const i = (72 * y + x) * 4;
      for (let channel = 0; channel < 3; channel++) changed[i + channel] += 65;
    }
  }
  const { read, video, source, encoded } = virtualCapture([clean, changed]);
  const result = await read(video, source, () => true, { observe: () => present() });
  assert.equal(result.alternateBlob, undefined);
  assert.equal(encoded(), 1);
});

test("discards a pair if capture is cancelled while its JPEGs are encoding", async () => {
  const clean = pixels();
  const jobs = [];
  const { read, video, source } = virtualCapture(
    [clean, varied(clean)],
    undefined,
    (finish, blob) => jobs.push(() => finish(blob)),
  );
  let current = true;
  const shot = read(video, source, () => current, { observe: () => present() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.length, 2);
  current = false;
  jobs.forEach((job) => job());
  assert.equal(await shot, null);
});

test("discards the burst when the crop changes between otherwise stable frames", async () => {
  const clean = pixels();
  const { read, video, encoded } = virtualCapture([clean, varied(clean)]);
  const result = await read(
    video,
    () => [video.currentTime * 10, 0, 900, 1200],
    () => true,
    {
      observe: () => present(),
    },
  );
  assert.equal(result, null);
  assert.equal(encoded(), 0);
});

test("an unavailable alternate JPEG leaves the original JPEG usable", async () => {
  const clean = pixels();
  let primary;
  const { read, video, source } = virtualCapture(
    [clean, varied(clean)],
    undefined,
    (finish, blob) => {
      if (primary) finish(null);
      else {
        primary = blob;
        finish(blob);
      }
    },
  );
  const result = await read(video, source, () => true, { observe: () => present() });
  assert.equal(result.blob, primary);
  assert.equal(result.alternateBlob, undefined);
});
