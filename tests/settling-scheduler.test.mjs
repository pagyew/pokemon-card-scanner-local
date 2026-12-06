import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { createScanSession } from "../components/scanner/scan-session.mjs";

async function until(predicate) {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail("Scanner did not reach expected state");
}

function setup(t, { frameCallback = true, state = () => "settling" } = {}) {
  const matchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false });
  const samples = [];
  const scans = [];
  const callbacks = new Map();
  let callbackId = 0;
  let generation = 0;
  let phase = "idle";
  let view;
  const video = {
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 2,
    currentTime: 0,
  };
  if (frameCallback) {
    video.requestVideoFrameCallback = (callback) => {
      callbacks.set(++callbackId, callback);
      return callbackId;
    };
    video.cancelVideoFrameCallback = (id) => callbacks.delete(id);
  }
  const session = createScanSession(
    video,
    (value) => {
      view = value;
    },
    {
      api: async (path) => {
        if (path === "/api/status") return { duplicate_policy: "all" };
        if (path === "/api/copies") return [];
        if (path === "/api/scanner-history") return { session: null };
        scans.push(path);
        return { status: "unknown", candidates: [], reason: "no_card" };
      },
      journalFactory: () => null,
      presenceFactory: () => ({
        sample(_video, _rect, frame) {
          samples.push(frame);
          const sight = state(samples.length);
          return {
            epoch: sight === "present" ? 1 : 0,
            state: sight,
            card: sight === "empty" ? null : {},
          };
        },
      }),
      frameSampler: () => async () => ({ blob: new Blob([]) }),
      cameraFactory(_video, patch, hooks) {
        return {
          get phase() {
            return phase;
          },
          current: (current) => current === generation && phase === "live",
          open() {
            phase = "live";
            patch({ phase });
            hooks.onOpen(++generation, { switching: false });
          },
          stop() {
            phase = "idle";
            patch({ phase });
            hooks.onStop();
          },
          dispose() {},
        };
      },
    },
  );
  t.after(() => {
    session.dispose();
    if (matchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = matchMedia;
  });
  return {
    session,
    samples,
    scans,
    callbacks,
    get view() {
      return view;
    },
    step(frame, now) {
      video.currentTime = frame;
      const ready = [...callbacks];
      callbacks.clear();
      for (const [, callback] of ready) callback(now);
    },
  };
}

test("settling follows fresh video frames at a bounded cadence and clears callbacks on stop", async (t) => {
  const h = setup(t);
  await until(() => h.view?.status);
  h.session.toggleCamera();
  await until(() => h.callbacks.size === 1);
  assert.deepEqual(h.samples, [0]);
  h.step(0, 100);
  assert.deepEqual(h.samples, [0]);
  h.step(1, 120);
  h.step(2, 153);
  h.step(3, 186);
  h.step(4, 219);
  h.step(5, 253);
  assert.deepEqual(h.samples, [0, 1, 3, 5]);
  assert.equal(h.scans.length, 0);
  h.session.toggleCamera();
  assert.equal(h.callbacks.size, 0);
});

test("empty preview stays on the slow timer and review stops observations", async (t) => {
  const h = setup(t, {
    state: (n) => (n === 1 ? "empty" : n === 2 ? "settling" : "present"),
  });
  await until(() => h.view?.status);
  h.session.toggleCamera();
  await until(() => h.samples.length === 1);
  assert.equal(h.callbacks.size, 0);
  await until(() => h.callbacks.size === 1);
  h.step(1, 100);
  await until(() => h.view.candidates);
  assert.equal(h.callbacks.size, 0);
  assert.equal(h.scans.length, 1);
  assert.equal(h.samples.length, 3);
});

test("settling without browser video callbacks retains the timer fallback", async (t) => {
  const h = setup(t, { frameCallback: false });
  await until(() => h.view?.status);
  h.session.toggleCamera();
  await until(() => h.samples.length === 1);
  h.step(1, 100);
  await until(() => h.samples.length > 1);
  assert.deepEqual(h.samples.slice(0, 2), [0, 1]);
  assert.equal(h.scans.length, 0);
});

test("the manual shutter keeps its timer even when a settling video frame is pending", async (t) => {
  const h = setup(t);
  await until(() => h.view?.status);
  h.session.toggleCamera();
  await until(() => h.callbacks.size === 1);
  h.session.captureFrame();
  assert.equal(h.callbacks.size, 0);
  await until(() => h.view.candidates);
  assert.equal(h.scans.length, 1);
  assert.match(h.scans[0], /entry=manual/);
});
