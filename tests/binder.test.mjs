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
  ];
  const layout = generateLayout(sources, [album()]);
  assert.deepEqual(numbers(targets(layout).slice(0, 9)), [1, 2, 5, 6, 3, null, null, 4, null]);
});

test("a horizontal evolution crosses the interior gutter in the same row", () => {
  const sources = [
    ...sequence(1, 11).map((number) => target(number)),
    target(12),
    target(13, { family: 12, stage: 1, parent: 12 }),
    target(14, { family: 12, stage: 2, parent: 13 }),
  ];
  const layout = generateLayout(sources, [album()]);
  const placement = [...slots(layout)].filter(({ slot }) =>
    [12, 13, 14].includes(slot.target?.species_id),
  );
  assert.deepEqual(
    placement.map(({ page, slot }) => [slot.target.species_id, page.number, slot.row, slot.col]),
    [
      [12, 2, 1, 3],
      [13, 3, 1, 1],
      [14, 3, 1, 2],
    ],
  );
});

test("a filtered evolution species does not fill earlier holes as a singleton", () => {
  const sources = [
    target(2),
    ...[3, 4, 5].map((number) => target(number, { family: 2, stage: 1, parent: 2 })),
    target(6, { family_species_count: 2 }),
    target(7),
  ];
  const layout = generateLayout(sources, [album()]);
  assert.deepEqual(numbers(targets(layout).slice(0, 9)), [7, 2, 6, 3, 4, 5, null, null, null]);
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
  const books = [album()];
  assert.deepEqual(placedIds(generateLayout(sources, books, "family")), [
    "50:base",
    "51:base",
    "52:base",
    "960:base",
    "961:base",
  ]);
  const layout = generateLayout(sources, books, "thematic");
  const firstPage = numbers(targets(layout).slice(0, 9));
  assert.deepEqual(firstPage.slice(0, 3), [50, 51, 960]);
  assert.equal(firstPage[5], 961);
  assert.deepEqual(generateLayout(sources.reverse(), books, "thematic"), layout);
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
  const albumLayout = generateLayout(sources, [album()], "thematic");
  assert.deepEqual(numbers(targets(albumLayout).slice(0, 3)), [50, 51, 151]);
  assert.deepEqual(albumLayout.overflow, []);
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
    },
    {
      printing_id: "japanese/fixture/025",
      language: "ja",
      painting_id: "pikachu-preferred",
      name: "Pikachu",
    },
    {
      printing_id: "english/fixture/026",
      language: "en",
      painting_id: "pikachu-alternative",
      name: "Pikachu",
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
          card_ids: [],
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
});
