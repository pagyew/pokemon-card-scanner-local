import { defaultFormat, formatLimits } from "./album-format.mjs";

const modes = ["family", "dex", "thematic"];
const range = (n) => Array.from({ length: n }, (_, i) => i);
const dex = (target) => Number(target.dex_number ?? target.species_id ?? 0);
const parent = (target) => target.parent_id ?? target.parent ?? null;
const layoutParent = (target) =>
  target.layout_parent_id === undefined ? parent(target) : target.layout_parent_id;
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
    for (const [field, max] of Object.entries(formatLimits)) {
      const fallback = defaultFormat[field];
      const value = Object.hasOwn(album, field) ? album[field] : fallback;
      if (!Number.isInteger(value) || value < 1 || value > max) {
        throw new Error(`${field} должен быть целым числом от 1 до ${max}.`);
      }
      result[field] = value;
    }
    return result;
  });
}

function speciesFamilies(targets, compare) {
  const byFamily = new Map();
  for (const target of targets) {
    const family = String(target.family_id ?? target.family ?? dex(target));
    if (!byFamily.has(family)) byFamily.set(family, []);
    byFamily.get(family).push(target);
  }
  const families = [...byFamily.values()];
  for (const family of families)
    family.sort((a, b) => Number(a.stage ?? 0) - Number(b.stage ?? 0) || compare(a, b));
  return families.sort((a, b) => dexCompare(a[0], b[0]));
}

const themeIds = (target) =>
  target.group_ids?.length ? target.group_ids : target.group_id ? [target.group_id] : [];

function thematicClusters(items, members = (item) => item) {
  // More than one selected group may share an item. Every item stays intact
  // inside the resulting connected component.
  const parents = range(items.length);
  const root = (index) => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const firstInTheme = new Map();
  for (const [index, item] of items.entries()) {
    for (const target of members(item)) {
      for (const theme of themeIds(target)) {
        if (!theme) continue;
        if (!firstInTheme.has(theme)) firstInTheme.set(theme, index);
        const first = root(firstInTheme.get(theme));
        const current = root(index);
        parents[Math.max(first, current)] = Math.min(first, current);
      }
    }
  }
  const clusters = new Map();
  for (const [index, item] of items.entries()) {
    const key = root(index);
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(item);
  }
  return [...clusters.values()];
}

export function evolutionFamilies(targets, mode) {
  const families = speciesFamilies(targets, dexCompare);
  return mode === "family" ? families : thematicClusters(families).flat();
}

const formPriority = (target) =>
  !target.form_id || target.form_category === "base"
    ? 0
    : target.form_category === "regional"
      ? 1
      : 2;
const layoutCompare = (a, b) =>
  dex(a) - dex(b) || formPriority(a) - formPriority(b) || dexCompare(a, b);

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

const free = (slot) => slot.target === null && !slot.reserved;
const sameSpecies = (family) => family.every((target) => dex(target) === dex(family[0]));
const straight = (family) =>
  family.slice(1).every((target, i) => {
    const previous = dex(family[i]);
    return dex(target) === previous || layoutParent(target) === previous;
  });

function tree(family) {
  const nodes = new Map();
  for (const target of family) {
    const key = dex(target);
    if (!nodes.has(key)) nodes.set(key, { targets: [], children: [] });
    nodes.get(key).targets.push(target);
  }
  const roots = [];
  for (const [key, node] of nodes) {
    const ancestorId = layoutParent(node.targets[0]);
    const ancestor = nodes.get(ancestorId);
    if (ancestor && ancestorId !== key && ancestor.targets[0].stage < node.targets[0].stage)
      ancestor.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function patternsFor(spread, { targets: family, kind }) {
  const size = family.length;
  if (kind === "line") {
    const horizontal = range(size).map((i) => [i, 0]);
    const vertical = range(size).map((i) => [0, i]);
    return size > spread.pageCols && size <= spread.rows
      ? [vertical, horizontal]
      : [horizontal, vertical];
  }
  if (kind === "variants") {
    const max = Math.min(size, spread.cols);
    return range(max)
      .map((i) => max - i)
      .map((width) => range(size).map((i) => [i % width, Math.floor(i / width)]));
  }
  return [
    [
      [1, 1],
      ...range(9)
        .filter((i) => i !== 4)
        .map((i) => [i % 3, Math.floor(i / 3)]),
    ],
  ];
}

function placement(spread, unit, first = 0, occupied = true, byEnd = false) {
  const { targets: family, kind } = unit;
  if (family.length > spread.slots.length) return null;
  const patterns = patternsFor(spread, unit);
  let best = null;
  let bestEnd = Infinity;
  for (let anchor = first; anchor < Math.min(spread.slots.length, bestEnd); anchor++) {
    const [col, row] = spread.coordinates(anchor);
    if (kind === "eevee" && (col % spread.pageCols) + 3 > spread.pageCols) continue;
    for (const pattern of patterns) {
      const covered = new Map();
      const indices = [];
      for (const [x, y] of pattern) {
        const c = col + x,
          r = row + y;
        if (c >= spread.cols || r >= spread.rows) break;
        indices.push(spread.index(c, r));
        covered.set(r, (covered.get(r) ?? 0) | (c < spread.pageCols ? 1 : 2));
      }
      if (indices.length !== family.length) continue;
      const crossing = [...covered].filter(([, sides]) => sides === 3);
      // A horizontal line may cross only as a full spread row that starts
      // on the left. Short lines still have their ordinary page/column options.
      if (kind === "line" && crossing.length && col !== 0) continue;
      const reserved = crossing.flatMap(([r]) =>
        range(spread.cols)
          .map((c) => spread.index(c, r))
          .filter((index) => !indices.includes(index)),
      );
      if (occupied && ![...indices, ...reserved].every((index) => free(spread.slots[index])))
        continue;
      const destination = { indices, reserved };
      if (!byEnd) return destination;
      const end = Math.max(...indices);
      if (end < bestEnd) {
        bestEnd = end;
        best = destination;
      }
    }
  }
  return best;
}

function branches(roots, longestLine, fitsOrder) {
  const paths = [];
  const minimum = new Map();
  function shortestPath(node) {
    if (!minimum.has(node)) {
      const tail = node.children.map(shortestPath);
      minimum.set(node, node.targets.length + (tail.length ? Math.min(...tail) : 0));
    }
    return minimum.get(node);
  }
  function reachesOrderedLeaf(node, path) {
    const extended = [...path, ...node.targets];
    if (extended.length > longestLine) return false;
    return node.children.length
      ? node.children.some((child) => reachesOrderedLeaf(child, extended))
      : fitsOrder(extended);
  }
  function walk(node, path) {
    path.push(...node.targets);
    if (!node.children.length) {
      paths.push(path);
      return;
    }
    const main =
      (fitsOrder ? node.children.find((child) => reachesOrderedLeaf(child, path)) : undefined) ??
      node.children.find((child) => path.length + shortestPath(child) <= longestLine) ??
      node.children[0];
    walk(main, path);
    for (const child of node.children) if (child !== main) walk(child, []);
  }
  for (const root of roots) walk(root, []);
  return paths;
}

const line = (targets) => ({ targets, kind: "line" });
function familyUnits(targets, centerEevee = false, longestLine = Infinity, fitsOrder) {
  if (targets.length === 1) return [line(targets)];
  if (sameSpecies(targets) && !targets.some((target) => target.form_category === "regional"))
    return [{ targets, kind: "variants" }];
  if (straight(targets)) return [line(targets)];
  const roots = tree(targets);
  if (
    centerEevee &&
    roots.length === 1 &&
    dex(roots[0].targets[0]) === 133 &&
    roots[0].children.length === 8 &&
    roots[0].children.every((child) => !child.children.length) &&
    !targets.some((target) => target.form_category === "regional")
  ) {
    const block = [roots[0].targets[0], ...roots[0].children.map((child) => child.targets[0])];
    const extra = targets.filter((target) => !block.includes(target));
    return [
      { targets: block, kind: "eevee" },
      ...Object.values(Object.groupBy(extra, dex)).map(line),
    ];
  }
  // The shared stem is placed once, in the first path. Every diverging path
  // starts at its own first child and keeps the remaining stages in a line.
  return branches(roots, longestLine, fitsOrder).map(line);
}

function placeGrouped(spreads, targets, mode, reserveEevee = false) {
  const canvases = spreads.map((spread) => new Spread(spread));
  const families = speciesFamilies(targets, layoutCompare);
  const centerEevee = canvases.some((canvas) => canvas.rows >= 3 && canvas.pageCols >= 3);
  const longestLine = canvases.reduce(
    (longest, canvas) => Math.max(longest, canvas.rows, canvas.cols),
    0,
  );
  const units = families.flatMap((family) => familyUnits(family, centerEevee, longestLine));
  let canvasIndex = 0;
  let floor = 0;
  let reservedEevee;
  let eeveeUnplaced = false;
  let holeIndex = 0;
  let reserved = 0;
  const holes = [];
  const overflow = [];
  const theme_warnings = [];
  function assign(canvas, destination, unit) {
    destination.indices.forEach((position, index) => {
      canvas.slots[position].target = unit.targets[index];
    });
    for (const position of destination.reserved) canvas.slots[position].reserved = true;
    reserved += destination.reserved.length;
  }

  if (reserveEevee) {
    const block = units.find(({ kind }) => kind === "eevee");
    if (block) {
      for (const canvas of canvases) {
        const destination = placement(canvas, block);
        if (!destination) continue;
        assign(canvas, destination, block);
        reservedEevee = block;
        break;
      }
    }
  }

  function find(unit) {
    for (let i = canvasIndex; i < canvases.length; i++) {
      const canvas = canvases[i];
      const earliest = i === canvasIndex ? floor : 0;
      const destination = placement(canvas, unit, earliest);
      if (!destination) continue;
      for (let skipped = canvasIndex; skipped < i; skipped++) {
        const start = skipped === canvasIndex ? floor : 0;
        holes.push(...canvases[skipped].slots.slice(start).filter(free));
      }
      assign(canvas, destination, unit);
      const start = Math.min(...destination.indices);
      holes.push(...canvas.slots.slice(earliest, start).filter(free));
      canvasIndex = i;
      floor = start + 1;
      return true;
    }
    // Prefer the normal family order, but use an earlier intact gap before
    // declaring that a linked group cannot fit. Saved layouts never enter here.
    if (unit.targets.length > 1) {
      for (const canvas of canvases.slice(0, canvasIndex + 1)) {
        const destination = placement(canvas, unit);
        if (!destination) continue;
        assign(canvas, destination, unit);
        return true;
      }
    }
    return false;
  }
  const possible = (unit) => canvases.some((canvas) => placement(canvas, unit, 0, false));
  function unplaced(unit) {
    if (unit.kind === "eevee") eeveeUnplaced = true;
    const size = unit.targets.length;
    const reason = size === 1 ? "capacity" : possible(unit) ? "line_space" : "line_geometry";
    overflow.push(
      ...unit.targets.map((target) => ({
        ...target,
        overflow_reason: reason,
        overflow_group_size: size,
      })),
    );
  }

  function place(unit) {
    if (unit === reservedEevee) return;
    const { targets: family, kind } = unit;
    const first = family[0];
    const filler =
      family.length === 1 &&
      parent(first) === null &&
      !first.stage &&
      (Number(first.family_species_count) || 1) === 1;
    while (holeIndex < holes.length && !free(holes[holeIndex])) holeIndex++;
    if (filler && holeIndex < holes.length) {
      holes[holeIndex++].target = first;
      return;
    }
    if (find(unit)) return;
    if (kind !== "variants" || possible(unit)) {
      unplaced(unit);
      return;
    }
    for (const target of family) {
      const run = line([target]);
      if (!find(run)) unplaced(run);
    }
  }

  if (mode === "thematic") {
    for (const cluster of thematicClusters(units, (unit) => unit.targets)) {
      if (cluster.length === 1) {
        place(cluster[0]);
        continue;
      }
      const linked = cluster.flatMap(({ targets }) => targets);
      if (cluster.every(({ kind }) => kind !== "eevee")) {
        place(line(linked));
        continue;
      }
      const themes = new Map();
      for (const unit of cluster) {
        for (const id of new Set(unit.targets.flatMap(themeIds)))
          themes.set(id, (themes.get(id) || 0) + 1);
      }
      const group_ids = [...themes.keys()].filter((id) => themes.get(id) > 1);
      theme_warnings.push({ group_ids, target_count: linked.length, reason: "line_geometry" });
      cluster.forEach(place);
    }
  } else units.forEach(place);
  return { overflow, reserved, theme_warnings, eeveeUnplaced };
}

// National order is the physical reading order (page, row, pocket).
// A line with interleaved National numbers cannot be both contiguous and strictly sorted.
function placeDex(spreads, ordered) {
  const canvases = spreads.map((pages) => new Spread(pages));
  const order = new Map(ordered.map((target, i) => [target.id, i]));
  const longestLine = canvases.reduce(
    (longest, canvas) => Math.max(longest, canvas.rows, canvas.cols),
    0,
  );
  const fitsOrder = (rows) => {
    let first = Infinity;
    let last = -Infinity;
    for (const { id } of rows) {
      first = Math.min(first, order.get(id));
      last = Math.max(last, order.get(id));
    }
    return last - first + 1 === rows.length;
  };
  const membership = new Map();
  for (const family of speciesFamilies(ordered, layoutCompare)) {
    for (const unit of familyUnits(family, false, longestLine, fitsOrder)) {
      if (unit.kind !== "line" || unit.targets.length < 2) continue;
      const targets = unit.targets.toSorted((a, b) => order.get(a.id) - order.get(b.id));
      const run = { targets, conflict: !fitsOrder(targets) };
      for (const row of targets) membership.set(row.id, run);
    }
  }
  let cursor = 0,
    floor = 0,
    reserved = 0;
  const overflow = [];
  for (const target of ordered) {
    const run = membership.get(target.id);
    if (run && run.targets[0] !== target) continue;
    const rows = run?.targets || [target],
      unit = line(rows);
    let reason = run?.conflict ? "dex_order_conflict" : null;
    if (!reason) {
      let placed = false;
      for (let i = cursor; i < canvases.length; i++) {
        const canvas = canvases[i],
          destination = placement(canvas, unit, i === cursor ? floor : 0, true, true);
        if (!destination) continue;
        destination.indices.forEach((index, k) => {
          canvas.slots[index].target = rows[k];
        });
        for (const index of destination.reserved) canvas.slots[index].reserved = true;
        reserved += destination.reserved.length;
        cursor = i;
        floor = Math.max(...destination.indices) + 1;
        placed = true;
        break;
      }
      if (placed) continue;
      reason =
        rows.length === 1
          ? "capacity"
          : canvases.some((c) => Math.max(c.rows, c.cols) >= rows.length)
            ? "line_space"
            : "line_geometry";
    }
    for (const row of rows)
      overflow.push({ ...row, overflow_reason: reason, overflow_group_size: rows.length });
  }
  return { overflow, reserved, theme_warnings: [] };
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
  const regionalSpecies = new Set(
    targets.filter((target) => target.form_category === "regional").map(dex),
  );
  const ordered = [...targets].sort((a, b) =>
    dex(a) === dex(b) && regionalSpecies.has(dex(a)) ? layoutCompare(a, b) : dexCompare(a, b),
  );
  if (new Set(ordered.map((target) => target.id)).size !== ordered.length) {
    throw new Error("Цели альбома должны иметь уникальные идентификаторы.");
  }
  const formats = normalizeAlbums(configs);
  let prepared = formats.map(preparePages);
  const spreads = prepared.flatMap((item) => item.spreads);
  let result = mode === "dex" ? placeDex(spreads, ordered) : placeGrouped(spreads, ordered, mode);
  if (result.eeveeUnplaced) {
    // The full Eevee family needs a square on one physical page. A flexible
    // line may have used its only square even though that line fits elsewhere.
    const retry = formats.map(preparePages);
    const candidate = placeGrouped(
      retry.flatMap((item) => item.spreads),
      ordered,
      mode,
      true,
    );
    const previousOverflow = new Set(result.overflow.map(({ id }) => id));
    if (
      !candidate.eeveeUnplaced &&
      candidate.overflow.length < result.overflow.length &&
      candidate.overflow.every(({ id }) => previousOverflow.has(id))
    ) {
      prepared = retry;
      result = candidate;
    }
  }
  const { overflow, reserved, theme_warnings } = result;
  const albums = prepared.map((item) => item.album);
  const capacity = albums.reduce(
    (sum, album) => sum + album.pages.length * album.rows * album.cols,
    0,
  );
  return {
    mode,
    albums,
    overflow,
    reserved,
    theme_warnings,
    counts: { targets: ordered.length, placed: ordered.length - overflow.length, capacity },
  };
}
