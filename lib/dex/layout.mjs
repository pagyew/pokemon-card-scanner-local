const modes = ["family", "dex", "thematic"];
const range = (n) => Array.from({ length: n }, (_, i) => i);
const dex = (target) => Number(target.dex_number ?? target.species_id ?? 0);
const parent = (target) => target.parent_id ?? target.parent ?? null;
const textCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const dexCompare = (a, b) =>
  dex(a) - dex(b) ||
  Number(a.order ?? 0) - Number(b.order ?? 0) ||
  textCompare(a.form_id ?? a.form ?? "", b.form_id ?? b.form ?? "") ||
  textCompare(String(a.id ?? a.species_id), String(b.id ?? b.species_id));

export function normalizeAlbums(albums) {
  const seen = new Set();
  return albums.map((album, index) => {
    const number = index + 1;
    if (!album || typeof album !== "object" || Array.isArray(album)) {
      throw new Error(`Альбом ${number} должен содержать настройки.`);
    }
    const id = String(album.id || `album-${number}`);
    if (seen.has(id)) throw new Error(`Повторяется идентификатор альбома ${id}.`);
    seen.add(id);
    const result = { id, name: String(album.name || "").trim() || `Альбом ${number}` };
    for (const [field, fallback, max] of [
      ["sheet_count", 20, 200],
      ["sides", 2, 2],
      ["rows", 3, 10],
      ["cols", 3, 10],
    ]) {
      const value = Object.hasOwn(album, field) ? album[field] : fallback;
      if (!Number.isInteger(value) || value < 1 || value > max) {
        throw new Error(`${field} должен быть целым числом от 1 до ${max}.`);
      }
      result[field] = value;
    }
    return result;
  });
}

export function evolutionFamilies(targets, mode) {
  const byFamily = new Map();
  for (const target of targets) {
    const family = String(target.family_id ?? target.family ?? dex(target));
    if (!byFamily.has(family)) byFamily.set(family, []);
    byFamily.get(family).push(target);
  }
  const families = [...byFamily.values()];
  for (const family of families)
    family.sort((a, b) => Number(a.stage ?? 0) - Number(b.stage ?? 0) || dexCompare(a, b));
  families.sort((a, b) => dexCompare(a[0], b[0]));
  if (mode === "family") return families;

  // Families shared by more than one group connect those groups. Keep each
  // family intact and in National Dex order within the resulting cluster.
  const parents = range(families.length);
  const root = (index) => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const firstInTheme = new Map();
  for (const [index, family] of families.entries()) {
    for (const target of family) {
      for (const theme of target.group_ids?.length ? target.group_ids : [target.group_id]) {
        if (!theme) continue;
        if (!firstInTheme.has(theme)) firstInTheme.set(theme, index);
        const first = root(firstInTheme.get(theme));
        const current = root(index);
        parents[Math.max(first, current)] = Math.min(first, current);
      }
    }
  }
  const clusters = new Map();
  for (const [index, family] of families.entries()) {
    const key = root(index);
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(family);
  }
  return [...clusters.values()].flat();
}

function preparePages(config) {
  const { rows, cols, sides, sheet_count: sheets } = config;
  const pages = range(sides * sheets).map((index) => ({
    number: index + 1,
    sheet: Math.floor(index / sides) + 1,
    side: sides === 1 ? "single" : index % 2 ? "left" : "right",
    rows,
    cols,
    slots: range(rows * cols).map((i) => ({
      row: Math.floor(i / cols) + 1,
      col: (i % cols) + 1,
      target: null,
    })),
  }));
  const spreads =
    sides === 1
      ? pages.map((page) => [page])
      : [
          [pages[0]],
          ...range(sheets - 1).map((i) => pages.slice(2 * i + 1, 2 * i + 3)),
          [pages.at(-1)],
        ];
  return {
    album: {
      ...config,
      pages,
      spreads: spreads.map((spread, i) => ({ index: i + 1, pages: spread.map((p) => p.number) })),
    },
    spreads,
  };
}

class Spread {
  constructor(pages) {
    this.rows = pages[0].rows;
    this.pageCols = pages[0].cols;
    this.cols = this.pageCols * pages.length;
    this.pageSize = this.pageCols * this.rows;
    this.slots = pages.flatMap((page) => page.slots);
  }
  coordinates(index) {
    const pocket = index % this.pageSize;
    return [
      Math.floor(index / this.pageSize) * this.pageCols + (pocket % this.pageCols),
      Math.floor(pocket / this.pageCols),
    ];
  }
  index(x, y) {
    return Math.floor(x / this.pageCols) * this.pageSize + y * this.pageCols + (x % this.pageCols);
  }
}

const straight = (family) => family.slice(1).every((child, i) => parent(child) === dex(family[i]));

function tree(family) {
  const first = new Map();
  const roots = [];
  const children = family.map(() => []);
  for (const [index, target] of family.entries()) {
    if (!first.has(dex(target))) first.set(dex(target), index);
    const ancestor = first.get(parent(target));
    if (ancestor < index) children[ancestor].push(index);
    else roots.push(index);
  }
  return { roots, children };
}

function treePattern(family) {
  const { roots, children } = tree(family);
  const coordinates = [];
  function visit(node, head, depth) {
    let tail = head;
    for (const child of children[node]) tail = visit(child, tail, depth + 1);
    tail = Math.max(head + 1, tail);
    coordinates[node] = [Math.floor((head + tail - 1) / 2), depth];
    return tail;
  }
  let tail = 0;
  for (const root of roots) tail = visit(root, tail, 0);
  return coordinates;
}

function placement(spread, family, first = 0, occupied = true) {
  const size = family.length;
  if (size > spread.slots.length) return null;
  let patterns;
  let anchorStep = 1;
  if (size === 9 && dex(family[0]) === 133 && spread.rows === 3 && spread.pageCols === 3) {
    // All eight Eeveelutions surround Eevee on one physical page.
    patterns = [
      [
        [1, 1],
        ...range(9)
          .filter((i) => i !== 4)
          .map((i) => [i % 3, Math.floor(i / 3)]),
      ],
    ];
    anchorStep = spread.pageSize;
  } else if (size === 1) patterns = [[[0, 0]]];
  else if (straight(family))
    patterns = [range(size).map((i) => [i, 0]), range(size).map((i) => [0, i])];
  else if (family.every((target) => dex(target) === dex(family[0]))) {
    const max = Math.min(size, spread.cols);
    patterns = range(max)
      .map((i) => max - i)
      .map((width) => range(size).map((i) => [i % width, Math.floor(i / width)]));
  } else if (family.slice(1).every((child) => parent(child) === dex(family[0]))) {
    const max = Math.min(size - 1, spread.cols);
    patterns = range(max)
      .map((i) => max - i)
      .map((width) => [
        [Math.floor((width - 1) / 2), 0],
        ...range(size - 1).map((i) => [i % width, 1 + Math.floor(i / width)]),
      ]);
  } else patterns = [treePattern(family)];
  for (
    let anchor = Math.ceil(first / anchorStep) * anchorStep;
    anchor < spread.slots.length;
    anchor += anchorStep
  ) {
    const [col, row] = spread.coordinates(anchor);
    for (const pattern of patterns) {
      if (pattern.some(([x, y]) => col + x >= spread.cols || row + y >= spread.rows)) continue;
      const indices = pattern.map(([x, y]) => spread.index(col + x, row + y));
      if (!occupied || indices.every((index) => spread.slots[index].target === null))
        return indices;
    }
  }
  return null;
}
function branches(family) {
  const { roots, children } = tree(family);
  const paths = [];
  function walk(node, path) {
    path.push(family[node]);
    const [main, ...other] = children[node];
    if (main == null) paths.push(path);
    else {
      walk(main, path);
      for (const branch of other) walk(branch, []);
    }
  }
  for (const root of roots) walk(root, []);
  return paths;
}

function placeGrouped(spreads, families) {
  const canvases = spreads.map((spread) => new Spread(spread));
  let canvasIndex = 0;
  let floor = 0;
  let holeIndex = 0;
  const holes = [];
  const overflow = [];
  function find(family) {
    for (let i = canvasIndex; i < canvases.length; i++) {
      const canvas = canvases[i];
      const earliest = i === canvasIndex ? floor : 0;
      const indices = placement(canvas, family, earliest);
      if (!indices) continue;
      for (let skipped = canvasIndex; skipped < i; skipped++) {
        const start = skipped === canvasIndex ? floor : 0;
        holes.push(...canvases[skipped].slots.slice(start).filter((slot) => !slot.target));
      }
      indices.forEach((position, index) => {
        canvas.slots[position].target = family[index];
      });
      const start = Math.min(...indices);
      holes.push(...canvas.slots.slice(earliest, start).filter((slot) => !slot.target));
      canvasIndex = i;
      floor = start + 1;
      return true;
    }
    return false;
  }
  for (const family of families) {
    const first = family[0];
    const filler =
      family.length === 1 &&
      parent(first) === null &&
      !first.stage &&
      (Number(first.family_species_count) || 1) === 1 &&
      !first.group_id &&
      !first.group_ids?.length;
    if (filler && holeIndex < holes.length) {
      holes[holeIndex++].target = first;
      continue;
    }
    if (find(family)) continue;
    if (
      straight(family) ||
      canvases.slice(canvasIndex).some((canvas) => placement(canvas, family, 0, false))
    ) {
      overflow.push(...family);
      continue;
    }
    const paths = family.every((target) => dex(target) === dex(first))
      ? family.map((t) => [t])
      : branches(family);
    for (const path of paths) if (!find(path)) overflow.push(...path);
  }
  return overflow;
}

export function* slots(layout) {
  for (const album of layout.albums) {
    for (const page of album.pages) {
      for (const slot of page.slots) yield { album, page, slot };
    }
  }
}

export function generateLayout(targets, configs, mode = "family") {
  if (!modes.includes(mode)) throw new Error("Неизвестный режим раскладки.");
  const ordered = [...targets].sort(dexCompare);
  if (new Set(ordered.map((target) => target.id)).size !== ordered.length) {
    throw new Error("Цели альбома должны иметь уникальные идентификаторы.");
  }
  const prepared = normalizeAlbums(configs).map(preparePages);
  const albums = prepared.map((item) => item.album);
  const capacity = albums.reduce(
    (sum, album) => sum + album.pages.length * album.rows * album.cols,
    0,
  );
  let overflow;
  if (mode === "dex") {
    let index = 0;
    for (const { slot } of slots({ albums })) {
      if (index >= ordered.length) break;
      slot.target = ordered[index++];
    }
    overflow = ordered.slice(index);
  } else
    overflow = placeGrouped(
      prepared.flatMap((item) => item.spreads),
      evolutionFamilies(ordered, mode),
    );
  return {
    mode,
    albums,
    overflow,
    counts: { targets: ordered.length, placed: ordered.length - overflow.length, capacity },
  };
}
