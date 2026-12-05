import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../lib/server/store.mjs";
import { cacheReferences } from "../lib/preparation/setup.mjs";

test("offline preparation includes a chosen printing from an album and deduplicates common images", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kartoteka-images-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir),
    catalog = new DatabaseSync(join(dir, "catalog.sqlite3"));
  catalog.exec("CREATE TABLE cards(printing_id TEXT PRIMARY KEY,language TEXT,record TEXT);");
  const add = catalog.prepare("INSERT INTO cards VALUES(?,?,?)");
  const cards = ["a", "b", "c"].map((id, i) => ({
    printing_id: "ja/test/" + id,
    language: "ja",
    painting_id: "p" + id,
    image_id: (i ? "b" : "a").repeat(32),
  }));
  for (const card of cards) add.run(card.printing_id, "ja", JSON.stringify(card));
  catalog.close();
  store.add(cards[0], { request_id: randomUUID() });
  store.put("binder", { dex: { preferred_prints: { "species:2": cards[1].printing_id } } });
  store.db.close();
  await mkdir(join(dir, "images"));
  for (const name of ["a", "b"])
    await writeFile(join(dir, "images", "s1_480_" + name.repeat(32) + ".avif"), "cached");
  assert.deepEqual(await cacheReferences(dir, { offline: true, cacheOwned: true }), {
    cached: 2,
    total: 2,
  });
  assert.deepEqual(await cacheReferences(dir, { offline: true, cacheLanguages: ["ja"] }), {
    cached: 2,
    total: 2,
  });
  assert.deepEqual(
    await cacheReferences(dir, { offline: true, cacheLanguages: ["ja"], cacheLimit: 1 }),
    { cached: 1, total: 1 },
  );
  await assert.rejects(() => cacheReferences(dir, { cacheLanguages: ["PT"] }));
});
