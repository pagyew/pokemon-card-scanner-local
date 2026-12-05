import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Catalog } from "../lib/server/catalog.mjs";

const printing = (language, number, key, painting_id = "shared", variants = []) => ({
  printing_id: `${language}/example/${number}`,
  name: "Sample",
  set_id: `${language}/example`,
  language,
  number,
  painting_id,
  image_id: key.repeat(32),
  variants,
});

const english = printing("en", "001", "a", "shared", [{ id: "reverse", image_id: "c".repeat(32) }]);
const japanese = printing("ja", "002", "b");
const chinese = printing("zh-Hans", "003", "d", "different");

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "kartoteka-catalog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sqlite = new DatabaseSync(join(dir, "catalog.sqlite3"));
  sqlite.exec(`CREATE TABLE cards (printing_id TEXT PRIMARY KEY, language TEXT, painting_id TEXT,
    set_id TEXT, number TEXT, number_short TEXT, search_text TEXT, record TEXT)`);
  const insert = sqlite.prepare("INSERT INTO cards VALUES (?,?,?,?,?,?,?,?)");
  for (const card of [english, japanese, chinese])
    insert.run(
      card.printing_id,
      card.language,
      card.painting_id,
      card.set_id,
      card.number,
      String(Number(card.number)),
      `sample ${card.number}`,
      JSON.stringify(card),
    );
  sqlite.close();
  const catalog = new Catalog(dir);
  t.after(() => catalog.db.close());
  await mkdir(catalog.images);
  const cache = (key) =>
    writeFile(join(catalog.images, `s1_480_${key.repeat(32)}.avif`), `reference ${key}`);
  await cache("b");
  await cache("c");
  return { catalog, cache };
}

const matches = (rows) => rows.map(({ printing_id, image_status }) => [printing_id, image_status]);

test("catalog browse prefers cached exact printings but text search still includes every language", async (t) => {
  const { catalog, cache } = await fixture(t);
  assert.deepEqual(
    matches(catalog.search("", { preferCached: true, offline: true }, [english.printing_id])),
    [
      [japanese.printing_id, "local"],
      [english.printing_id, "unavailable"],
      [chinese.printing_id, "unavailable"],
    ],
  );
  assert.deepEqual(matches(catalog.search("001", { offline: true })), [
    [english.printing_id, "unavailable"],
  ]);
  assert.deepEqual(matches(catalog.search("001")), [[english.printing_id, "remote"]]);
  assert.deepEqual(matches(catalog.search("sample", { images: "local" })), [
    [japanese.printing_id, "local"],
  ]);
  assert.deepEqual(catalog.search("", { images: "local", language: "en" }), []);
  assert.deepEqual(catalog.search("", { images: "local", painting_id: "different" }), []);
  assert.deepEqual(
    catalog.search("", { images: "local", printing_ids: [english.printing_id] }),
    [],
  );
  await cache("d");
  assert.deepEqual(matches(catalog.search("", { images: "local", limit: 1, offset: 1 })), [
    [chinese.printing_id, "local"],
  ]);
});

test("an exact image request never borrows another printing's cache or a default for a finish", async (t) => {
  const { catalog } = await fixture(t);
  assert.equal(await catalog.image(english.printing_id, null, true), null);
  assert.equal(
    (await catalog.image(english.printing_id, "reverse", true)).toString(),
    "reference c",
  );
  assert.equal((await catalog.image(japanese.printing_id, null, true)).toString(), "reference b");
  assert.equal(await catalog.image(japanese.printing_id, "reverse", true), null);
  assert.equal(await catalog.image(chinese.printing_id, null, true), null);
});

test("an art reference can reuse a cached printing of the same art, while the requested finish stays exact", async (t) => {
  const { catalog, cache } = await fixture(t);
  catalog.download = () => assert.fail("offline and cached art must not invoke the CDN");
  assert.equal(
    (await catalog.artReference(english.printing_id, null, null, true)).toString(),
    "reference b",
  );
  assert.equal((await catalog.artReference(null, null, "shared", false)).toString(), "reference b");
  assert.equal(await catalog.artReference(chinese.printing_id, null, "shared", true), null);
  assert.equal(await catalog.artReference("unrecognized", null, "shared", true), null);
  assert.equal(await catalog.artReference(english.printing_id, "unknown-finish", null, true), null);
  assert.equal(
    (await catalog.artReference(english.printing_id, "reverse", null, true)).toString(),
    "reference c",
  );
  await cache("a");
  assert.equal(
    (await catalog.artReference(english.printing_id, null, null, true)).toString(),
    "reference a",
  );
});
