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
});

test("Vulpix and Ninetales keep ordinary and Alolan forms adjacent on one reserved spread row", () => {
  const sources = [...regionalFoxes(), ...[39, 40, 41, 42].map((number) => target(number))];
  const layout = generateLayout(sources.reverse(), [album()]);
  const row = rowAcross(layout);
  assert.deepEqual(
    row.map((slot) => slot.target?.id ?? null),
    ["37:base", "37:alola", "38:base", "38:alola", null, null],
  );
  assert.deepEqual(
    row.map((slot) => Boolean(slot.reserved)),
    [false, false, false, false, true, true],
  );
  assert.equal(layout.reserved, 2);
  assert.equal(layout.counts.capacity, 36);
  assert.equal(layout.counts.placed, 8);
  assert.deepEqual(layout.overflow, []);
});

test("a chain stays whole when physically impossible or when its only line is occupied", () => {
  const narrow = [album("narrow", { sides: 1, rows: 1, cols: 2 })];
  const sources = [...regionalFoxes(), target(39)];
  const tooShort = generateLayout(sources, narrow);
  assert.deepEqual(placedIds(tooShort), ["39:base"]);
  assert.deepEqual(
    tooShort.overflow.map((item) => item.id),
    ["37:base", "37:alola", "38:base", "38:alola"],
  );
  assert.ok(
    tooShort.overflow.every(
      (item) => item.overflow_reason === "line_geometry" && item.overflow_group_size === 4,
    ),
  );

  const occupied = generateLayout(
    [target(1), ...sources],
    [album("one-row", { sides: 1, sheet_count: 1, rows: 1, cols: 4 })],
  );
  assert.deepEqual(placedIds(occupied), ["1:base", "39:base"]);
  assert.ok(occupied.overflow.every((item) => item.overflow_reason === "line_space"));
});

test("a tall album leaves the facing page free when the same four cards fit one column", () => {
  const sources = [...sequence(1, 8).map((number) => target(number)), ...regionalFoxes()];
  const layout = generateLayout(sources, [album("tall", { rows: 4, cols: 2 })]);
  const line = [...slots(layout)].filter(({ slot }) => [37, 38].includes(slot.target?.species_id));
  assert.deepEqual(
    line.map(({ page, slot }) => [slot.target.id, page.number, slot.row, slot.col]),
    [
      ["37:base", 2, 1, 1],
      ["37:alola", 2, 2, 1],
      ["38:base", 2, 3, 1],
      ["38:alola", 2, 4, 1],
    ],
  );
  assert.equal(layout.reserved, 0);
});

test("ordinary and regional forms stay in one stage block even in a real branch", () => {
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
    target(863, { family: 52, stage: 1, parent: 52 }),
  ];
  const layout = generateLayout(sources, [album()]);
  assert.deepEqual(
    rowAcross(layout).map((slot) => slot.target?.id),
    ["52:base", "52:alola", "52:galar", "52:gmax", "53:base", "53:alola"],
  );
  assert.equal(rowAcross(layout, [2, 3], 2)[0].target.id, "863:base");
  assert.deepEqual(layout.overflow, []);
});

test("a filtered evolution species does not fill earlier holes as a singleton", () => {
  const sources = [...regionalFoxes(), target(41, { family_species_count: 2 }), target(42)];
  const layout = generateLayout(sources, [album()]);
  assert.equal(layout.albums[0].pages[0].slots[0].target.id, "42:base");
  const filtered = [...slots(layout)].find(({ slot }) => slot.target?.id === "41:base");
  assert.equal(filtered.page.number, 2);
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
  assert.deepEqual(numbers(rowAcross(layout).map((slot) => slot.target)), [
    50,
    51,
    960,
    961,
    null,
    null,
  ]);
  assert.equal(layout.reserved, 2);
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
  assert.deepEqual(numbers(rowAcross(albumLayout).map((slot) => slot.target)), [
    50,
    51,
    151,
    960,
    961,
    null,
  ]);
  assert.equal(albumLayout.reserved, 1);
  assert.deepEqual(albumLayout.overflow, []);
});

test("an overlong virtual line goes to explicit overflow without using a bent assignment", () => {
  const sources = [
    target(50, { group_id: "eels" }),
    target(51, { family: 50, stage: 1, parent: 50 }),
    target(52),
    target(960, { group_id: "eels" }),
    target(961, { family: 960, stage: 1, parent: 960 }),
  ];
  const books = [album("small", { sides: 1, sheet_count: 3, rows: 1, cols: 2 })];
  const layout = generateLayout(sources, books, "thematic");
  assert.deepEqual(placedIds(layout), ["52:base"]);
  assert.deepEqual(numbers(layout.overflow), [50, 51, 960, 961]);
  assert.ok(
    layout.overflow.every(
      (item) => item.overflow_reason === "line_geometry" && item.overflow_group_size === 4,
    ),
  );
  assert.deepEqual(placedIds(generateLayout(sources, books, "family")), [
    "50:base",
    "51:base",
    "52:base",
    "960:base",
    "961:base",
  ]);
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

test("links, reserve and geometry reasons persist when the Pokédex profile is edited", async (t) => {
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
    card_ids: [],
    forms: [
      { id: "base", name: species.name, order: 1, category: "base" },
      { id: "alola", name: `${species.name} (Alola)`, order: 2, category: "regional" },
    ],
    form_cards: {},
  }));
  const starter = [
    { species_id: 1, name: "Bulbasaur", stage: 0, parent: null },
    { species_id: 2, name: "Ivysaur", stage: 1, parent: 1 },
    { species_id: 3, name: "Venusaur", stage: 2, parent: 2 },
  ].map((species) => ({
    ...species,
    dex_number: species.species_id,
    family: 1,
    card_ids: [],
    forms: [],
    form_cards: {},
  }));
  writeFileSync(join(dataDir, "dex.json"), JSON.stringify({ species: [...starter, ...foxes] }));
  const ctx = { dataDir, store, copies: () => store.all(), card: () => null };
  const settings = { known_cards_only: false, form_mode: "forms", excluded_species: [2] };
  await handleDex("/api/pokedex", { settings }, ctx);

  const first = { albums: [album("narrow", { sides: 1, rows: 1, cols: 2 })] };
  const preview = await handleDex("/api/binder/preview", first, ctx);
  assert.deepEqual(placedIds(preview.layout), ["species:1", "species:3"]);
  assert.ok(preview.layout.overflow.every((target) => target.overflow_reason === "line_geometry"));
  await handleDex("/api/binder/save", { ...first, preview_key: preview.preview_key }, ctx);
  const savedNarrow = await handleDex("/api/binder", null, ctx);
  assert.deepEqual(savedNarrow.layout.overflow, preview.layout.overflow);

  const wide = { albums: [album()] };
  const second = await handleDex("/api/binder/preview", wide, ctx);
  await handleDex("/api/binder/save", { ...wide, preview_key: second.preview_key }, ctx);
  await handleDex("/api/pokedex", { settings: { ...settings, excluded_species: [2, 37] } }, ctx);
  const saved = await handleDex("/api/binder", null, ctx);
  assert.deepEqual(
    rowAcross(saved.layout).map((slot) => slot.target?.id ?? null),
    ["form:37:base", "form:37:alola", "form:38:base", "form:38:alola", null, null],
  );
  assert.equal(saved.layout.reserved, 2);
  assert.deepEqual(
    rowAcross(saved.layout)
      .slice(-2)
      .map((slot) => slot.reserved),
    [true, true],
  );
});

test("National order moves the entire line to the next row and keeps numbers increasing", () => {
  const rows = [
    target(1),
    target(2),
    target(3),
    target(4, { family: 3, stage: 1, parent: 3 }),
    target(5, { family: 3, stage: 2, parent: 4 }),
    target(6),
  ];
  const layout = generateLayout(rows, [album()], "dex");
  assert.deepEqual(numbers(targets(layout).slice(0, 7)), [1, 2, null, 3, 4, 5, 6]);
});
test("National order explains incompatible interleaved relatives and still places unrelated species", () => {
  const rows = [
    target(41),
    target(42, { family: 41, stage: 1, parent: 41 }),
    target(43),
    target(169, { family: 41, stage: 2, parent: 42 }),
  ];
  const layout = generateLayout(rows, [album()], "dex");
  assert.deepEqual(placedIds(layout), ["43:base"]);
  assert.deepEqual(numbers(layout.overflow), [41, 42, 169]);
  assert.ok(layout.overflow.every((row) => row.overflow_reason === "dex_order_conflict"));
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
  assert.deepEqual(
    rowAcross(layout).map((slot) => slot.target?.id),
    ["280:base", "281:base", "282:base", "282:mega", undefined, undefined],
  );
  assert.ok(
    rowAcross(layout)
      .slice(4)
      .every((slot) => slot.reserved),
  );
  assert.deepEqual(
    rowAcross(layout, [2, 3], 2)
      .slice(0, 2)
      .map((slot) => slot.target?.id),
    ["475:base", "475:mega"],
  );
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
  const layout = generateLayout(sources, [album()], "thematic");
  assert.deepEqual(numbers(rowAcross(layout).map((slot) => slot.target)), [
    10,
    11,
    20,
    21,
    null,
    null,
  ]);
  assert.ok(
    rowAcross(layout)
      .slice(4)
      .every((slot) => slot.reserved),
  );
  assert.deepEqual(
    numbers(
      rowAcross(layout, [2, 3], 2)
        .slice(0, 2)
        .map((slot) => slot.target),
    ),
    [12, 13],
  );
});

test("strict National order keeps regional variants directly after their base before special forms", () => {
  const sources = [
    target(19, { form_id: "totem", form_category: "battle", order: 0 }),
    target(19, { form_id: "alola", form_category: "regional", order: 2 }),
    target(19, { form_id: "base", form_category: "base", order: 1 }),
    target(20, { family: 19, parent: 19, stage: 1, form_id: "base", form_category: "base" }),
    target(20, { family: 19, parent: 19, stage: 1, form_id: "alola", form_category: "regional" }),
    target(21),
  ];
  const layout = generateLayout(sources, [album()], "dex");
  assert.deepEqual(placedIds(layout), [
    "19:base",
    "19:alola",
    "19:totem",
    "20:base",
    "20:alola",
    "21:base",
  ]);
  assert.deepEqual(
    rowAcross(layout).map((slot) => slot.target?.id),
    ["19:base", "19:alola", "19:totem", "20:base", "20:alola", undefined],
  );
  assert.equal(rowAcross(layout)[5].reserved, true);
});

test("centered Eevee block remains one physical 3×3 page area in a larger mixed album", () => {
  const layout = generateLayout(eeveeFamily, [
    album("narrow", { sides: 1, rows: 2, cols: 2 }),
    album("large", { rows: 4, cols: 4 }),
  ]);
  const large = layout.albums[1];
  const pockets = large.pages[0].slots.filter(({ row, col }) => row <= 3 && col <= 3);
  assert.equal(pockets[4].target.species_id, 133);
  assert.deepEqual(
    numbers(pockets.map((pocket) => pocket.target)).toSorted((a, b) => a - b),
    [133, ...eeveelutions],
  );
  assert.deepEqual(layout.overflow, []);
});

test("Eevee uses the only square when an earlier line fits another album", () => {
  const evolutions = [
    target(1, { name: "Bulbasaur" }),
    target(2, { name: "Ivysaur", family: 1, stage: 1, parent: 1 }),
    target(3, { name: "Venusaur", family: 1, stage: 2, parent: 2 }),
  ];
  const square = album("square", { sides: 1, sheet_count: 1 });
  const strip = album("strip", { rows: 1, sides: 1, sheet_count: 1 });
  for (const mode of ["family", "thematic"]) {
    const layout = generateLayout([...evolutions, ...eeveeFamily], [square, strip], mode);
    const [[first], [second]] = layout.albums.map(({ pages }) => pages);
    assert.equal(first.slots[4].target.species_id, 133);
    assert.deepEqual(
      numbers(first.slots.map(({ target }) => target)),
      [134, 135, 136, 196, 133, 197, 470, 471, 700],
    );
    assert.deepEqual(numbers(second.slots.map(({ target }) => target)), [1, 2, 3]);
    assert.deepEqual(layout.overflow, []);
  }
  const full = generateLayout([...evolutions, ...eeveeFamily], [square], "family");
  assert.deepEqual(numbers(targets(full).slice(0, 3)), [1, 2, 3]);
  assert.deepEqual(numbers(full.overflow), [133, ...eeveelutions]);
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
  ];
  const layout = generateLayout(sources, [album("single lines", { rows: 1, cols: 3, sides: 1 })]);
  assert.deepEqual(numbers(targets(layout)), [10, 12, null, 11, 13, 14]);
  assert.deepEqual(layout.overflow, []);
});

test("a selected virtual link reunites different straight paths from the same natural family", () => {
  const sources = [
    target(280),
    target(281, { family: 280, stage: 1, parent: 280 }),
    target(282, { family: 280, stage: 2, parent: 281, group_id: "ralts-pair" }),
    target(475, { family: 280, stage: 2, parent: 281, group_id: "ralts-pair" }),
  ];
  const books = [album()];
  const family = generateLayout(sources, books, "family");
  assert.deepEqual(numbers(targets(family).slice(0, 4)), [280, 281, 282, 475]);
  const thematic = generateLayout(sources, books, "thematic");
  assert.deepEqual(numbers(rowAcross(thematic).map((slot) => slot.target)), [
    280,
    281,
    282,
    475,
    null,
    null,
  ]);
  assert.ok(
    rowAcross(thematic)
      .slice(4)
      .every((slot) => slot.reserved),
  );
  const tooNarrow = generateLayout(
    sources,
    [album("single lines", { rows: 1, cols: 3, sides: 1 })],
    "thematic",
  );
  assert.deepEqual(numbers(tooNarrow.overflow), [280, 281, 282, 475]);
  assert.ok(tooNarrow.overflow.every((target) => target.overflow_reason === "line_geometry"));
});

test("inactive virtual links do not change filler order in a different mode or after exclusion", () => {
  const books = [album()];
  const standalone = [target(243), target(384)];
  const linked = standalone.map((item) => ({ ...item, group_id: "temporary-theme" }));
  const linkedAt = (mode, list) =>
    numbers(targets(generateLayout([...regionalFoxes(), ...list], books, mode)));
  assert.deepEqual(linkedAt("family", linked), linkedAt("family", standalone));
  assert.notDeepEqual(linkedAt("thematic", linked), linkedAt("thematic", standalone));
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
  const layout = generateLayout(sources, [album()], "thematic");
  assert.deepEqual(numbers(rowAcross(layout).map((slot) => slot.target)), [
    50,
    51,
    280,
    281,
    282,
    null,
  ]);
  assert.equal(rowAcross(layout)[5].reserved, true);
  assert.deepEqual(
    numbers(
      rowAcross(layout, [2, 3], 2)
        .slice(0, 2)
        .map((slot) => slot.target),
    ),
    [475, 384],
  );
  assert.deepEqual(layout.overflow, []);
});
