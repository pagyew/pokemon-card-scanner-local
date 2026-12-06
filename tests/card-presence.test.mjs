import test from "node:test";
import assert from "node:assert/strict";
import {
  createCardPresenceGate,
  createCardPresenceProbe,
  detectCardPresence,
} from "../components/scanner/card-presence.mjs";

const width = 112;
const height = 144;

function scene({ card = 0, dx = 0, dy = 0, tilt = 0, light = 0, shadow = 0 } = {}) {
  const luma = new Uint8Array(width * height);
  const c = Math.cos(tilt),
    s = Math.sin(tilt);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x - width / 2 - dx,
        py = y - height / 2 - dy;
      const u = c * px + s * py,
        v = -s * px + c * py;
      const inOutline = Math.abs(u) < 33 && Math.abs(v) < 47;
      let value = 42 + ((2 * y + x) % 7);
      if (card && inOutline) {
        const inside = Math.abs(u) < 29 && Math.abs(v) < 41;
        value = 211;
        if (inside && card < 3) {
          const col = Math.floor((u + 30) / 8),
            row = Math.floor((v + 42) / 10);
          const pattern = card === 1 ? (row + col * 3) % 5 : (col * col + row * 3 + 1) % 5;
          value = 50 + 34 * pattern;
        }
      }
      luma[y * width + x] = Math.max(0, Math.min(255, value + light + (shadow * x) / width));
    }
  }
  return { luma, width, height };
}

test("detects a card-shaped detailed outline and rejects an empty or featureless scene", () => {
  assert.equal(detectCardPresence(scene()), null);
  assert.equal(detectCardPresence(scene({ card: 3 })), null);
  const card = detectCardPresence(scene({ card: 1, tilt: 0.18 }));
  assert.ok(card);
  assert.equal(card.quad.length, 4);
  assert.ok(card.quad.every(([x, y]) => x > 0 && x < 1 && y > 0 && y < 1));
});

test("keeps a fully visible card close to the crop edge and rejects a cut-off side", () => {
  const frame = scene({ card: 1 });
  function crop(left, width) {
    const luma = new Uint8Array(width * frame.height);
    for (let y = 0; y < frame.height; y++) {
      const start = y * frame.width + left;
      luma.set(frame.luma.subarray(start, start + width), y * width);
    }
    return { luma, width, height: frame.height };
  }
  const near = detectCardPresence(crop(20, 72));
  assert.ok(near && near.quad[0][0] <= 0.045);
  assert.equal(detectCardPresence(crop(70, 38)), null);
});

test("raises one epoch on distinct stable frames and requires distinct absence", () => {
  const gate = createCardPresenceGate();
  const empty = scene();
  const card = scene({ card: 1 });
  assert.equal(gate.sample(empty, 0).state, "empty");
  assert.equal(gate.sample(card, 1).state, "settling");
  assert.equal(gate.sample(card, 1).state, "settling");
  const entered = gate.sample(card, 2);
  assert.equal(entered.transition, "entered");
  assert.equal(entered.epoch, 1);
  assert.equal(entered.entry, "contour");
  assert.equal(gate.sample(card, 2).transition, null);
  assert.equal(gate.sample(card, 3).transition, null);
  assert.equal(gate.sample(empty, 4).state, "present");
  assert.equal(gate.sample(empty, 4).state, "present");
  assert.equal(gate.sample(empty, 4).clearFrame, null);
  const removed = gate.sample(empty, 5);
  assert.equal(removed.transition, "removed");
  assert.equal(removed.clearFrame, 5);
  assert.equal(gate.sample(card, 6).state, "settling");
  assert.equal(gate.sample(card, 7).epoch, 2);
  assert.equal(gate.sample(card, 7).clearFrame, 5);
  assert.equal(gate.sample(card, 7).entry, "visible_gap");
  gate.reset();
  assert.equal(gate.sample(card, 7).state, "settling");
});

test("a missing outline over textured surroundings is not a confirmed gap", () => {
  const gate = createCardPresenceGate();
  const card = scene({ card: 1 });
  const covered = scene({ card: 3 });
  gate.sample(card, 0);
  gate.sample(card, 1);
  gate.sample(covered, 2);
  const lost = gate.sample(covered, 3);
  assert.equal(lost.transition, "removed");
  assert.equal(lost.clearFrame, null);
  gate.sample(card, 4);
  assert.equal(gate.sample(card, 5).epoch, 2);
  assert.equal(gate.sample(card, 5).clearFrame, null);
  assert.equal(gate.sample(card, 5).entry, "contour");
});

test("two flat black or blown-out frames cannot confirm removal", () => {
  for (const value of [0, 255]) {
    const gate = createCardPresenceGate();
    const card = scene({ card: 1 });
    const noSignal = { ...card, luma: new Uint8Array(width * height).fill(value) };
    gate.sample(card, 0);
    gate.sample(card, 1);
    gate.sample(noSignal, 2);
    assert.equal(gate.sample(noSignal, 3).clearFrame, null);
  }
});

test("two learned observations enter once while intervening geometry misses leave the gate alone", () => {
  const gate = createCardPresenceGate();
  const textured = scene({ card: 3 });
  const blank = scene();
  const card = detectCardPresence(scene({ card: 1 }));
  const observe = (id, value = card) => gate.sample(textured, id, { card: value, learned: true });

  gate.sample(textured, 1);
  assert.equal(observe(1).state, "settling");
  assert.equal(observe(1).state, "settling");
  assert.equal(gate.sample(textured, 2, { waiting: true }).state, "settling");
  assert.equal(observe(3).epoch, 1);
  assert.equal(gate.sample(textured, 4, { waiting: true }).epoch, 1);
  assert.equal(observe(5, null).state, "present");
  assert.equal(gate.sample(textured, 6, { waiting: true }).state, "present");
  assert.equal(observe(7, null).state, "empty");
  assert.equal(observe(8).state, "settling");
  assert.equal(observe(9).epoch, 2);
  assert.equal(gate.sample(blank, 10, { waiting: true }).clearFrame, null);
  assert.equal(gate.sample(blank, 11, { waiting: true }).clearFrame, 11);
  observe(12);
  assert.equal(observe(13).entry, "visible_gap");
  gate.reset();
  observe(14);
  assert.equal(observe(15).epoch, 4);
});

test("jitter, uniform exposure, a broad shadow and one different frame do not replace a card", () => {
  const gate = createCardPresenceGate();
  const a = scene({ card: 1 });
  const b = scene({ card: 2 });
  gate.sample(a, 0);
  assert.equal(gate.sample(a, 1).transition, "entered");
  const moved = scene({ card: 1, dx: 2, dy: -2, tilt: 0.035, light: 23, shadow: -35 });
  assert.equal(gate.sample(moved, 2).transition, null);
  assert.equal(gate.sample(moved, 3).transition, null);
  assert.equal(gate.sample(b, 4).transition, null);
  assert.equal(gate.sample(a, 5).transition, null);
  assert.equal(gate.sample(b, 6).transition, null);
  assert.equal(gate.sample(b, 6).transition, null);
  const swapped = gate.sample(b, 7);
  assert.equal(swapped.transition, "entered");
  assert.equal(swapped.epoch, 2);
  assert.equal(swapped.entry, "texture");
  assert.equal(gate.sample(b, 8).transition, null);
});

test("does not mistake nearby unstable edges for an entered card", () => {
  const gate = createCardPresenceGate();
  assert.equal(gate.sample(scene({ card: 1, dx: -13 }), 0).state, "settling");
  assert.equal(gate.sample(scene({ card: 1, dx: 13 }), 1).state, "settling");
  assert.equal(gate.sample(scene({ card: 1, dx: -13 }), 2).state, "settling");
});

test("the browser adapter reads a small aspect-preserving canvas once per preview frame", () => {
  const savedDocument = globalThis.document;
  const commands = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (...args) => commands.push(args),
      getImageData: (_, __, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    }),
  };
  globalThis.document = { createElement: () => canvas };
  try {
    const probe = createCardPresenceProbe();
    const video = { readyState: 2 };
    const crop = [100, 0, 800, 1200];
    assert.equal(probe.sample(video, crop, 0).state, "empty");
    assert.deepEqual(commands, [[video, ...crop, 0, 0, 96, 144]]);
    assert.equal(probe.sample(video, crop, 0).transition, null);
    assert.equal(commands.length, 1);
    probe.reset();
    probe.sample(video, crop, 0);
    assert.equal(commands.length, 2);
  } finally {
    if (savedDocument === undefined) delete globalThis.document;
    else globalThis.document = savedDocument;
  }
});
