import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { profiles } from "../lib/dex/profiles.mjs";
import { addressCopies, handleDex } from "../lib/dex/index.mjs";
import { Catalog } from "../lib/server/catalog.mjs";

const form = (id, name, category, order) => ({ id, name, category, order });
const species = (species_id, name, forms, form_cards) => ({
  species_id,
  name,
  family: species_id,
  forms,
  form_cards,
  card_ids: [...new Set(Object.values(form_cards).flat())],
});
function printing(printing_id, species_id, ...species_forms) {
  return { printing_id, species_ids: [species_id], species_forms };
}
const raticate = printing("english/arceus/29", 20);
const alola = printing("english/burning-shadows/82", 20, "20:alola");
const pikachu = printing("japanese/test/pikachu", 25);
const midday = printing("english/sm-black-star-promos/sm14", 745);
const midnight = printing("japanese/test/midnight", 745, "745:midnight");
const dusk = printing("japanese/test/dusk", 745, "745:dusk");
const highPlains = printing("japanese/test/vivillon", 666, "666:high-plains");
const tagTeam = {
  ...printing("english/test/tag-team", 150),
  species_ids: [150, 151],
  name: "Mewtwo & Mew-GX",
};

test("Pokédex and binder require physical evidence even with legacy rules and links", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "kartoteka-dex-forms-"));
  const catalog = new Catalog(dataDir);
  t.after(() => {
    catalog.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const sql = new DatabaseSync(join(dataDir, "catalog.sqlite3"));
  sql.exec("CREATE TABLE cards (printing_id TEXT PRIMARY KEY, record TEXT)");
  const insert = sql.prepare("INSERT INTO cards VALUES (?, ?)");
  for (const card of [raticate, alola, pikachu, midday, midnight, dusk, highPlains, tagTeam])
    insert.run(card.printing_id, JSON.stringify(card));
  sql.close();

  const snapshot = {
    version: 1,
    catalog_mapped: true,
    species: [
      species(1, "Bulbasaur", [form("base", "Standard", "base", 0)], {}),
      species(
        20,
        "Raticate",
        [
          form("base", "Standard", "base", 0),
          form("alola", "Alolan Form", "regional", 1),
          form("totem-alola", "Totem Alola", "regional", 2),
        ],
        {
          base: [raticate.printing_id],
          alola: [alola.printing_id],
          "totem-alola": [alola.printing_id],
        },
      ),
      species(
        25,
        "Pikachu",
        [form("base", "Standard", "base", 0), form("starter", "Starter", "alternate", 1)],
        { base: [pikachu.printing_id], starter: ["unavailable/printing/id", pikachu.printing_id] },
      ),
      species(150, "Mewtwo", [form("base", "Standard", "base", 0)], {
        base: [tagTeam.printing_id],
      }),
      species(
        666,
        "Vivillon",
        [
          form("meadow", "Meadow Pattern", "base", 0),
          form("icy-snow", "Icy Snow Pattern", "cosmetic", 1),
          form("high-plains", "High Plains Pattern", "cosmetic", 2),
        ],
        { "high-plains": [highPlains.printing_id] },
      ),
      species(
        745,
        "Lycanroc",
        [
          form("midday", "Midday Form", "base", 0),
          form("midnight", "Midnight Form", "alternate", 1),
          form("dusk", "Dusk Form", "alternate", 2),
        ],
        {
          midday: [midday.printing_id],
          midnight: [midnight.printing_id],
          dusk: [dusk.printing_id],
        },
      ),
    ],
  };
  writeFileSync(join(dataDir, "dex.json"), JSON.stringify(snapshot));
  const options = new Map();
  const ctx = {
    dataDir,
    catalog,
    card: (id) => catalog.get(id),
    copies: () => [],
    store: {
      put: (key, value) => options.set(key, value),
      option: (key, fallback) => options.get(key) ?? fallback,
    },
  };
  const hidden = ["form:20:totem-alola", "form:25:starter", "form:666:icy-snow"];
  const legacy = {
    known_cards_only: false,
    form_overrides: {
      20: { "totem-alola": true },
      25: { starter: true },
      666: { "icy-snow": true },
    },
    reserved_form_ids: hidden,
  };
  const state = (settings) => handleDex("/api/pokedex", { settings }, ctx);
  const targetIds = (dex) => dex.targets.map(({ id }) => id);
  const [, visual, all] = profiles;
  const regional = { ...visual, ...legacy, form_categories: ["regional", "primal"] };
  const expectedRegional = [
    "form:20:base",
    "form:20:alola",
    "species:25",
    "species:666",
    "species:745",
  ];
  assert.deepEqual(targetIds(await state(regional)), expectedRegional);
  const everything = await state({ ...all, ...legacy });
  assert.equal(everything.settings.known_cards_only, undefined);
  assert.ok(
    everything.species
      .filter(({ species_id }) => [1, 150].includes(species_id))
      .every(({ known_card, forms }) => !known_card && forms.length === 0),
  );
  assert.deepEqual(targetIds(everything), [
    ...expectedRegional.slice(0, 3),
    "form:666:high-plains",
    "form:745:midday",
    "form:745:midnight",
    "form:745:dusk",
  ]);
  assert.ok(everything.targets.every(({ known_card }) => known_card));
  const visibleForms = everything.species.flatMap(({ forms }) => forms);
  assert.ok(visibleForms.every(({ target_id }) => !hidden.includes(target_id)));
  assert.ok(visibleForms.every(({ card_count }) => card_count > 0));
  assert.equal(everything.targets.find(({ id }) => id === "form:745:midday").card_count, 1);

  const config = {
    mode: "family",
    albums: [{ id: "test", name: "Альбом", rows: 4, cols: 4, sides: 1, sheet_count: 1 }],
  };
  const preview = await handleDex("/api/binder/preview", config, ctx);
  const page = (layout) => layout.albums[0].pages[0];
  const previewTargets = page(preview.layout).slots.flatMap(({ target }) =>
    target ? [target.id] : [],
  );
  assert.deepEqual(previewTargets.sort(), targetIds(everything).sort());
  await handleDex("/api/binder/save", { ...config, preview_key: preview.preview_key }, ctx);
  const historical = structuredClone(options.get("binder"));
  const [slot, unconfirmedSpecies] = page(historical.layout).slots.filter(
    (slot) => !slot.target && !slot.reserved,
  );
  slot.target = { id: hidden[0], form_id: "totem-alola", known_card: false };
  unconfirmedSpecies.target = { id: "species:1", species_id: 1, known_card: false };
  historical.layout.overflow.push({ id: hidden[1], form_id: "starter", known_card: true });
  historical.layout.overflow.push({ id: "species:150", species_id: 150, known_card: true });
  historical.layout.counts.placed += 2;
  historical.layout.counts.targets += 4;
  options.set("binder", historical);

  await state(regional);
  const { layout } = await handleDex("/api/binder", null, ctx);
  const { unconfirmed_targets, ...filtered } = layout;
  assert.equal(unconfirmed_targets, 4);
  assert.deepEqual(filtered, preview.layout);
  assert.equal(slot.target.id, hidden[0]);
  assert.equal(historical.layout.overflow[0].id, hidden[1]);

  const offline = { ...ctx, catalog: new Catalog(join(dataDir, "missing")) };
  const offlineDex = await handleDex("/api/pokedex", null, offline);
  assert.equal(offlineDex.catalog_mapped, false);
  assert.deepEqual(offlineDex.targets, []);
  await assert.rejects(handleDex("/api/binder/preview", config, offline), /подготовь каталог/);
  const offlineBinder = await handleDex("/api/binder", null, offline);
  assert.deepEqual(offlineBinder.layout, { ...historical.layout, catalog_unavailable: true });
  const [{ address }, unassigned] = addressCopies(offline, [
    { printing_id: alola.printing_id, card: alola },
    { printing_id: tagTeam.printing_id, card: tagTeam },
  ]);
  const alolaSlot = page(preview.layout).slots.find(({ target }) => target?.id === "form:20:alola");
  assert.equal(address, `Альбом · страница 1 · ряд ${alolaSlot.row}, карман ${alolaSlot.col}`);
  assert.equal(unassigned.address, undefined);
});
