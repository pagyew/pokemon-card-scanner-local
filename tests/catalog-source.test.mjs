import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildCatalogTables } from "../lib/preparation/catalog-source.mjs";
import { linkDex } from "../lib/preparation/dex-source.mjs";
import { parseCsv } from "../lib/preparation/source-csv.mjs";
import { Catalog, displayCard } from "../lib/server/catalog.mjs";

test("the printed Japanese title is searchable on an existing metadata snapshot", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "catalog-title-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const id = "japanese/ancient-roar/094";
  const record = { printing_id: id, name: "Luxurious Cape", language: "ja" };
  const database = new DatabaseSync(join(directory, "catalog.sqlite3"));
  database.exec(
    "CREATE TABLE cards(printing_id TEXT, language TEXT, set_id TEXT, search_text TEXT, record TEXT)",
  );
  database
    .prepare("INSERT INTO cards VALUES(?,?,?,?,?)")
    .run(id, "ja", "japanese/ancient-roar", "luxurious cape 094", JSON.stringify(record));
  database.close();
  const catalog = new Catalog(directory);
  try {
    const [card] = catalog.search("ゴージャスマント 094", { language: "ja" });
    assert.equal(card.printing_id, id);
    assert.equal(card.name, "ゴージャスマント");
    assert.equal(card.english_name, "Luxurious Cape");
    assert.deepEqual(catalog.search("Luxurious Cape"), [card]);
    assert.deepEqual(catalog.search("ゴージャスマント", { language: "en" }), []);
    assert.equal(displayCard({ ...record, original_name: "元の名称" }).name, "元の名称");
  } finally {
    catalog.db.close();
  }
});

test("PokéAPI CSV keeps commas, quotes and multiline names in their field", () => {
  assert.deepEqual(parseCsv('\uFEFFid,name\r\n1,"A, ""B"""\r\n2,"C\nD"\r\n'), [
    { id: "1", name: 'A, "B"' },
    { id: "2", name: "C\nD" },
  ]);
  assert.throws(() => parseCsv('id,name\n1,"oops'), /Unterminated/);
});

test("collector form evidence separates a named form from the game default", () => {
  const species = [
    {
      species_id: 678,
      forms: [{ id: "male", category: "base", order: 0 }],
      types: [],
      card_ids: [],
      form_cards: {},
    },
    {
      species_id: 745,
      forms: [
        { id: "midday", category: "base", order: 0 },
        { id: "midnight", category: "alternate", order: 1 },
      ],
      types: [],
      card_ids: [],
      form_cards: {},
    },
    {
      species_id: 774,
      forms: [
        { id: "red", category: "base", order: 0 },
        { id: "blue", category: "cosmetic", order: 1 },
      ],
      types: [],
      card_ids: [],
      form_cards: {},
    },
  ];
  const taxonomy = [
    { dex: 678, forms: [{ id: "678:male-mega", category: "mega", name: "Mega Meowstic" }] },
    { dex: 774, forms: [{ id: "774:blue", category: "alternate", name: "Minior (Blue Core)" }] },
  ];
  const printing = (printing_id, dex, species_forms = []) => ({
    printing_id,
    species_ids: [dex],
    species_forms,
  });
  const result = linkDex(species, taxonomy, [
    printing("en/sample/1", 678, ["678:male-mega"]),
    printing("en/sample/2", 745),
    printing("english/sm-black-star-promos/sm14", 745),
    printing("en/sample/4", 774, ["774:blue", "774:unlisted"]),
    { ...printing("en/sample/5", 745, ["745:midnight"]), name: "Lycanroc & Rockruff" },
    { ...printing("en/sample/6", 745, ["745:midnight"]), card_type: "trainer" },
  ]);
  assert.deepEqual(species[0].form_cards, { "mega-male": ["en/sample/1"] });
  assert.equal(species[0].forms[0].category, "mega");
  assert.deepEqual(species[1].form_cards, { midday: ["english/sm-black-star-promos/sm14"] });
  assert.deepEqual(species[1].card_ids, ["en/sample/2", "english/sm-black-star-promos/sm14"]);
  assert.deepEqual(
    species[1].forms.map(({ id }) => id),
    ["midday"],
  );
  assert.equal(species[2].forms[0].category, "cosmetic");
  assert.deepEqual(result, { unmapped_cards: 1, unmapped_form_ids: ["774:unlisted"] });
});

test("print evidence keeps foreign siblings outside the three-language search catalog", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "catalog-source-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function* files() {
    yield ["LICENSE", Buffer.from("source license")];
    yield ["NOTICE", Buffer.from("source notice")];
    yield ["v1/pokemon.json", Buffer.from('{"species":[{"dex":10}]}')];
    for (const [folder, language, name] of [
      ["english", "en", "Caterpie"],
      ["portuguese", "pt", "Caterpie"],
    ]) {
      const card = {
        id: "01",
        name,
        language,
        painting: { id: "caterpie" },
        number: { printed: "01/05" },
      };
      yield [
        `v1/sets/${folder}/sample.json`,
        Buffer.from(
          JSON.stringify({
            id: `${folder}/sample`,
            language,
            released: { date: "2000-01-02" },
            cards: [card],
          }),
        ),
      ];
    }
    yield [
      "v1/text/english/sample.json",
      Buffer.from(
        JSON.stringify({
          cards: [
            {
              id: "01",
              text: { name: "Caterpie", hp: 50, attacks: [{ name: "Tackle" }, { name: "Tackle" }] },
            },
          ],
        }),
      ),
    ];
  }
  const result = await buildCatalogTables(directory, "fixture", files());
  assert.equal(result.dexCards.length, 1);
  assert.equal(result.artCount, 2);
  assert.equal(result.textCount, 1);
  assert.deepEqual(result.setReleaseDates, { "english/sample": "2000-01-02" });
  const db = new DatabaseSync(join(directory, "printed-text.sqlite3"), { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(db.prepare("SELECT hp FROM text").get().hp, 50);
    assert.equal(db.prepare("SELECT moves FROM text").get().moves, '["tackle"]');
    assert.equal(
      db.prepare("SELECT language FROM art WHERE printing_id LIKE 'portuguese/%'").get().language,
      "pt",
    );
  } finally {
    db.close();
  }
});
