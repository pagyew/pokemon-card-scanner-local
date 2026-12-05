import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../lib/server/store.mjs";
const card = {
  printing_id: "en/sample/1",
  language: "en",
  painting_id: "sample:painting",
  name: "Sample",
};
function open(t) {
  const dir = mkdtempSync(join(tmpdir(), "kartoteka-test-"));
  const store = new Store(dir);
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}
test("three physical copies share one painting across two languages", (t) => {
  const store = open(t),
    japanese = { ...card, printing_id: "ja/sample/1", language: "ja" };
  for (const c of [card, card, japanese]) store.add(c, { request_id: randomUUID() });
  assert.equal(store.all().length, 3);
  assert.equal(new Set(store.all().map((row) => row.painting_id)).size, 1);
});
test("a retried request after undo cannot recreate the physical copy", (t) => {
  const store = open(t),
    request = { request_id: randomUUID() };
  const copy = store.add(card, request);
  assert.equal(store.add(card, request).id, copy.id);
  store.remove(copy.id);
  assert.equal(store.add(card, request), null);
  assert.equal(store.all().length, 0);
});
test("manual corrections survive recognition retries and backup restore", (t) => {
  const store = open(t),
    row = store.add(card, { request_id: randomUUID(), art_only: true });
  store.edit(row.id, null, "personal:group");
  store.resolve(row.id, card);
  assert.equal(store.get(row.id).painting_id, "personal:group");
  store.put("binder", { albums: [{ name: "Первый" }] });
  store.preferences({ duplicate_policy: "ask" });
  const backup = store.backup();
  const other = open(t);
  other.restore(backup);
  assert.deepEqual(other.backup(), backup);
  const bad = structuredClone(backup);
  bad.copies.push({ ...bad.copies[0], id: "bad" });
  assert.throws(() => other.restore(bad));
  assert.deepEqual(other.backup(), backup);
});
test("a contradictory printing at the end of a backup leaves the destination and request history intact", (t) => {
  const store = open(t);
  const originalRequest = { request_id: randomUUID() };
  const original = store.add(card, originalRequest);
  store.preferences({ split_languages: true, duplicate_policy: "ask" });
  const before = store.backup();
  const artOnly = { ...before.copies[0], id: randomUUID(), printing_id: null, language: null };
  const invalid = { ...before.copies[0], printing_id: "en/sample/2", id: randomUUID() };
  const backup = { ...before, copies: [artOnly, invalid], settings: {} };
  assert.throws(() => store.restore(backup), /Повреждена запись карты/);
  assert.deepEqual(store.backup(), before);
  assert.equal(store.add(card, originalRequest).id, original.id);
  assert.deepEqual(store.restore({ ...backup, copies: [artOnly] }), { restored: true });
  assert.deepEqual(store.all(), [artOnly]);
});
test("ask and skip handle retried decisions without double counting", (t) => {
  const store = open(t);
  store.add(card, { request_id: randomUUID() });
  for (const policy of ["ask", "skip"]) {
    store.preferences({ duplicate_policy: policy });
    const input = { request_id: randomUUID(), check_duplicates: true };
    const first = store.add(card, input);
    assert.equal(first.disposition, policy === "ask" ? "confirm_duplicate" : "skipped");
    assert.deepEqual(store.add(card, input), first);
    const confirmed = { ...input, allow_duplicate: true };
    const r = store.add(card, confirmed);
    assert.equal(store.add(card, confirmed).id, r.id);
  }
  assert.equal(store.all().length, 3);
});
