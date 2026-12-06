import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSinglePokemonCard } from "../lib/dex/card-eligibility.mjs";
import { dexCardEvidence } from "../lib/dex/form-evidence.mjs";
import { handleDex } from "../lib/dex/index.mjs";

test("only one-species artwork can illustrate a dex pocket, regardless of language or ownership", async (t) => {
  const ordinary = { printing_id: "english/test/1", species_ids: [25], name: "Pikachu" };
  const wish = { ...ordinary, printing_id: "japanese/test/2" };
  const pair = {
    ...ordinary,
    printing_id: "english/test/3",
    species_ids: [25, 644],
    name: "Pikachu & Zekrom-GX",
  };
  assert.ok(isSinglePokemonCard({ ...ordinary, name: "皮卡丘V-UNION" }));
  assert.equal(isSinglePokemonCard(pair), false);
  assert.equal(isSinglePokemonCard({ ...pair, species_ids: [25] }), false);
  const dataDir = mkdtempSync(join(tmpdir(), "dex-illustrations-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  writeFileSync(
    join(dataDir, "dex.json"),
    JSON.stringify({
      catalog_mapped: true,
      species: [
        {
          species_id: 25,
          dex_number: 25,
          identifier: "pikachu",
          name: "Pikachu",
          family: 25,
          forms: [],
          form_cards: {},
          card_ids: [pair, ordinary, wish].map((c) => c.printing_id),
        },
      ],
    }),
  );
  const options = new Map();
  const copies = [{ id: "copy", printing_id: ordinary.printing_id, card: ordinary }];
  const printings = new Map([ordinary, wish].map((c) => [c.printing_id, dexCardEvidence(c)]));
  const ctx = {
    dataDir,
    copies: () => copies,
    card: (id) => [ordinary, wish, pair].find((c) => c.printing_id === id),
    catalog: { dexPrintings: () => printings },
    store: {
      option: (k, otherwise) => options.get(k) ?? otherwise,
      put: (k, value) => options.set(k, value),
    },
  };
  let dex = await handleDex("/api/pokedex", null, ctx);
  assert.equal(dex.targets[0].preferred_print_id, null);
  assert.equal(dex.targets[0].card_count, 2);
  const choices = await handleDex("/api/pokedex/from-copy?copy=copy", null, ctx);
  assert.deepEqual(
    choices.targets.map((row) => row.id),
    ["species:25"],
  );
  await assert.rejects(
    handleDex(
      "/api/pokedex/illustration",
      { target: "species:25", printing_id: pair.printing_id },
      ctx,
    ),
  );
  await handleDex(
    "/api/pokedex/illustration",
    { target: "species:25", printing_id: wish.printing_id },
    ctx,
  );
  dex = await handleDex("/api/pokedex", null, ctx);
  assert.equal(dex.targets[0].preferred_print_id, wish.printing_id);
  assert.equal(dex.targets[0].status, "wanted");
  assert.equal(copies.length, 1);
});
