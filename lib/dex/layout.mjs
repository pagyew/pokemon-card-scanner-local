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

function thematicClusters(families) {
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

function treePattern(roots, family) {
  const coordinates = new Map();
  function visit(node, head, depth) {
    let tail = head;
    for (const child of node.children) tail = visit(child, tail, depth + 1);
    tail = Math.max(head + node.targets.length, tail);
    const start = head + Math.floor((tail - head - node.targets.length) / 2);
    node.targets.forEach((target, i) => coordinates.set(target.id, [start + i, depth]));
    return tail;
  }
  let tail = 0;
  for (const root of roots) tail = visit(root, tail, 0);
  return family.map((target) => coordinates.get(target.id));
}

function simpleBranches(root, width) {
  if (root.targets.length > width || root.children.some((node) => node.targets.length > width))
    return null;
  const start = Math.floor((width - root.targets.length) / 2);
  const pattern = root.targets.map((_, i) => [start + i, 0]);
  let x = 0,
    y = 1;
  for (const child of root.children) {
    if (x + child.targets.length > width) {
      x = 0;
      y++;
    }
    for (const _ of child.targets) pattern.push([x++, y]);
  }
  return pattern;
}

function patternsFor(spread, { targets: family, kind, roots }) {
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
  if (roots.length === 1 && roots[0].children.every((child) => child.children.length === 0)) {
    const rootSize = roots[0].targets.length;
    const max = Math.min(Math.max(rootSize, size - rootSize), spread.cols);
    return range(max)
      .map((i) => simpleBranches(roots[0], max - i))
      .filter(Boolean);
  }
  return [treePattern(roots, family)];
}

function placement(spread, unit, first = 0, occupied = true, byEnd = false) {
  const { targets: family, kind, roots } = unit;
  if (family.length > spread.slots.length) return null;
  const centeredEevee =
    kind === "branch" &&
    family.length === 9 &&
    dex(family[0]) === 133 &&
    roots.length === 1 &&
    roots[0].children.length === 8 &&
    spread.rows === 3 &&
    spread.pageCols === 3;
  const anchorStep = centeredEevee ? spread.pageSize : 1;
  const patterns = centeredEevee
    ? [
        [
          [1, 1],
          ...range(9)
            .filter((i) => i !== 4)
            .map((i) => [i % 3, Math.floor(i / 3)]),
        ],
      ]
    : patternsFor(spread, unit);
  let best = null;
  let bestEnd = Infinity;
  for (
    let anchor = Math.ceil(first / anchorStep) * anchorStep;
    anchor < Math.min(spread.slots.length, bestEnd);
    anchor += anchorStep
  ) {
    const [col, row] = spread.coordinates(anchor);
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

function branches(roots) {
  const paths = [];
  function walk(node, path) {
    path.push(...node.targets);
    const [main, ...other] = node.children;
    if (!main) paths.push(path);
    else {
      walk(main, path);
      for (const branch of other) walk(branch, []);
    }
  }
  for (const root of roots) walk(root, []);
  return paths;
}

const line = (targets) => ({ targets, kind: "line" });
function familyUnit(targets) {
  if (targets.length === 1) return line(targets);
  if (sameSpecies(targets) && !targets.some((target) => target.form_category === "regional"))
    return { targets, kind: "variants" };
  return straight(targets) ? line(targets) : { targets, kind: "branch", roots: tree(targets) };
}

function placeGrouped(spreads, targets, mode) {
  const canvases = spreads.map((spread) => new Spread(spread));
  const families = speciesFamilies(targets, layoutCompare);
  const clusters =
    mode === "thematic" ? thematicClusters(families) : families.map((family) => [family]);
  let canvasIndex = 0;
  let floor = 0;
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
    const { targets: family, kind, roots } = unit;
    const first = family[0];
    const filler =
      family.length === 1 &&
      parent(first) === null &&
      !first.stage &&
      (Number(first.family_species_count) || 1) === 1 &&
      !first.group_id &&
      !first.group_ids?.length;
    while (holeIndex < holes.length && !free(holes[holeIndex])) holeIndex++;
    if (filler && holeIndex < holes.length) {
      holes[holeIndex++].target = first;
      return;
    }
    if (find(unit)) return;
    if (kind === "line" || possible(unit)) {
      unplaced(unit);
      return;
    }
    // A branch can use several independent straight runs. Other forms of the
    // same species can spread across pages when they have no regional pairing.
    const paths = kind === "variants" ? family.map((target) => [target]) : branches(roots);
    for (const path of paths) {
      const run = line(path);
      if (!find(run)) unplaced(run);
    }
  }

  for (const cluster of clusters) {
    const units = cluster.map(familyUnit);
    if (units.length > 1 && units.every((unit) => unit.kind !== "branch")) {
      const run = line(cluster.flat());
      if (possible(run)) {
        place(run);
        continue;
      }
      const ids = [
        ...new Set(
          run.targets.flatMap((target) =>
            target.group_ids?.length ? target.group_ids : target.group_id ? [target.group_id] : [],
          ),
        ),
      ];
      theme_warnings.push({
        group_ids: ids,
        target_count: run.targets.length,
        reason: "line_geometry",
      });
    }
    units.forEach(place);
  }
  return { overflow, reserved, theme_warnings };
}

// National order is the physical reading order (page, row, pocket).
// A line with interleaved National numbers cannot be both contiguous and strictly sorted.
function placeDex(spreads, ordered) {
  const canvases = spreads.map((pages) => new Spread(pages));
  const order = new Map(ordered.map((target, i) => [target.id, i]));
  const membership = new Map();
  for (const family of speciesFamilies(ordered, layoutCompare)) {
    const groups =
      straight(family) && !sameSpecies(family)
        ? [family]
        : Object.values(Object.groupBy(family, dex));
    for (const group of groups) {
      // Unrelated color variants still follow their Dex numbers independently.
      if (
        group.length < 2 ||
        (sameSpecies(group) && !group.some((t) => t.form_category === "regional"))
      )
        continue;
      const targets = group.toSorted((a, b) => order.get(a.id) - order.get(b.id));
      const first = order.get(targets[0].id),
        last = order.get(targets.at(-1).id);
      const run = { targets, conflict: last - first + 1 !== targets.length };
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
  const spreads = prepared.flatMap((item) => item.spreads);
  const { overflow, reserved, theme_warnings } =
    mode === "dex" ? placeDex(spreads, ordered) : placeGrouped(spreads, ordered, mode);
  return {
    mode,
    albums,
    overflow,
    reserved,
    theme_warnings,
    counts: { targets: ordered.length, placed: ordered.length - overflow.length, capacity },
  };
}
