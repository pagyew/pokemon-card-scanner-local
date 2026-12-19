import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { Store } from "../lib/server/store.mjs";
import { createCopyWriter } from "../components/scanner/copy-write.mjs";

import { createScanSession } from "../components/scanner/scan-session.mjs";
const fit = (printing_id, painting_id) => ({
  printing_id,
  painting_id,
  language: "en",
  name: printing_id,
  number: "001",
});
const first = fit("english/sets/001", "art-1"),
  next = fit("english/sets/002", "art-2"),
  reprint = fit("english/sets/003", first.painting_id);
const catalog = new Map([first, next, reprint].map((record) => [record.printing_id, record]));
const scan = (card, status = "exact") => ({ status, candidates: [card] });
const blank = { status: "unknown", reason: "no_card", candidates: [] };
const occluded = { ...blank };

async function until(test, why) {
  for (let tick = 0; tick < 100; tick++) {
    const value = test();
    if (value) return value;
    await sleep(20);
  }
  assert.fail(`Timed out: ${why}`);
}

async function harness(t, { policy = "all", seed = [], observeSample, journal = null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pokelocal-idempotence-"));
  const store = new Store(dir);
  store.put("duplicate_policy", policy);
  for (const c of seed) store.add(c, { request_id: randomUUID() });
  const frames = [],
    writes = [];
  let lost = 0,
    dropWhen = () => true,
    gate,
    view;
  const api = async (path, body) => {
    if (path === "/api/status") return { duplicate_policy: policy };
    if (path === "/api/scan?language=") return body;
    if (path === "/api/copies" && !body) return store.all();
    if (path === "/api/copies" || path === "/api/copies/resolve-scan") {
      const card = catalog.get(body.printing_id);
      const result = path.endsWith("resolve-scan")
        ? store.resolve(body.id, card)
        : store.add(card, body);
      writes.push({ path, body, result });
      if (gate?.when(path, body)) {
        const active = gate;
        gate = null;
        await active.wait;
      }
      if (dropWhen(path, body) && lost > 0) {
        lost--;
        throw new TypeError("Connection dropped after commit");
      }
      return result;
    }
    if (path === "/api/copies/edit") return store.edit(body.id, catalog.get(body.printing_id));
    if (path === "/api/copies/remove") return { removed: store.remove(body.id) };
    throw Error(`Unexpected ${path}`);
  };
  let probes = 0;
  let savedPresence;
  const presenceFactory = () => {
    let epoch = 0,
      key = null,
      clearSamples = 0,
      clearFrame = null;
    const state = () => ({ state: key ? "present" : "empty", epoch, card: key, clearFrame });
    return {
      sample() {
        probes++;
        if (savedPresence) {
          const sample = savedPresence;
          savedPresence = null;
          return sample;
        }
        const next = frames[0];
        if (next === blank || next === occluded) {
          frames.shift();
          key = null;
          clearSamples = next === blank ? clearSamples + 1 : 0;
          if (clearSamples === 2) clearFrame = probes;
        } else if (next) {
          clearSamples = 0;
          const identity = next.candidates?.[0]?.printing_id || "unknown";
          if (key !== identity) {
            key = identity;
            epoch++;
          }
        }
        return state();
      },
      snapshot: state,
    };
  };
  let localProbe;
  const createFrameSampler = () => {
    const sample = async (_video, _source, _current, stableView) => {
      if (!frames.length) return null;
      const frame = frames.shift();
      savedPresence = localProbe.snapshot();
      observeSample?.(stableView);
      return { blob: frame, pixels: {} };
    };
    sample.prefetch = () => ({ stop() {}, finish() {} });
    return sample;
  };
  const createCamera = (video, patch, hooks) => {
    let phase = "idle",
      generation = 0;
    return {
      get phase() {
        return phase;
      },
      current: (g) => g === generation && phase === "live",
      open() {
        phase = "live";
        generation++;
        patch({ phase });
        hooks.onOpen(generation, { switching: false });
      },
      stop(message) {
        phase = "idle";
        generation++;
        patch({ phase });
        hooks.onStop(message);
      },
      dispose() {
        phase = "idle";
        generation++;
      },
    };
  };
  const previous = { matchMedia: globalThis.matchMedia, document: globalThis.document };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = { activeElement: null };
  const session = createScanSession(
    { readyState: 2 },
    (state) => {
      view = state;
    },
    {
      api,
      cameraFactory: createCamera,
      frameSampler: createFrameSampler,
      presenceFactory: () => (localProbe = presenceFactory()),
      journalFactory: () => journal,
      retryWait: async () => {},
    },
  );
  t.after(async () => {
    session.dispose();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await until(() => view?.status, "start fixture");
  return {
    session,
    get probes() {
      return probes;
    },
    store,
    frames,
    writes,
    get view() {
      return view;
    },
    drop(attempts, when = () => true) {
      lost = attempts;
      dropWhen = when;
    },
    pauseResponse(when) {
      let release;
      const wait = new Promise((resolve) => {
        release = resolve;
      });
      gate = { when, wait };
      return release;
    },
  };
}

async function acceptFirst(h) {
  await until(() => h.view.receiptOpen, "receipt waiting for review");
  h.session.confirm(h.view.lastCopy);
}

test("automatic retry replays exactly the committed scan even as the next card is presented", async (t) => {
  const h = await harness(t);
  h.drop(1);
  h.frames.push(scan(first), scan(next));
  h.session.toggleCamera();
  await acceptFirst(h);
  await until(() => h.view.owned.length === 2, "both physical cards recorded");
  assert.deepEqual(h.writes[0].body, h.writes[1].body);
  assert.notEqual(h.writes[1].body.request_id, h.writes[2].body.request_id);
  assert.equal(h.store.all().length, 2);
});

test("a prolonged loss holds the original payload for explicit retry after a camera restart", async (t) => {
  const h = await harness(t);
  h.drop(2);
  h.frames.push(scan(first));
  h.session.toggleCamera();
  await until(() => h.view.retryCount === 1, "retry available");
  assert.equal(h.store.all().length, 1);
  assert.equal(h.view.owned.length, 0);
  h.session.toggleCamera();
  h.frames.push(scan(first), scan(next));
  h.session.toggleCamera();
  await h.session.retryCopy();
  await acceptFirst(h);
  await until(() => h.view.owned.length === 2, "both physical cards and no duplicate");
  assert.equal(h.writes.length, 4);
  assert.deepEqual(h.writes[0].body, h.writes[1].body);
  assert.deepEqual(h.writes[1].body, h.writes[2].body);
  assert.equal(h.store.all().length, 2);
});

test("each explicit +1 keeps its own UUID even after a lost response and then undo", async (t) => {
  const h = await harness(t, { seed: [first] });
  const seed = h.view.owned[0];
  h.drop(2);
  await h.session.addOne(seed);
  assert.equal(h.view.retryCount, 1);
  await h.session.retryCopy();
  assert.equal(h.store.all().length, 2);
  await h.session.addOne(seed);
  assert.equal(h.store.all().length, 3);
  assert.notEqual(h.writes[2].body.request_id, h.writes[3].body.request_id);
  const removed = h.writes[3].result;
  await h.session.undo(removed);
  assert.equal(h.store.add(first, h.writes[3].body), null);
  assert.equal(h.store.all().length, 2);
});

test("manual duplicate confirmation stays in the catalog and reuses the same operation ID", async (t) => {
  const ask = await harness(t, { policy: "ask", seed: [first] });
  ask.drop(1);
  ask.session.openManual(true);
  await ask.session.manualPick(first);
  assert.ok(ask.view.manualDuplicate);
  assert.equal(ask.view.manualNotice, null);
  assert.equal(ask.view.manual, true);
  assert.equal(ask.store.all().length, 1);
  assert.deepEqual(ask.writes[0].body, ask.writes[1].body);
  ask.drop(1);
  await ask.session.resolveManualDuplicate(true);
  assert.equal(ask.view.manualDuplicate, null);
  assert.equal(ask.view.manualNotice.kind, "added");
  assert.equal(ask.view.manual, true);
  assert.equal(ask.store.all().length, 2);
  assert.equal(ask.writes[2].body.request_id, ask.writes[0].body.request_id);
  assert.deepEqual(ask.writes[2].body, ask.writes[3].body);
});

test("skip disposition remains stable across a lost response", async (t) => {
  const h = await harness(t, { policy: "skip", seed: [first] });
  h.drop(1);
  h.session.openManual(true);
  await h.session.manualPick(first);
  assert.equal(h.store.all().length, 1);
  assert.equal(h.view.manualDuplicate, null);
  assert.equal(h.view.manualNotice.kind, "skipped");
  assert.equal(h.view.manual, true);
  assert.equal(h.view.prompt, "Повтор пропущен");
  assert.deepEqual(h.writes[0].body, h.writes[1].body);
  assert.equal(h.writes[1].result.disposition, "skipped");
});

test("the open catalog pauses the camera and reports a manual write only after its reply", async (t) => {
  const h = await harness(t, { seed: [first, reprint] });
  h.session.toggleCamera();
  await until(() => h.probes > 0, "live samples");
  h.session.openManual(true);
  h.frames.push(scan(next));
  const probes = h.probes;
  assert.equal(h.store.printingCount(first.printing_id), 1);
  const release = h.pauseResponse((path) => path === "/api/copies");
  const add = h.session.manualPick(first);
  await until(() => h.writes.length === 1, "manual write awaiting response");
  await h.session.manualPick(first);
  h.session.openManual(false);
  assert.equal(h.view.manual, true);
  assert.equal(h.view.manualNotice, null);
  assert.equal(h.writes.length, 1);
  release();
  await add;
  assert.equal(h.view.manualNotice.kind, "added");
  assert.equal(h.view.manual, true);
  assert.equal(h.store.printingCount(first.printing_id), 2);
  await h.session.undoManual();
  assert.equal(h.view.manualNotice.kind, "undone");
  assert.equal(h.store.printingCount(first.printing_id), 1);
  assert.equal(h.store.printingCount(reprint.printing_id), 1);
  await sleep(180);
  assert.equal(h.probes, probes);
  h.session.openManual(false);
  await until(() => h.view.lastCopy?.printing_id === next.printing_id, "camera resumed");
});

test("closing the catalog after an unknown response leaves the original operation recoverable", async (t) => {
  const h = await harness(t, { policy: "ask", seed: [first] });
  h.session.openManual(true);
  h.drop(2);
  await h.session.manualPick(first);
  assert.equal(h.view.manual, true);
  assert.equal(h.view.retryCount, 1);
  h.session.openManual(false);
  await h.session.retryCopy();
  assert.equal(h.view.duplicate.id, h.writes[0].body.request_id);
  await h.session.resolveDuplicate(true);
  assert.equal(h.store.printingCount(first.printing_id), 2);
});

test("receipt with a single printed hint stays artwork until an explicit choice", async (t) => {
  const h = await harness(t);
  const observed = { ...scan(first, "art"), print_evidence: first.printing_id };
  h.frames.push(observed);
  h.session.toggleCamera();
  await until(() => h.view.receiptOpen, "artwork awaiting choice");
  const count = h.probes;
  h.frames.push(scan(next));
  h.session.captureFrame();
  await sleep(350);
  assert.equal(h.probes, count);
  assert.equal(h.view.lastCopy.printing_id, null);
  assert.equal(h.writes.length, 1);
  await acceptFirst(h);
  await until(
    () => h.view.lastCopy.printing_id === next.printing_id,
    "next print after confirmation",
  );
});

test("ambiguous candidates stay frozen across an empty scene, a replacement and catalogue dismissal", async (t) => {
  const h = await harness(t);
  h.frames.push({ ...scan(first), status: "ambiguous", candidates: [first, next] });
  h.session.toggleCamera();
  const proposal = await until(() => h.view.candidates, "first candidates");
  const count = h.probes;
  h.frames.push(blank, scan(next));
  h.session.captureFrame();
  h.session.openManual(true);
  h.session.openManual(false);
  await sleep(350);
  assert.equal(h.probes, count);
  assert.equal(h.view.candidates, proposal);
  assert.equal(h.store.all().length, 0);
  await h.session.chooseCandidate(proposal, first, false);
  assert.equal(h.view.receiptOpen, false);
  await until(() => h.view.lastCopy.printing_id === next.printing_id, "next physical card");
  assert.equal(h.store.all().length, 2);
});

test("multiple visible cards require a decision and the selected picture never claims an edition", async (t) => {
  const events = [];
  const journal = {
    path: async (url) => url,
    event: (...args) => events.push(args),
    end: async () => ({ session: null }),
  };
  const h = await harness(t, { journal });
  h.frames.push({
    status: "ambiguous",
    reason: "multiple_cards",
    candidates: [first, next],
    scan_event_id: 8,
  });
  h.session.toggleCamera();
  const proposal = await until(() => h.view.candidates, "multiple pictures");
  const probes = h.probes;
  await sleep(250);
  assert.equal(h.probes, probes);
  assert.equal(h.store.all().length, 0);
  await h.session.chooseCandidate(proposal, next, false);
  const [copy] = h.store.all();
  assert.equal(copy.painting_id, next.painting_id);
  assert.equal(copy.printing_id, null);
  assert.equal(copy.language, null);
  assert.equal(h.view.receiptOpen, false);
  assert.deepEqual(events, [
    ["choose_art", 8, { printing_id: undefined, painting_id: next.painting_id }],
  ]);
});

test("after a real blank, another physically identical card is not collapsed with a completed operation", async (t) => {
  const h = await harness(t);
  h.frames.push(scan(first), blank, blank, scan(first));
  h.session.toggleCamera();
  await acceptFirst(h);
  await until(() => h.view.owned.length === 2, "different copies with identical printing");
  assert.equal(h.store.all().length, 2);
  assert.notEqual(h.writes[0].body.request_id, h.writes[1].body.request_id);
});

test("an uncertain return cannot auto-add a picture of the printing just recorded", async (t) => {
  const h = await harness(t);
  h.frames.push(
    scan(first),
    occluded,
    occluded,
    scan(first, "art"),
    occluded,
    scan(first),
    scan(next),
  );
  h.session.toggleCamera();
  await acceptFirst(h);
  const choice = await until(() => h.view.duplicate, "uncertain repeat needs a decision");
  assert.equal(choice.duplicateOf, h.view.lastCopy.id);
  assert.equal(choice.card.printing_id, first.printing_id);
  assert.equal(h.writes.length, 1);
  await h.session.resolveDuplicate(false);
  await until(
    () => h.view.lastCopy.printing_id === next.printing_id,
    "a different picture records normally",
  );
  assert.equal(h.writes.length, 2);
});

test("the repeat choice preserves the confirmed printing only after an explicit add", async (t) => {
  const h = await harness(t);
  h.frames.push(scan(first), occluded, scan(first, "art"));
  h.session.toggleCamera();
  await acceptFirst(h);
  const choice = await until(() => h.view.duplicate, "uncertain repeat choice");
  await h.session.resolveDuplicate(true);
  assert.equal(h.writes.length, 2);
  assert.equal(h.writes[1].body.duplicate_of, choice.duplicateOf);
  assert.equal(h.writes[1].body.allow_duplicate, true);
  assert.equal(h.writes[1].result.printing_id, first.printing_id);
});

test("same-art printings can follow one another after an uncertain transition", async (t) => {
  const h = await harness(t);
  h.frames.push(scan(first), occluded, scan(reprint));
  h.session.toggleCamera();
  await acceptFirst(h);
  await until(
    () => h.view.lastCopy.printing_id === reprint.printing_id,
    "new printing of the same art",
  );
  assert.equal(h.writes.length, 2);
  assert.equal(h.view.duplicate, null);
});

test("an overlapping automatic scan and an explicit +1 can preserve two identical physical copies", async (t) => {
  const h = await harness(t, { seed: [first] });
  const seed = h.view.owned[0];
  const release = h.pauseResponse((path, body) => path === "/api/copies" && !body.allow_duplicate);
  h.drop(1, (path, body) => path === "/api/copies" && !body.allow_duplicate);
  h.frames.push(scan(first));
  h.session.toggleCamera();
  await until(() => h.writes.length === 1, "automatic write committed but no reply");
  await h.session.addOne(seed);
  assert.equal(h.store.all().length, 3);
  release();
  await until(() => h.view.owned.length === 3, "automatic receipt recovered");
  assert.notEqual(h.writes[0].body.request_id, h.writes[1].body.request_id);
  assert.deepEqual(h.writes[0].body, h.writes[2].body);
  assert.equal(h.store.all().length, 3);
});

test("an already removed copy is neither replayed into the UI nor resurrected by explicit retry", async (t) => {
  const h = await harness(t);
  h.drop(2);
  h.session.openManual(true);
  await h.session.manualPick(first);
  assert.equal(h.view.retryCount, 1);
  assert.equal(h.view.manual, true);
  assert.equal(h.view.manualNotice, null);
  const id = h.store.all()[0].id;
  assert.equal(h.store.remove(id), true);
  await h.session.retryCopy();
  assert.equal(h.view.retryCount, 0);
  assert.equal(h.view.manualNotice.kind, "error");
  assert.equal(h.view.owned.length, 0);
  assert.equal(h.store.all().length, 0);
});

test("only ambiguous transport failures are retried; an explicit HTTP rejection is delivered immediately", async () => {
  const calls = [];
  const reject = Object.assign(new Error("Invalid card"), { status: 400 });
  const writer = createCopyWriter(
    async (path, body) => {
      calls.push([path, body]);
      throw reject;
    },
    () => assert.fail("there is no pending retry"),
    { wait: async () => {} },
  );
  await assert.rejects(
    writer.write("/api/copies", "1", { printing_id: "bad" }, () => assert.fail()),
    { status: 400 },
  );
  assert.equal(calls.length, 1);
  assert.equal(writer.waiting, false);
});

test("a request timeout keeps the original operation for safe retry", async () => {
  const calls = [];
  const pending = [];
  const received = [];
  const writer = createCopyWriter(
    async (path, body) => {
      calls.push({ path, body });
      if (calls.length < 3) throw new DOMException("Request timed out", "TimeoutError");
      return { id: "stored" };
    },
    (count) => pending.push(count),
    { wait: async () => {} },
  );
  const body = { request_id: "same-operation", printing_id: first.printing_id };
  await writer.write("/api/copies", body.request_id, body, (result) => received.push(result));
  assert.deepEqual(received, []);
  await writer.retry();
  assert.deepEqual(calls, Array(3).fill({ path: "/api/copies", body }));
  assert.deepEqual(pending, [1, 0]);
  assert.deepEqual(received, [{ id: "stored" }]);
});

test("restarting the camera while the committed response is pending cannot count the card twice", async (t) => {
  const h = await harness(t);
  const release = h.pauseResponse((path) => path === "/api/copies");
  h.frames.push(scan(first));
  h.session.toggleCamera();
  await until(() => h.writes.length === 1, "SQLite commit before HTTP response");
  h.session.toggleCamera();
  h.frames.push(scan(first), scan(next));
  h.session.toggleCamera();
  await sleep(145);
  assert.equal(h.frames.length, 2, "the reopened camera waits for the receipt");
  release();
  await acceptFirst(h);
  await until(() => h.view.owned.length === 2, "camera resumed after the receipt");
  assert.deepEqual(
    h.store
      .all()
      .map((row) => row.printing_id)
      .sort(),
    [first.printing_id, next.printing_id],
  );
  assert.equal(h.writes.length, 2);
  assert.deepEqual(
    h.view.batchCopies.map((c) => c.printing_id),
    [next.printing_id],
  );
});

test("unknown decision survives a camera switch or stop until skipped or retaken", async (t) => {
  const h = await harness(t);
  h.frames.push({ status: "unknown", reason: "no_confident_match", candidates: [] });
  h.session.toggleCamera();
  const result = await until(() => h.view.candidates, "unknown");
  h.session.toggleCamera();
  h.session.toggleCamera();
  h.frames.push(scan(next));
  await sleep(250);
  assert.equal(h.view.candidates, result);
  assert.equal(h.store.all().length, 0);
  h.session.skipResult();
  await until(() => h.view.receiptOpen, "next decision");
  assert.equal(h.store.all().length, 1);
});

test("unconfirmed artwork stays available without continually rereading the camera", async (t) => {
  const hints = [];
  const h = await harness(t, { observeSample: () => hints.push(1) });
  h.frames.push(scan(first, "art"));
  h.session.toggleCamera();
  await until(() => h.view.lastCopy, "artwork added");
  h.frames.push(scan(first));
  await sleep(350);
  assert.equal(hints.length, 1);
  assert.equal(h.view.lastCopy.printing_id, null);
  await h.session.confirm(h.view.lastCopy);
  assert.equal(h.view.receiptOpen, false);
  assert.equal(h.view.prompt, "Готов к следующей карте");
  await h.session.addOne(h.view.lastCopy);
  assert.equal(h.view.owned.length, 2);
  await h.session.subtract(h.view.lastCopy);
  assert.equal(h.view.owned.length, 1);
  assert.equal(h.view.lastCopy.painting_id, first.painting_id);
});

test("blank preview and a held card do not request the model; a hand-triggered retry still works", async (t) => {
  const calls = [];
  let captured;
  const journal = {
    path: (url) => url,
    event() {},
    end(preview) {
      captured = structuredClone(preview);
      return Promise.resolve({});
    },
  };
  const h = await harness(t, { observeSample: () => calls.push(1), journal });
  h.frames.push(blank, blank);
  h.session.toggleCamera();
  await sleep(330);
  assert.equal(calls.length, 0);
  h.frames.push(scan(first));
  await until(() => h.view.lastCopy, "card entered");
  h.frames.push(scan(first));
  await sleep(350);
  assert.equal(calls.length, 1);
  h.session.confirm(h.view.lastCopy);
  h.session.captureFrame();
  await until(() => calls.length === 2, "one explicit shutter");
  assert.equal(h.writes.length, 1);
  h.session.toggleCamera();
  assert.deepEqual(captured.capture, { attempts: 2, manual: 1, discarded: 0, submitted: 2 });
});

test("a camera batch follows saved IDs through edition changes, +1, undo and restart", async (t) => {
  const h = await harness(t, { seed: [first] });
  const unrelated = h.view.owned[0];
  h.session.openManual(true);
  await h.session.manualPick(next);
  h.session.openManual(false);
  assert.deepEqual(h.view.batchCopies, []);
  h.frames.push(scan(first, "art"));
  h.session.toggleCamera();
  await until(() => h.view.receiptOpen, "artwork added");
  const original = h.view.lastCopy;
  await h.session.editPrinting(original, reprint);
  const corrected = h.view.lastCopy;
  assert.equal(corrected.printing_id, reprint.printing_id);
  await h.session.addOne(corrected);
  const duplicate = h.view.lastCopy;
  assert.deepEqual(h.view.batchCopies, [corrected, duplicate]);
  await h.session.undo(duplicate);
  h.session.toggleCamera();
  assert.equal(h.view.batchOpen, true);
  assert.deepEqual(h.view.batchCopies, [corrected]);
  h.session.closeBatch();
  assert.equal(h.view.batchOpen, false);
  h.session.toggleCamera();
  assert.deepEqual(h.view.batchCopies, []);
  await h.session.addOne(unrelated);
  assert.deepEqual(h.view.batchCopies, [h.view.lastCopy]);
  assert.notEqual(h.view.lastCopy.id, unrelated.id);
});

test("stopping while an addition is pending retains the receipt before the batch", async (t) => {
  const h = await harness(t);
  const release = h.pauseResponse((path) => path === "/api/copies");
  h.frames.push(scan(first));
  h.session.toggleCamera();
  await until(() => h.writes.length === 1, "commit");
  h.session.toggleCamera();
  release();
  await until(() => h.view.receiptOpen, "receipt after stop");
  assert.equal(h.view.phase, "idle");
  h.session.confirm(h.view.lastCopy);
  assert.equal(h.view.batchOpen, true);
  assert.deepEqual(h.view.batchCopies, [h.view.lastCopy]);
});
