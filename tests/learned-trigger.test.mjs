import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createScanSession } from "../components/scanner/scan-session.mjs";

const card = {
  quad: [
    [0.3, 0.2],
    [0.7, 0.2],
    [0.7, 0.8],
    [0.3, 0.8],
  ],
  score: 0.9,
};

async function until(get, name) {
  for (let i = 0; i < 120; i++) {
    const value = get();
    if (value) return value;
    await sleep(20);
  }
  assert.fail(`Timed out: ${name}`);
}

function fixture(t) {
  const calls = [];
  const scans = [];
  let burst = 0;
  let blank = false;
  let native = false;
  let blankFrames = 0;
  let disposed = 0;
  let view;
  const start = performance.now();
  const video = {
    videoWidth: 1280,
    videoHeight: 720,
    clientWidth: 390,
    clientHeight: 844,
    style: { objectFit: "contain" },
    readyState: 2,
    get currentTime() {
      return Math.floor((performance.now() - start) / 20) / 50;
    },
  };
  const globals = { document: globalThis.document, matchMedia: globalThis.matchMedia };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.document = {
    createElement() {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage() {},
          getImageData() {
            if (blank) blankFrames++;
            const data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
            for (let pixel = 0; pixel < data.length / 4; pixel++) {
              const x = pixel % canvas.width;
              const y = Math.floor(pixel / canvas.width);
              let value = blank || x < canvas.width / 2 ? 80 : 135;
              if (native) {
                value = 42;
                const u = Math.abs(x - canvas.width / 2);
                const v = Math.abs(y - canvas.height / 2);
                if (u < 23 && v < 32)
                  value = u < 19 && v < 28 ? 50 + 34 * ((x + Math.floor(y / 6)) % 5) : 211;
              }
              data.fill(value, pixel * 4, pixel * 4 + 3);
            }
            return { data };
          },
        }),
      };
      return canvas;
    },
  };
  const session = createScanSession(video, (value) => (view = value), {
    api: async (path) => {
      if (path.startsWith("/api/scan?")) {
        scans.push(new URLSearchParams(path.split("?")[1]).get("entry"));
        return { status: "unknown", candidates: [] };
      }
      if (path === "/api/copies") return [];
      return {};
    },
    journalFactory: () => ({
      path: async (path) => path,
      event: async () => {},
      end: async () => {},
    }),
    learnedFactory: () => ({
      sample(source, rect, { signal }) {
        assert.equal(source, video);
        assert.deepEqual(rect, [0, 0, 1280, 720]);
        return new Promise((resolve, reject) => {
          calls.push({ resolve, reject, signal });
        });
      },
      dispose() {
        disposed++;
      },
    }),
    frameSampler:
      () =>
      async (_video, _source, current, { aim, observe }) => {
        assert.ok(current());
        if (native) assert.equal(aim?.length, 4);
        else assert.deepEqual(aim, card.quad);
        assert.equal(observe().state, "present");
        burst++;
        return { blob: new Blob() };
      },
    cameraFactory: (_video, render, { onOpen, onStop }) => {
      let phase = "idle";
      let generation = 0;
      return {
        get phase() {
          return phase;
        },
        current: (epoch) => phase === "live" && generation === epoch,
        open() {
          phase = "live";
          generation++;
          render({ phase });
          onOpen(generation, {});
        },
        stop() {
          phase = "idle";
          generation++;
          render({ phase });
          onStop();
        },
        dispose() {},
      };
    },
  });
  t.after(() => {
    session.dispose();
    for (const [key, value] of Object.entries(globals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return {
    session,
    calls,
    scans,
    blank(value) {
      blank = value;
    },
    native() {
      native = true;
    },
    get blankFrames() {
      return blankFrames;
    },
    get burst() {
      return burst;
    },
    get disposed() {
      return disposed;
    },
    get view() {
      return view;
    },
  };
}

test("serial learned samples across native misses release one burst and await a visible gap", async (t) => {
  const h = fixture(t);
  h.session.toggleCamera();
  const first = await until(() => h.calls[0], "first sample");
  await sleep(450);
  assert.equal(h.calls.length, 1, "an outstanding request prevents parallel inference");
  assert.equal(h.burst, 0);

  first.resolve(card);
  const second = await until(() => h.calls[1], "second sample");
  assert.equal(h.burst, 0, "one learned result cannot trigger a capture");
  second.resolve(card);
  await until(() => h.view.candidates, "first review");
  assert.deepEqual(h.scans, ["first"]);
  await sleep(500);
  assert.equal(h.calls.length, 2, "the model is paused during review");

  h.session.skipResult();
  const held = await until(() => h.calls[2], "held card observation");
  held.resolve(card);
  await sleep(600);
  assert.equal(h.calls.length, 3, "a still view uses at most three completed observations");
  assert.equal(h.burst, 1, "a held card cannot trigger a second burst");
  h.blank(true);
  await until(() => h.blankFrames >= 2, "visible gap");
  h.blank(false);

  const next = await until(() => h.calls[3], "first sample after the gap");
  next.resolve(card);
  const stable = await until(() => h.calls[4], "second sample after the gap");
  stable.resolve(card);
  await until(() => h.view.candidates, "second review");
  assert.deepEqual(h.scans, ["first", "visible_gap"]);
});

test("a skipped initialization keeps the probe available and stop drops a late result", async (t) => {
  const h = fixture(t);
  h.session.toggleCamera();
  const loading = await until(() => h.calls[0], "waiting for initialization");
  loading.reject(new DOMException("Warming up", "AbortError"));
  const active = await until(() => h.calls[1], "retry after initialization");
  assert.equal(h.disposed, 0);
  h.session.toggleCamera();
  assert.equal(active.signal.aborted, true);
  assert.equal(h.disposed, 1);
  active.resolve(card);
  await sleep(150);
  assert.equal(h.burst, 0);
  assert.deepEqual(h.scans, []);
  assert.equal(h.view.phase, "idle");
});

test("native geometry starts the existing burst while learned initialization is outstanding", async (t) => {
  const h = fixture(t);
  h.session.toggleCamera();
  const loading = await until(() => h.calls[0], "waiting for initialization");
  h.native();
  await until(() => h.view.candidates, "native review before the model settles");
  assert.equal(loading.signal.aborted, true);
  assert.deepEqual(h.scans, ["first"]);
  loading.resolve(card);
  await sleep(150);
  assert.equal(h.burst, 1);
  assert.equal(h.calls.length, 1);
});

test("a stationary textured background exhausts its local observation budget without a scan", async (t) => {
  const h = fixture(t);
  h.session.toggleCamera();
  for (let i = 0; i < 3; i++) {
    const sample = await until(() => h.calls[i], "background check");
    sample.resolve(null);
  }
  await sleep(850);
  assert.equal(h.calls.length, 3);
  assert.equal(h.burst, 0);
  assert.deepEqual(h.scans, []);
});
