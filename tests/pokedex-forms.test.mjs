import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { profiles } from "../lib/dex/profiles.mjs";
import { handleDex } from "../lib/dex/index.mjs";
import { formPlacement } from "../lib/dex/form-placement.mjs";

const card = (slug) => "japanese/test/" + slug;
const form = (id, name, category, order) => ({ id, name, category, order });
const species = (species_id, name, forms, form_cards) => ({
  species_id,
  name,
  family: species_id,
  forms,
  form_cards,
  card_ids: Object.values(form_cards).flat(),
});

test("explicit unconfirmed forms keep their choice and explain why they have no target", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "kartoteka-dex-forms-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  writeFileSync(
    join(dataDir, "dex.json"),
    JSON.stringify({
      catalog_mapped: true,
      species: [
        species(
          666,
          "Vivillon",
          [
            form("meadow", "Meadow Pattern", "base", 0),
            form("icy-snow", "Icy Snow Pattern", "cosmetic", 1),
            form("high-plains", "High Plains Pattern", "cosmetic", 2),
          ],
          { "high-plains": [card("vivillon")] },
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
            midday: [card("lycanroc-midday")],
            midnight: [card("lycanroc-midnight"), card("lycanroc-midnight-2")],
            dusk: [card("lycanroc-dusk")],
          },
        ),
      ],
    }),
  );
  const settings = new Map();
  const ctx = {
    dataDir,
    copies: () => [],
    store: {
      put: (key, value) => settings.set(key, value),
      option: (key, fallback) => settings.get(key) ?? fallback,
    },
  };
  const [minimal, visual] = profiles;
  const state = (settings) => handleDex("/api/pokedex", { settings }, ctx);
  async function targets(settings, dex) {
    return (await state(settings)).targets
      .filter(({ species_id }) => species_id === dex)
      .map(({ id, card_count, known_card }) => [id, card_count, known_card]);
  }

  assert.deepEqual(await targets(minimal, 745), [["species:745", 4, true]]);
  assert.deepEqual(await targets(visual, 745), [
    ["form:745:midday", 1, true],
    ["form:745:midnight", 2, true],
    ["form:745:dusk", 1, true],
  ]);
  assert.deepEqual(await targets(visual, 666), [["species:666", 1, true]]);
  const selected = { ...visual, form_overrides: { 666: { "icy-snow": true } } };
  const restricted = await state(selected);
  const inactive = restricted.species[0].forms.find(({ id }) => id === "icy-snow");
  assert.equal(inactive.requested, true);
  assert.equal(inactive.included, false);
  assert.equal(
    formPlacement(inactive, { knownOnly: true, included: true, override: true }),
    "waiting_for_card",
  );
  assert.equal(
    formPlacement(inactive, { knownOnly: true, included: false, override: true }),
    "excluded",
  );
  const meadow = restricted.species[0].forms.find(({ id }) => id === "meadow");
  const generalTarget = restricted.targets.find(({ id }) => id === "species:666");
  assert.equal(
    formPlacement(meadow, { generalTarget, included: true, knownOnly: true }),
    "species",
  );
  assert.deepEqual(await targets(selected, 666), [["species:666", 1, true]]);
  const reserve = {
    ...selected,
    reserved_form_ids: ["form:666:icy-snow", "not an ID", "form:666:icy-snow"],
  };
  const reservedState = await state(reserve);
  assert.deepEqual(reservedState.settings.reserved_form_ids, ["form:666:icy-snow"]);
  assert.equal(reservedState.settings.known_cards_only, true);
  const reservedTarget = reservedState.targets.find(({ id }) => id === "form:666:icy-snow");
  const reservedForm = reservedState.species[0].forms.find(({ id }) => id === "icy-snow");
  assert.equal(formPlacement(reservedForm, { target: reservedTarget }), "reserved");
  assert.equal(reservedTarget.status, "unconfirmed");
  assert.deepEqual(await targets(reserve, 666), [
    ["form:666:icy-snow", 0, false],
    ["species:666", 1, true],
  ]);
  assert.deepEqual(
    await targets({ ...reserve, reserved_form_ids: [] }, 666),
    await targets(selected, 666),
  );
  assert.deepEqual(await targets({ ...reserve, excluded_species: [666] }, 666), []);
  assert.deepEqual(await targets({ ...selected, known_cards_only: false }, 666), [
    ["form:666:meadow", 0, false],
    ["form:666:icy-snow", 0, false],
  ]);
  assert.deepEqual(await targets({ ...visual, excluded_species: [745] }, 745), []);

  const config = {
    mode: "family",
    albums: [{ id: "test", name: "Альбом", rows: 3, cols: 3, sides: 1, sheet_count: 1 }],
  };
  const id = "form:666:icy-snow";
  const locate = (layout, id) =>
    layout.albums[0].pages.flatMap(({ slots }) => slots).find((slot) => slot.target?.id === id);
  await state(reserve);
  const preview = await handleDex("/api/binder/preview", config, ctx);
  const slot = locate(preview.layout, id);
  assert.equal(slot.target.status, "unconfirmed");
  await handleDex("/api/binder/save", { ...config, preview_key: preview.preview_key }, ctx);
  await state({ ...reserve, reserved_form_ids: [] });
  assert.deepEqual(locate((await handleDex("/api/binder", null, ctx)).layout, id), slot);
  const updated = await handleDex("/api/binder/preview", config, ctx);
  assert.equal(locate(updated.layout, id), undefined);
  assert.ok(locate(updated.layout, "species:666"));
});
