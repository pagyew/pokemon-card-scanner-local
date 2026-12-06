import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { addressCopies, handleDex } from "../lib/dex/index.mjs";
import { evolutionFamilies, generateLayout, normalizeAlbums, slots } from "../lib/dex/layout.mjs";
import { Store } from "../lib/server/store.mjs";

const album = (id = "a", options = {}) => ({
  id,
  name: id,
  sheet_count: 2,
  sides: 2,
  rows: 3,
  cols: 3,
  ...options,
});
const target = (number, options = {}) => ({
  id: `${number}:${options.form_id ?? "base"}`,
  species_id: number,
  family: number,
  stage: 0,
  parent: null,
  name: String(number),
  ...options,
});
const sequence = (start, end) =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index);
const targets = (layout) => [...slots(layout)].map(({ slot }) => slot.target);
const numbers = (list) => list.map((item) => item?.species_id ?? null);
const placedIds = (layout) =>
  targets(layout)
    .filter(Boolean)
    .map((item) => item.id);
function assertDense(layout) {
  const all = [...slots(layout)].map(({ slot }) => slot);
  const placed = Math.min(layout.counts.targets, layout.counts.capacity);
  assert.equal(layout.counts.placed, placed);
  assert.equal(layout.reserved, 0);
  assert.ok(all.slice(0, placed).every((slot) => slot.target && !slot.reserved));
  assert.ok(all.slice(placed).every((slot) => slot.target === null && !slot.reserved));
  assert.equal(
    new Set([...placedIds(layout), ...layout.overflow.map(({ id }) => id)]).size,
    layout.counts.targets,
  );
}
const eeveelutions = [134, 135, 136, 196, 197, 470, 471, 700];
const eeveeFamily = [
  target(133, { name: "Eevee" }),
  ...eeveelutions.map((number) => target(number, { family: 133, stage: 1, parent: 133 })),
];

test("single end pages, paired interiors, and different album dimensions all contribute pockets", () => {
  const sources = sequence(1, 24).map((number) => target(number));
  const layout = generateLayout(
    sources,
    [album("double", { rows: 2, cols: 2 }), album("single", { sides: 1, rows: 1, cols: 3 })],
    "dex",
  );
  const [double, single] = layout.albums;
  assert.deepEqual(
    double.spreads.map((spread) => spread.pages),
    [[1], [2, 3], [4]],
  );
  assert.deepEqual(
    double.pages.map((page) => page.side),
    ["right", "left", "right", "left"],
  );
  assert.deepEqual(
    double.pages.map((page) => page.sheet),
    [1, 1, 2, 2],
  );
  assert.deepEqual(
    single.spreads.map((spread) => spread.pages),
    [[1], [2]],
  );
  assert.deepEqual(layout.counts, { targets: 24, placed: 22, capacity: 22 });
  assert.deepEqual(numbers(layout.overflow), [23, 24]);
});

test("strict Dex order keeps forms ordered and is independent of incoming order", () => {
  const sources = [target(25), target(10), target(11), target(25, { form_id: "first", order: -1 })];
  const books = [album("a", { sheet_count: 1, rows: 1, cols: 2 })];
  const layout = generateLayout(sources, books, "dex");
  assert.deepEqual(placedIds(layout), ["10:base", "11:base", "25:first", "25:base"]);
  assert.deepEqual(generateLayout(sources.reverse(), books, "dex"), layout);
});

test("straight evolution fits vertically at the edge and fills holes with future singles", () => {
  const sources = [
    target(1),
    target(2),
    target(3, { family: 2, stage: 1, parent: 2 }),
    target(4, { family: 2, stage: 2, parent: 3 }),
    target(5),
    target(6),
    target(7),
    target(8),
  ];
  const layout = generateLayout(sources, [album()]);
  assert.deepEqual(numbers(targets(layout).slice(0, 9)), [1, 2, 5, 6, 3, 7, 8, 4, null]);
});

const rowAcross = (layout, pages = [2, 3], row = 1) =>
  [...slots(layout)]
    .filter(({ page, slot }) => pages.includes(page.number) && slot.row === row)
    .map(({ slot }) => slot);

const regionalFoxes = () => [
  target(37, { name: "Vulpix", form_id: "base", form_category: "base", order: 2 }),
  target(37, { name: "Vulpix", form_id: "alola", form_category: "regional", order: 1 }),
  target(38, {
    name: "Ninetales",
    family: 37,
    stage: 1,
    parent: 37,
    form_id: "base",
    form_category: "base",
  }),
  target(38, {
    name: "Ninetales",
    family: 37,
    stage: 1,
    parent: 37,
    form_id: "alola",
    form_category: "regional",
    order: 1,
  }),
];

test("a short chain stays in a column at the gutter instead of sharing somebody else's row", () => {
  const sources = [
    ...sequence(1, 11).map((number) => target(number)),
    target(12),
    target(13, { family: 12, stage: 1, parent: 12 }),
    target(14, { family: 12, stage: 2, parent: 13 }),
    ...sequence(15, 18).map((number) => target(number)),
  ];
  const layout = generateLayout(sources, [album()]);
  const placement = [...slots(layout)].filter(({ slot }) =>
    [12, 13, 14].includes(slot.target?.species_id),
  );
  assert.deepEqual(
    placement.map(({ page, slot }) => [slot.target.species_id, page.number, slot.row, slot.col]),
    [
      [12, 2, 1, 3],
      [13, 2, 2, 3],
      [14, 2, 3, 3],
    ],
  );
  assert.equal(layout.reserved, 0);
  assertDense(layout);
});

function coordinates(layout, speciesIds) {
  return [...slots(layout)]
    .filter(({ slot }) => speciesIds.includes(slot.target?.species_id))
    .map(({ page, slot }) => [slot.target.id, page.number, slot.row, slot.col]);
}

test("Vulpix and Ninetales stay in two parallel rows on the same page", () => {
  const sources = [...regionalFoxes(), ...[39, 40, 41, 42].map((number) => target(number))];
  const layout = generateLayout(sources.reverse(), [album()]);
  assert.deepEqual(coordinates(layout, [37, 38]), [
    ["37:base", 1, 1, 1],
    ["38:base", 1, 1, 2],
    ["37:alola", 1, 2, 1],
    ["38:alola", 1, 2, 2],
  ]);
  assert.equal(layout.reserved, 0);
  assert.equal(layout.counts.placed, 8);
  assert.deepEqual(layout.overflow, []);
});

test("a narrow format keeps the two regional lines intact even when they cannot stay parallel", () => {
  const narrow = [album("narrow", { sides: 1, rows: 1, cols: 2 })];
  const layout = generateLayout([...regionalFoxes(), target(39)], narrow);
  assert.deepEqual(coordinates(layout, [37, 38]), [
    ["37:base", 1, 1, 1],
    ["38:base", 1, 1, 2],
    ["37:alola", 2, 1, 1],
    ["38:alola", 2, 1, 2],
  ]);
  assert.equal(layout.compromises.split_groups, 1);
  assert.deepEqual(
    layout.overflow.map(({ id, overflow_reason }) => [id, overflow_reason]),
    [["39:base", "capacity"]],
  );
  assertDense(layout);
});

test("two regional paths use adjacent columns when the grid is narrow", () => {
  const family = [
    target(263, { form_id: "base", form_category: "base" }),
    target(263, { form_id: "galar", form_category: "regional" }),
    target(264, { family: 263, stage: 1, parent: 263, form_id: "base", form_category: "base" }),
    target(264, {
      family: 263,
      stage: 1,
      parent: 263,
      form_id: "galar",
      form_category: "regional",
    }),
    target(862, { family: 263, stage: 2, parent: 264, evolutions: [{ parent_form_id: "galar" }] }),
  ];
  const layout = generateLayout(
    [...sequence(1, 3).map((number) => target(number)), ...family, target(900)],
    [album("tall", { rows: 3, cols: 1 })],
  );
  assert.deepEqual(coordinates(layout, [263, 264, 862]), [
    ["263:base", 2, 1, 1],
    ["264:base", 2, 2, 1],
    ["263:galar", 3, 1, 1],
    ["264:galar", 3, 2, 1],
    ["862:base", 3, 3, 1],
  ]);
  assert.equal(layout.albums[0].pages[1].slots[2].target.species_id, 900);
  assertDense(layout);
  assert.deepEqual(layout.overflow, []);
});

test("Perrserker follows Galarian Meowth and Gigantamax stays after the three lines", () => {
  const sources = [
    target(52, { form_id: "base", form_category: "base" }),
    target(52, { form_id: "alola", form_category: "regional", order: 2 }),
    target(52, { form_id: "galar", form_category: "regional", order: 3 }),
    target(52, { form_id: "gmax", form_category: "gigantamax", order: 1 }),
    target(53, { family: 52, stage: 1, parent: 52, form_id: "base", form_category: "base" }),
    target(53, {
      family: 52,
      stage: 1,
      parent: 52,
      form_id: "alola",
      form_category: "regional",
      order: 2,
    }),
    target(863, {
      family: 52,
      stage: 1,
      parent: 52,
      evolutions: [{ parent_form_id: "galar", form_id: null }],
    }),
  ];
  const layout = generateLayout(sources, [album()]);
  assert.deepEqual(coordinates(layout, [52, 53, 863]), [
    ["52:base", 1, 1, 1],
    ["52:alola", 1, 1, 2],
    ["52:galar", 1, 1, 3],
    ["53:base", 1, 2, 1],
    ["53:alola", 1, 2, 2],
    ["863:base", 1, 2, 3],
    ["52:gmax", 1, 3, 1],
  ]);
  assert.equal(layout.compromises.split_groups, 0);
  assertDense(layout);
  assert.deepEqual(layout.overflow, []);
});

test("a filtered evolution species can fill a pocket once compactness requires it", () => {
  const chain = sequence(37, 40).map((n) =>
    target(n, { family: 37, stage: n - 37, parent: n === 37 ? null : n - 1 }),
  );
  const sources = [...chain, target(41, { family_species_count: 2 }), target(42)];
  const layout = generateLayout(sources, [album()]);
  assert.deepEqual(numbers(targets(layout).slice(0, 6)), [42, 41, 37, 38, 39, 40]);
  assert.equal(layout.compromises.split_groups, 1);
  assertDense(layout);
});

test("a chain that fits no spread overflows whole and leaves room for centered Eevee", () => {
  const chain = sequence(1, 4).map((n) =>
    target(n, { family: 1, stage: n - 1, parent: n === 1 ? null : n - 1 }),
  );
  const layout = generateLayout(
    [...chain, ...eeveeFamily],
    [album("a", { sheet_count: 1, sides: 1 })],
  );
  const pockets = numbers(targets(layout));
  assert.equal(pockets[4], 133);
  assert.deepEqual([...pockets.slice(0, 4), ...pockets.slice(5)], eeveelutions);
  assert.deepEqual(numbers(layout.overflow), [1, 2, 3, 4]);
});

test("an oversized evolutionary tree splits into intact branches", () => {
  const sources = [
    target(10),
    target(11, { family: 10, stage: 1, parent: 10 }),
    target(12, { family: 10, stage: 1, parent: 10 }),
    target(13, { family: 10, stage: 2, parent: 11 }),
    target(14, { family: 10, stage: 2, parent: 12 }),
  ];
  const layout = generateLayout(sources, [album("a", { sides: 1, rows: 1, cols: 3 })]);
  assert.deepEqual(numbers(targets(layout)), [10, 11, 13, 12, 14, null]);
  assert.deepEqual(layout.overflow, []);
});

test("thematic families remain distinct and deterministic", () => {
  const sources = [
    target(50, { group_id: "garden-eels" }),
    target(51, { family: 50, stage: 1, parent: 50 }),
    target(52),
    target(960, { group_id: "garden-eels" }),
    target(961, { family: 960, stage: 1, parent: 960 }),
  ];
  const books = [album("wide", { cols: 5 })];
  assert.deepEqual(placedIds(generateLayout(sources, books, "family")), [
    "50:base",
    "51:base",
    "52:base",
    "960:base",
    "961:base",
  ]);
  const layout = generateLayout(sources, books, "thematic");
  assert.deepEqual(numbers(targets(layout).slice(0, 5)), [50, 51, 960, 961, 52]);
  assert.deepEqual(layout.theme_warnings, []);
  assertDense(layout);
  assert.deepEqual(generateLayout(sources.reverse(), books, "thematic"), layout);
});

test("a thematic neighbor can share a page with a complete parallel family", () => {
  const sources = [
    ...regionalFoxes().map((row) => ({ ...row, group_id: row.species_id === 37 ? "theme" : null })),
    target(39),
    target(960, { group_id: "theme" }),
    target(961, { family: 960, stage: 1, parent: 960 }),
  ];
  for (const mode of ["dex", "family"]) {
    const layout = generateLayout(sources, [album()], mode, true);
    assert.deepEqual(coordinates(layout, [37, 38, 960, 961]), [
      ["37:base", 1, 1, 1],
      ["37:alola", 1, 1, 2],
      ["960:base", 1, 1, 3],
      ["38:base", 1, 2, 1],
      ["38:alola", 1, 2, 2],
      ["961:base", 1, 2, 3],
    ]);
    assertDense(layout);
    assert.deepEqual(layout.theme_warnings, []);
  }
});

test("overlapping user themes keep all linked families together", () => {
  const sources = [
    target(50, { group_ids: ["garden-eels", "custom"] }),
    target(51, { family: 50, stage: 1, parent: 50, group_id: "garden-eels" }),
    target(52),
    target(151, { group_id: "custom" }),
    target(960, { group_id: "garden-eels" }),
    target(961, { family: 960, stage: 1, parent: 960, group_id: "garden-eels" }),
  ];
  const expected = [[50, 51], [151], [960, 961], [52]];
  assert.deepEqual(evolutionFamilies(sources, "thematic").map(numbers), expected);
  assert.deepEqual(evolutionFamilies([...sources].reverse(), "thematic").map(numbers), expected);
  const albumLayout = generateLayout(sources, [album("wide", { cols: 5 })], "thematic");
  assert.deepEqual(numbers(targets(albumLayout).slice(0, 6)), [50, 51, 151, 960, 961, 52]);
  assert.deepEqual(albumLayout.theme_warnings, []);
  assertDense(albumLayout);
  assert.deepEqual(albumLayout.overflow, []);
});

test("an overlong virtual line separates the families and reports the compromise", () => {
  const sources = [
    target(50, { group_id: "eels" }),
    target(51, { family: 50, stage: 1, parent: 50 }),
    target(52),
    target(960, { group_id: "eels" }),
    target(961, { family: 960, stage: 1, parent: 960 }),
  ];
  const books = [album("small", { sides: 1, sheet_count: 3, rows: 1, cols: 2 })];
  const layout = generateLayout(sources, books, "thematic");
  assert.deepEqual(placedIds(layout), ["50:base", "51:base", "960:base", "961:base", "52:base"]);
  assert.deepEqual(layout.theme_warnings, [
    { group_ids: ["eels"], target_count: 4, reason: "line_geometry" },
  ]);
  assert.deepEqual(layout.overflow, []);
  assertDense(layout);
  const family = generateLayout(sources, books, "family");
  assert.deepEqual(placedIds(family), placedIds(layout));
  assert.deepEqual(family.theme_warnings, []);
});

test("three 360-pocket albums leave 180 contiguous free pockets after 900 targets", () => {
  const evolution = [
    target(1, { name: "Bulbasaur" }),
    target(2, { name: "Ivysaur", family: 1, stage: 1, parent: 1 }),
    target(3, { name: "Venusaur", family: 1, stage: 2, parent: 2 }),
    ...eeveeFamily,
  ];
  const existing = new Set(numbers(evolution));
  const sources = [
    ...evolution,
    ...sequence(1, 900)
      .filter((n) => !existing.has(n))
      .map((number) => target(number)),
  ];
  const books = sequence(1, 3).map((n) => album(String(n), { sheet_count: 20 }));
  for (const mode of ["dex", "family"]) {
    const layout = generateLayout(sources, books, mode);
    const pockets = targets(layout);
    assert.deepEqual(layout.counts, { targets: 900, placed: 900, capacity: 1080 });
    assert.deepEqual(
      layout.albums.map((book) => [...slots({ albums: [book] })].length),
      [360, 360, 360],
    );
    assert.ok(pockets.slice(0, 900).every(Boolean));
    assert.equal(new Set(pockets.slice(0, 900).map((item) => item.id)).size, 900);
    assert.deepEqual(pockets.slice(900), Array(180).fill(null));
    assert.deepEqual(layout.overflow, []);
    if (mode === "dex") assert.equal(pockets[899].species_id, 900);
    else {
      assert.deepEqual(
        pockets.slice(0, 3).map((item) => item.name),
        ["Bulbasaur", "Ivysaur", "Venusaur"],
      );
      const page = layout.albums
        .flatMap((book) => book.pages)
        .find((item) => item.slots.some((slot) => slot.target?.species_id === 133));
      assert.equal(page.slots[4].target.species_id, 133);
      assert.deepEqual(
        new Set(numbers(page.slots.map((slot) => slot.target))),
        new Set([133, ...eeveelutions]),
      );
    }
  }
});

test("invalid dimensions, layout mode and duplicate target IDs are rejected", () => {
  assert.throws(() => normalizeAlbums([album("a", { rows: 0 })]), /rows/);
  assert.throws(() => generateLayout([], [], "typo"), /режим/);
  assert.throws(() => generateLayout([target(1), target(1)], [album()]), /уникальные/);
});

test("a saved address stays fixed after settings change and fills only for the preferred illustration", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "kartoteka-binder-"));
  const store = new Store(dataDir);
  t.after(() => {
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const prints = [
    {
      printing_id: "english/fixture/025",
      language: "en",
      painting_id: "pikachu-preferred",
      name: "Pikachu",
      species_ids: [25],
    },
    {
      printing_id: "japanese/fixture/025",
      language: "ja",
      painting_id: "pikachu-preferred",
      name: "Pikachu",
      species_ids: [25],
    },
    {
      printing_id: "english/fixture/026",
      language: "en",
      painting_id: "pikachu-alternative",
      name: "Pikachu",
      species_ids: [25],
    },
  ];
  const [preferred, translation, otherArt] = prints;
  const pikachu = {
    species_id: 25,
    dex_number: 25,
    name: "Pikachu",
    family: 172,
    stage: 1,
    parent: 172,
    forms: [],
    form_cards: {},
    card_ids: prints.map((item) => item.printing_id),
  };
  writeFileSync(
    join(dataDir, "dex.json"),
    JSON.stringify({
      catalog_mapped: true,
      species: [
        {
          ...pikachu,
          species_id: 1,
          dex_number: 1,
          name: "Bulbasaur",
          family: 1,
          parent: null,
          stage: 0,
          card_ids: ["english/fixture/001"],
        },
        pikachu,
      ],
    }),
  );
  const ctx = {
    dataDir,
    store,
    copies: () => store.all(),
    card: (id) => prints.find((item) => item.printing_id === id),
  };
  const settings = {
    known_cards_only: false,
    favorite_ids: ["species:25"],
    preferred_prints: { "species:25": preferred.printing_id },
  };
  await handleDex("/api/pokedex", { settings }, ctx);
  const other = store.add(otherArt, { request_id: randomUUID() });
  const plan = { mode: "dex", albums: [album("Первый")] };
  const previous = await handleDex("/api/binder/preview", plan, ctx);
  await handleDex("/api/pokedex", { settings: { ...settings, excluded_species: [1] } }, ctx);
  await assert.rejects(
    handleDex("/api/binder/save", { ...plan, preview_key: previous.preview_key }, ctx),
    { status: 409 },
  );
  await handleDex("/api/pokedex", { settings }, ctx);
  const { preview_key: key } = await handleDex("/api/binder/preview", plan, ctx);
  await handleDex("/api/binder/save", { ...plan, preview_key: key }, ctx);
  await handleDex("/api/pokedex", { settings: { ...settings, excluded_species: [1, 25] } }, ctx);

  const before = await handleDex("/api/binder", null, ctx);
  assert.equal(targets(before.layout)[1].status, "wanted");
  assert.equal(targets(before.layout)[1].printing_id, preferred.printing_id);
  assert.equal(
    addressCopies(ctx, store.all()).find((copy) => copy.id === other.id).address,
    undefined,
  );

  const translated = store.add(translation, { request_id: randomUUID() });
  const after = await handleDex("/api/binder", null, ctx);
  const address = "Первый · страница 1 · ряд 1, карман 2";
  assert.deepEqual(placedIds(after.layout), placedIds(before.layout));
  assert.equal(targets(after.layout)[1].status, "collected");
  assert.equal(targets(after.layout)[1].printing_id, preferred.printing_id);
  const copies = addressCopies(ctx, store.all());
  assert.equal(copies.find((copy) => copy.id === translated.id).address, address);
  assert.equal(copies.find((copy) => copy.id === other.id).address, undefined);
  const offline = { ...ctx, catalog: { dexPrintings: () => null } };
  assert.deepEqual(addressCopies(offline, store.all()), copies);
});

test("Pokédex and binder share default themes and keep the full family anchor after filtering", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "kartoteka-dex-order-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const species = [
    target(24),
    target(25, { family: 172, stage: 1, parent: 172 }),
    target(26, { family: 172, stage: 2, parent: 25 }),
    target(27),
    target(50),
    target(51, { family: 50, stage: 1, parent: 50 }),
    target(52),
    target(172),
    target(960),
    target(961, { family: 960, stage: 1, parent: 960 }),
  ].map((row) => ({
    ...row,
    forms: [],
    form_cards: {},
    card_ids: [`test/species/${row.species_id}`],
  }));
  writeFileSync(join(dataDir, "dex.json"), JSON.stringify({ catalog_mapped: true, species }));
  const saved = new Map();
  const ctx = {
    dataDir,
    copies: () => [],
    store: {
      put: (key, value) => saved.set(key, value),
      option: (key, fallback) => saved.get(key) ?? fallback,
    },
  };
  const rules = {
    known_cards_only: false,
    display_order: "family",
    thematic_enabled: false,
    favorite_ids: ["species:25"],
  };
  const setRules = (settings) => handleDex("/api/pokedex", { settings }, ctx);
  const config = { albums: [album("book", { sides: 1, rows: 4, cols: 6 })] };
  const preview = () => handleDex("/api/album/preview", config, ctx);
  const order = (state) => numbers(state.species);
  const initial = await setRules(rules);
  assert.deepEqual(order(initial), [24, 172, 25, 26, 27, 50, 51, 52, 960, 961]);
  assert.equal((await preview()).layout.mode, "family");

  await setRules({ ...rules, excluded_species: [25, 26] });
  assert.deepEqual(placedIds((await preview()).layout).slice(0, 3), [
    "species:24",
    "species:172",
    "species:27",
  ]);
  const thematicDex = await handleDex(
    "/api/pokedex",
    { settings_patch: { display_order: "dex", thematic_enabled: true, excluded_species: [] } },
    ctx,
  );
  assert.deepEqual(thematicDex.settings.favorite_ids, ["species:25"]);
  assert.deepEqual(order(thematicDex), [24, 25, 26, 27, 50, 51, 960, 961, 52, 172]);
  const strict = await preview();
  assert.equal(strict.layout.mode, "dex");
  assert.equal(strict.layout.compromises.dex_order, true);
  assert.deepEqual(placedIds(strict.layout), [
    "species:24",
    "species:172",
    "species:25",
    "species:26",
    "species:27",
    "species:52",
    "species:50",
    "species:51",
    "species:960",
    "species:961",
  ]);
  assertDense(strict.layout);

  const legacyRules = await setRules({ ...rules, display_order: "thematic" });
  assert.equal(legacyRules.settings.display_order, "family");
  assert.equal(legacyRules.settings.thematic_enabled, true);
  const before = await preview();
  await handleDex("/api/album/save", { ...config, preview_key: before.preview_key }, ctx);

  const old = saved.get("binder");
  old.mode = old.layout.mode = old.dex.display_order = "thematic";
  delete old.thematic_enabled;
  delete old.layout.thematic_enabled;
  delete old.dex.thematic_enabled;
  await setRules(rules);
  const committed = await handleDex("/api/album", null, ctx);
  assert.equal(committed.mode, "family");
  assert.equal(committed.thematic_enabled, true);
  assert.deepEqual(placedIds(committed.layout), placedIds(before.layout));
  assert.equal(saved.get("binder").mode, "thematic");
  assert.equal((await preview()).layout.thematic_enabled, false);
});

test("regional addresses and planning compromises persist when the Pokédex profile is edited", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "kartoteka-binder-geometry-"));
  const store = new Store(dataDir);
  t.after(() => {
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const foxes = [
    { species_id: 37, name: "Vulpix", family: 37, stage: 0, parent: null },
    { species_id: 38, name: "Ninetales", family: 37, stage: 1, parent: 37 },
  ].map((species) => ({
    ...species,
    dex_number: species.species_id,
    card_ids: [`test/${species.species_id}/base`, `test/${species.species_id}/alola`],
    forms: [
      { id: "base", name: species.name, order: 1, category: "base" },
      { id: "alola", name: `${species.name} (Alola)`, order: 2, category: "regional" },
    ],
    form_cards: {
      base: [`test/${species.species_id}/base`],
      alola: [`test/${species.species_id}/alola`],
    },
  }));
  const starter = [
    { species_id: 1, name: "Bulbasaur", stage: 0, parent: null },
    { species_id: 2, name: "Ivysaur", stage: 1, parent: 1 },
    { species_id: 3, name: "Venusaur", stage: 2, parent: 2 },
  ].map((species) => ({
    ...species,
    dex_number: species.species_id,
    family: 1,
    card_ids: [`test/species/${species.species_id}`],
    forms: [],
    form_cards: {},
  }));
  writeFileSync(
    join(dataDir, "dex.json"),
    JSON.stringify({ catalog_mapped: true, species: [...starter, ...foxes] }),
  );
  const ctx = { dataDir, store, copies: () => store.all(), card: () => null };
  const settings = { known_cards_only: false, form_mode: "forms", excluded_species: [2] };
  await handleDex("/api/pokedex", { settings }, ctx);

  const first = { albums: [album("narrow", { sides: 1, rows: 1, cols: 2 })] };
  const preview = await handleDex("/api/binder/preview", first, ctx);
  assert.equal(preview.layout.compromises.split_groups, 1);
  assertDense(preview.layout);
  assert.ok(preview.layout.overflow.every((target) => target.overflow_reason === "capacity"));
  await handleDex("/api/binder/save", { ...first, preview_key: preview.preview_key }, ctx);
  const savedNarrow = await handleDex("/api/binder", null, ctx);
  assert.deepEqual(savedNarrow.layout.overflow, preview.layout.overflow);
  assert.deepEqual(savedNarrow.layout.compromises, preview.layout.compromises);

  const wide = { albums: [album()] };
  const second = await handleDex("/api/binder/preview", wide, ctx);
  await handleDex("/api/binder/save", { ...wide, preview_key: second.preview_key }, ctx);
  await handleDex("/api/pokedex", { settings: { ...settings, excluded_species: [2, 37] } }, ctx);
  const saved = await handleDex("/api/binder", null, ctx);
  assert.deepEqual(placedIds(saved.layout), placedIds(second.layout));
  assert.deepEqual(
    saved.layout.albums[0].pages.map(({ slots }) => slots.map(({ target }) => target?.id)),
    second.layout.albums[0].pages.map(({ slots }) => slots.map(({ target }) => target?.id)),
  );
  assert.equal(saved.layout.reserved, second.layout.reserved);
});

test("National order puts a singleton into the gap before an intact line", () => {
  const rows = [
    target(1),
    target(2),
    target(3),
    target(4, { family: 3, stage: 1, parent: 3 }),
    target(5, { family: 3, stage: 2, parent: 4 }),
    target(6),
  ];
  const layout = generateLayout(rows, [album()], "dex");
  assert.deepEqual(numbers(targets(layout).slice(0, 7)), [1, 2, 6, 3, 4, 5, null]);
  assert.deepEqual(layout.compromises, { dex_order: true, split_groups: 0 });
  assertDense(layout);
});
test("National order keeps an interleaved direct line and reports the local reordering", () => {
  const rows = [
    target(41),
    target(42, { family: 41, stage: 1, parent: 41 }),
    target(43),
    target(169, { family: 41, stage: 2, parent: 42 }),
  ];
  const layout = generateLayout(rows, [album()], "dex");
  assert.deepEqual(placedIds(layout), ["41:base", "42:base", "169:base", "43:base"]);
  assert.deepEqual(layout.overflow, []);
  assert.deepEqual(layout.compromises, { dex_order: true, split_groups: 0 });
  assertDense(layout);
});

test("National order keeps the contiguous Tyrogue branch when earlier Pokédex branches interleave", () => {
  const rows = [
    target(106, { family: 236, stage: 1, parent: 236 }),
    target(107, { family: 236, stage: 1, parent: 236 }),
    target(108),
    target(235),
    target(236),
    target(237, { family: 236, stage: 1, parent: 236 }),
    target(238),
  ];
  const books = [album()];
  const layout = generateLayout(rows, books, "dex");
  assert.deepEqual(
    placedIds(layout),
    rows.map(({ id }) => id),
  );
  assert.deepEqual(layout.overflow, []);
  const branch = [...slots(layout)].filter(({ slot }) =>
    [236, 237].includes(slot.target?.species_id),
  );
  assert.deepEqual(
    branch.map(({ page, slot }) => [page.number, slot.row, slot.col]),
    [
      [1, 2, 2],
      [1, 2, 3],
    ],
  );
  assert.deepEqual(generateLayout([...rows].reverse(), books, "dex"), layout);
});

test("Ralts and Kirlia stay on the same straight row as the primary branch", () => {
  const branch = [
    target(280),
    target(281, { family: 280, stage: 1, parent: 280 }),
    target(282, { family: 280, stage: 2, parent: 281, form_id: "base", form_category: "base" }),
    target(282, { family: 280, stage: 2, parent: 281, form_id: "mega", form_category: "mega" }),
    target(475, { family: 280, stage: 2, parent: 281, form_id: "base", form_category: "base" }),
    target(475, { family: 280, stage: 2, parent: 281, form_id: "mega", form_category: "mega" }),
  ];
  const layout = generateLayout(branch, [album()]);
  assert.deepEqual(placedIds(layout), [
    "280:base",
    "281:base",
    "282:base",
    "282:mega",
    "475:base",
    "475:mega",
  ]);
  assert.deepEqual(numbers(targets(layout).slice(0, 3)), [280, 281, 282]);
  assertDense(layout);
  assert.deepEqual(layout.overflow, []);
});

test("a virtual line connects the main path of a branch without bending its side path", () => {
  const sources = [
    target(10, { group_id: "linked" }),
    target(11, { family: 10, stage: 1, parent: 10 }),
    target(12, { family: 10, stage: 1, parent: 10 }),
    target(13, { family: 10, stage: 2, parent: 12 }),
    target(20, { group_id: "linked" }),
    target(21, { family: 20, stage: 1, parent: 20 }),
  ];
  const layout = generateLayout(sources, [album("wide", { cols: 4 })], "thematic");
  assert.deepEqual(numbers(targets(layout).slice(0, 6)), [10, 11, 20, 21, 12, 13]);
  assert.deepEqual(layout.theme_warnings, []);
  assertDense(layout);
});

test("Rattata and Raticate form parallel rows with Alolan Totem after both lines", () => {
  const starters = sequence(1, 9).map((n) =>
    target(n, {
      family: 1 + 3 * Math.floor((n - 1) / 3),
      stage: (n - 1) % 3,
      parent: (n - 1) % 3 ? n - 1 : null,
    }),
  );
  const sources = [
    ...starters,
    target(19, { form_id: "alola", form_category: "regional", order: 2 }),
    target(19, { form_id: "base", form_category: "base", order: 1 }),
    target(20, { family: 19, parent: 19, stage: 1, form_id: "base", form_category: "base" }),
    target(20, { family: 19, parent: 19, stage: 1, form_id: "alola", form_category: "regional" }),
    target(20, {
      family: 19,
      parent: 19,
      stage: 1,
      form_id: "alola-totem",
      form_category: "regional",
    }),
    target(21),
  ];
  for (const mode of ["dex", "family"]) {
    const layout = generateLayout(sources, [album()], mode);
    assert.deepEqual(coordinates(layout, [19, 20]), [
      ["19:base", 2, 1, 1],
      ["20:base", 2, 1, 2],
      ["19:alola", 2, 2, 1],
      ["20:alola", 2, 2, 2],
      ["20:alola-totem", 2, 2, 3],
    ]);
    assert.deepEqual(layout.overflow, []);
  }
});

test("centered Eevee block remains one physical 3×3 page area in a larger mixed album", () => {
  const layout = generateLayout(
    [...sequence(1, 8).map((number) => target(number)), ...eeveeFamily, target(701), target(702)],
    [album("narrow", { sides: 1, rows: 2, cols: 2 }), album("large", { rows: 4, cols: 4 })],
  );
  const large = layout.albums[1];
  const pockets = large.pages[0].slots.filter(({ row, col }) => row <= 3 && col <= 3);
  assert.equal(pockets[4].target.species_id, 133);
  assert.deepEqual(
    numbers(pockets.map((pocket) => pocket.target)).toSorted((a, b) => a - b),
    [133, ...eeveelutions],
  );
  assert.deepEqual(layout.overflow, []);
  assertDense(layout);
});

test("Eevee fills the available prefix when no page has a 3×3 area", () => {
  const layout = generateLayout(eeveeFamily, [album("narrow", { rows: 4, cols: 2 })]);
  assert.deepEqual(numbers(targets(layout).slice(0, 9)), [133, ...eeveelutions]);
  assert.deepEqual(layout.overflow, []);
  assert.equal(layout.compromises.split_groups, 1);
  assertDense(layout);
});

test("Bulbasaur opens the album even when Eevee could use the only square", () => {
  const evolutions = [
    target(1, { name: "Bulbasaur" }),
    target(2, { name: "Ivysaur", family: 1, stage: 1, parent: 1 }),
    target(3, {
      name: "Venusaur",
      family: 1,
      stage: 2,
      parent: 2,
      form_id: "base",
      form_category: "base",
    }),
    target(3, {
      name: "Mega Venusaur",
      family: 1,
      stage: 2,
      parent: 2,
      form_id: "mega",
      form_category: "mega",
    }),
  ];
  const square = album("square", { sides: 1, sheet_count: 1 });
  const strip = album("strip", { rows: 1, sides: 1, sheet_count: 1 });
  for (const thematicEnabled of [false, true]) {
    const layout = generateLayout(
      [...evolutions, ...eeveeFamily],
      [square, strip],
      "family",
      thematicEnabled,
    );
    assert.deepEqual(placedIds(layout).slice(0, 4), ["1:base", "2:base", "3:base", "3:mega"]);
    assert.deepEqual(numbers(layout.overflow), [700]);
    assert.equal(layout.compromises.split_groups, 1);
    assertDense(layout);
  }

  const withRoom = generateLayout(
    [...evolutions, ...eeveeFamily, ...sequence(701, 708).map((number) => target(number))],
    [square, strip, { ...square, id: "another-square" }],
  );
  assert.deepEqual(numbers(targets(withRoom).slice(0, 3)), [1, 2, 3]);
  assert.equal(withRoom.albums[2].pages[0].slots[4].target.species_id, 133);
  assert.deepEqual(withRoom.overflow, []);
  assertDense(withRoom);
});

test("a thematic link cannot move the opening evolution off the first page", () => {
  const sources = [
    target(1, { group_id: "custom" }),
    target(2, { family: 1, stage: 1, parent: 1 }),
    target(3, { family: 1, stage: 2, parent: 2 }),
    target(50, { group_id: "custom" }),
    target(51, { family: 50, stage: 1, parent: 50 }),
  ];
  const layout = generateLayout(sources, [album()], "family", true);
  assert.deepEqual(placedIds(layout), ["1:base", "2:base", "3:base", "50:base", "51:base"]);
  assert.deepEqual(numbers(targets(layout).slice(0, 3)), [1, 2, 3]);
  assert.deepEqual(layout.theme_warnings[0].group_ids, ["custom"]);
});

test("a virtual link anchored to Gallade uses that branch instead of a different path", () => {
  const sources = [
    target(280),
    target(281, { family: 280, stage: 1, parent: 280 }),
    target(282, { family: 280, stage: 2, parent: 281 }),
    target(475, { family: 280, stage: 2, parent: 281, group_id: "blade" }),
    target(123, { group_id: "blade" }),
    target(212, { family: 123, stage: 1, parent: 123 }),
  ];
  const layout = generateLayout(sources, [album()], "thematic");
  assert.deepEqual(numbers(targets(layout).slice(0, 6)), [123, 212, 475, 280, 281, 282]);
  assert.deepEqual(layout.overflow, []);
});

test("optional Eevee forms leave Eevee and its eight evolutions in the 3×3 block", () => {
  const sources = [
    ...eeveeFamily.slice(1),
    target(133, { form_id: "gmax", form_category: "gigantamax" }),
    target(133, { form_id: "base", form_category: "base", order: 2 }),
  ];
  const layout = generateLayout(sources, [album()]);
  const first = layout.albums[0].pages[0].slots.map((pocket) => pocket.target);
  assert.equal(first[4].id, "133:base");
  assert.deepEqual(
    numbers(first).filter((number) => number !== 133),
    eeveelutions,
  );
  assert.ok(placedIds(layout).includes("133:gmax"));
});

test("a branch keeps its shared stem when its first full path cannot fit this grid", () => {
  const sources = [
    target(10),
    target(11, { family: 10, stage: 1, parent: 10 }),
    target(12, { family: 10, stage: 1, parent: 10 }),
    target(13, { family: 10, stage: 2, parent: 11 }),
    target(14, { family: 10, stage: 3, parent: 13 }),
    target(15),
  ];
  const layout = generateLayout(sources, [album("single lines", { rows: 1, cols: 3, sides: 1 })]);
  assert.deepEqual(numbers(targets(layout)), [10, 12, 15, 11, 13, 14]);
  assert.deepEqual(layout.overflow, []);
  assertDense(layout);
});

test("a selected virtual link reunites different straight paths from the same natural family", () => {
  const sources = [
    target(280),
    target(281, { family: 280, stage: 1, parent: 280 }),
    target(282, { family: 280, stage: 2, parent: 281, group_id: "ralts-pair" }),
    target(475, { family: 280, stage: 2, parent: 281, group_id: "ralts-pair" }),
  ];
  const books = [album("wide", { cols: 4 })];
  const family = generateLayout(sources, books, "family");
  assert.deepEqual(numbers(targets(family).slice(0, 4)), [280, 281, 282, 475]);
  const thematic = generateLayout(sources, books, "thematic");
  assert.deepEqual(numbers(targets(thematic).slice(0, 4)), [280, 281, 282, 475]);
  assert.deepEqual(thematic.theme_warnings, []);
  assertDense(thematic);
  const tooNarrow = generateLayout(
    sources,
    [album("single lines", { rows: 1, cols: 3, sides: 1 })],
    "thematic",
  );
  assert.deepEqual(numbers(targets(tooNarrow).slice(0, 4)), [280, 281, 282, 475]);
  assert.deepEqual(
    tooNarrow.theme_warnings.map(({ group_ids }) => group_ids),
    [["ralts-pair"]],
  );
  assertDense(tooNarrow);
});

test("inactive virtual links do not change filler order in a different mode or after exclusion", () => {
  const books = [album()];
  const standalone = [target(243), target(384)];
  const linked = standalone.map((item) => ({ ...item, group_id: "temporary-theme" }));
  const linkedAt = (mode, list) =>
    numbers(targets(generateLayout([...regionalFoxes(), ...list], books, mode)));
  assert.deepEqual(linkedAt("family", linked), linkedAt("family", standalone));
  const layout = generateLayout([...regionalFoxes(), ...linked], books, "thematic");
  assert.deepEqual(coordinates(layout, [243, 384]), [
    ["243:base", 1, 1, 3],
    ["384:base", 1, 2, 3],
  ]);
  assert.deepEqual(layout.theme_warnings, []);
  assertDense(layout);
  assert.deepEqual(
    linkedAt("thematic", linked.slice(0, 1)),
    linkedAt("thematic", standalone.slice(0, 1)),
  );
  assert.deepEqual(linkedAt("dex", linked), linkedAt("dex", standalone));
});

test("disjoint themes on different physical branches do not force one oversized virtual line", () => {
  const sources = [
    target(50, { group_id: "front" }),
    target(51, { family: 50, stage: 1, parent: 50 }),
    target(280, { group_id: "front" }),
    target(281, { family: 280, stage: 1, parent: 280 }),
    target(282, { family: 280, stage: 2, parent: 281 }),
    target(475, { family: 280, stage: 2, parent: 281, group_id: "side" }),
    target(384, { group_id: "side" }),
  ];
  const layout = generateLayout(sources, [album("wide", { cols: 5 })], "thematic");
  assert.deepEqual(numbers(targets(layout).slice(0, 7)), [50, 51, 280, 281, 282, 475, 384]);
  assert.deepEqual(layout.theme_warnings, []);
  assertDense(layout);
  assert.deepEqual(layout.overflow, []);
});
