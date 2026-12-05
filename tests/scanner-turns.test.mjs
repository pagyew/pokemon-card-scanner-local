import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Scanner } from "../lib/server/scanner.mjs";

function controlledScanner() {
  const submitted = [];
  class Controlled extends Scanner {
    get installed() {
      return true;
    }
    warm() {}
    stopWorker() {
      this.pending?.reject(Object.assign(Error("Остановка"), { status: 503 }));
    }
  }
  const scanner = new Controlled();
  scanner.worker = { postMessage: ({ frame }) => submitted.push(frame) };
  return {
    scanner,
    submitted,
    submit: (frame, device, signal) => scanner.run(frame, null, { device, signal }),
    respond: () => scanner.pending.resolve({ status: "art" }),
  };
}

test("each camera gets its waiting turn before the first can submit another frame", async () => {
  const { scanner, submit, respond, submitted } = controlledScanner();
  const first = submit("desktop 1", "desktop");
  const second = submit("phone 1", "phone");
  await assert.rejects(submit("desktop repeat", "desktop"), { status: 429 });
  await assert.rejects(submit("phone repeat", "phone"), { status: 429 });
  assert.deepEqual(submitted, ["desktop 1"]);
  respond();
  await first;
  const third = submit("desktop 2", "desktop");
  await setImmediate();
  assert.deepEqual(submitted, ["desktop 1", "phone 1"]);
  respond();
  await second;
  await setImmediate();
  assert.deepEqual(submitted, ["desktop 1", "phone 1", "desktop 2"]);
  respond();
  await third;
  assert.equal(scanner.activeDevice, null);
});

test("cancelled waiting frame releases its slot without entering the model", async () => {
  const { submit, respond, submitted } = controlledScanner();
  const first = submit("phone", "phone");
  const controller = new AbortController();
  const queued = submit("discard", "desktop", controller.signal);
  controller.abort();
  await assert.rejects(queued, { status: 499 });
  const next = submit("fresh", "desktop");
  respond();
  await first;
  await setImmediate();
  assert.deepEqual(submitted, ["phone", "fresh"]);
  respond();
  await next;
});

test("aborting an active frame cannot release the model until it really finishes", async () => {
  const { submit, respond, submitted } = controlledScanner();
  const controller = new AbortController();
  const active = submit("active", "desktop", controller.signal);
  await setImmediate();
  controller.abort();
  const phone = submit("phone", "phone");
  await setImmediate();
  assert.deepEqual(submitted, ["active"]);
  respond();
  await assert.rejects(active, { status: 499 });
  await setImmediate();
  assert.deepEqual(submitted, ["active", "phone"]);
  respond();
  await phone;
});

test("shutdown rejects the waiting request even while the worker is warming", async () => {
  const { scanner, submit, submitted } = controlledScanner();
  let ready;
  scanner.ready = new Promise((resolve) => (ready = resolve));
  const first = submit("cold", "phone");
  const waiting = submit("desktop", "desktop");
  await setImmediate();
  scanner.stopWorker = () => Promise.resolve(ready());
  const closed = scanner.close();
  await Promise.all([
    assert.rejects(waiting, { status: 503 }),
    assert.rejects(first, { status: 503 }),
    closed,
  ]);
  assert.deepEqual(submitted, []);
  await assert.rejects(submit("late", "phone"), { status: 503 });
});
