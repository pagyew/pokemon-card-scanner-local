import { defaultFormat, formatLimits } from "./album-format.mjs";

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
const familyId = (target) => String(target.family_id ?? target.family ?? dex(target));

export function normalizeOrder(mode, thematicEnabled) {
  return {
    mode: mode === "family" || mode === "thematic" ? "family" : "dex",
    thematic_enabled: mode === "thematic" || thematicEnabled === true,
  };
}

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
    const family = familyId(target);
    if (!byFamily.has(family)) byFamily.set(family, []);
    byFamily.get(family).push(target);
  }
  return [...byFamily.values()]
    .map((members) => ({
      anchor: Math.min(...members.map((target) => target.family_dex_number ?? dex(target))),
      members: members.sort((a, b) => Number(a.stage ?? 0) - Number(b.stage ?? 0) || compare(a, b)),
    }))
    .sort((a, b) => a.anchor - b.anchor || dexCompare(a.members[0], b.members[0]))
    .map(({ members }) => members);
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

export function evolutionFamilies(targets, mode, thematicEnabled) {
  const families = speciesFamilies(targets, dexCompare);
  return normalizeOrder(mode, thematicEnabled).thematic_enabled
    ? thematicClusters(families).flat()
    : families;
}

export function orderSpecies(targets, mode, thematicEnabled) {
  const order = normalizeOrder(mode, thematicEnabled);
  if (order.mode === "family") return evolutionFamilies(targets, mode, thematicEnabled).flat();
  const ordered = targets.toSorted(dexCompare);
  if (!order.thematic_enabled) return ordered;

  const clusters = new Map();
  for (const cluster of thematicClusters(speciesFamilies(ordered, dexCompare))) {
    const members = cluster.flatMap((family) => family.toSorted(dexCompare));
    if (cluster.length === 1) {
      const seen = new Set();
      const linked = members.some((target) =>
        themeIds(target).some((id) => {
          if (seen.has(id)) return true;
          seen.add(id);
          return false;
        }),
      );
      if (!linked) continue;
    }
    for (const member of members) clusters.set(member, members);
  }
  const placed = new Set();
  return ordered.flatMap((item) => {
    const cluster = clusters.get(item) || [item];
    if (placed.has(cluster[0])) return [];
    placed.add(cluster[0]);
    return cluster;
  });
}

export function orderDexTargets(targets, mode, thematicEnabled) {
  if (mode === "dex") return orderSpecies(targets, mode, thematicEnabled);
  return evolutionFamilies(targets, mode, thematicEnabled).flatMap(
    (family) => regionalUnits(family, Infinity)?.flatMap((unit) => unit.targets) ?? family,
  );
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
    this.slots = Array(this.pageSize * pages.length).fill(null);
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

const sameSpecies = (family) => family.every((target) => dex(target) === dex(family[0]));
const isBase = (target) => !target.form_id || target.form_category === "base";
const regionOf = (id) => /^(alola|galar|hisui|paldea)(?:-|$)/.exec(id ?? "")?.[1];
const isTotem = (id) => /(?:^|-)totem(?:-|$)/.test(id ?? "");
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

function patternsFor(spread, { targets: family, kind, lanes, units }) {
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
  if (kind === "parallel") {
    const horizontal = lanes.flatMap((length, lane) => range(length).map((i) => [i, lane]));
    return [horizontal, horizontal.map(([col, row]) => [row, col])];
  }
  if (kind === "linked") {
    const patterns = units.map((unit) => patternsFor(spread, unit)[0]);
    return [0, 1].flatMap((axis) => {
      let offset = 0;
      const combined = patterns.flatMap((pattern) => {
        const placed = pattern.map((point) =>
          point.map((value, dimension) => value + (dimension === axis ? offset : 0)),
        );
        offset += Math.max(...pattern.map((point) => point[axis])) + 1;
        return placed;
      });
      return [combined, combined.map(([col, row]) => [row, col])];
    });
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

function placement(spread, unit, first = 0, limit = spread.slots.length, byEnd = false) {
  const { targets: family, kind } = unit;
  if (family.length > limit - first) return null;
  const patterns = patternsFor(spread, unit);
  let best = null;
  let bestEnd = Infinity;
  for (let anchor = first; anchor < Math.min(limit, bestEnd); anchor++) {
    const [col, row] = spread.coordinates(anchor);
    if (kind === "eevee" && (col % spread.pageCols) + 3 > spread.pageCols) continue;
    for (const pattern of patterns) {
      if (kind === "linked") {
        let start = 0;
        const splitsSquare = unit.units.some((part) => {
          const center = pattern[start][0] + col;
          start += part.targets.length;
          return (
            part.kind === "eevee" &&
            Math.floor((center - 1) / spread.pageCols) !==
              Math.floor((center + 1) / spread.pageCols)
          );
        });
        if (splitsSquare) continue;
      }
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
      // Crossing lines start at the left edge of the spread. Other shapes
      // can fill the pockets that the line itself leaves free.
      if ((kind === "line" || kind === "parallel") && crossing.length && col !== 0) continue;
      if (indices.some((index) => index >= limit || spread.slots[index] !== null)) continue;
      const destination = indices;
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
  if (straight(targets)) {
    const core = targets.filter(isBase);
    if (core.length > 1 && core.length < targets.length && !fitsOrder && straight(core))
      return [line(core), ...specialUnits(targets.filter((target) => !isBase(target)))];
    return [line(targets)];
  }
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

function specialUnits(targets) {
  const species = new Map();
  for (const target of targets) {
    if (!species.has(dex(target))) species.set(dex(target), []);
    species.get(dex(target)).push(target);
  }
  return [...species.values()].map((targets) => ({
    targets,
    kind: targets.length === 1 ? "line" : "variants",
  }));
}

function regionalUnits(family, longestLine) {
  const lineages = new Map([["", []]]);
  const baseRegions = new Map();
  const extras = [];
  for (const target of family) {
    if (isBase(target)) {
      const inherited = baseRegions.get(layoutParent(target)) ?? "";
      const exact = (target.evolutions ?? []).filter((edge) => edge.form_id === target.form_id);
      const edges = exact.length
        ? exact
        : (target.evolutions ?? []).filter((edge) => !edge.form_id);
      const origins = new Set(
        edges.map((edge) =>
          edge.parent_form_id ? (regionOf(edge.parent_form_id) ?? "") : inherited,
        ),
      );
      const region = origins.size === 1 ? [...origins][0] : origins.size ? "" : inherited;
      baseRegions.set(dex(target), region);
      if (!lineages.has(region)) lineages.set(region, []);
      lineages.get(region).push(target);
      continue;
    }
    const region =
      target.form_category === "regional" && !isTotem(target.form_id) && regionOf(target.form_id);
    if (region) {
      if (!lineages.has(region)) lineages.set(region, []);
      const rows = lineages.get(region);
      if (rows.some((row) => dex(row) === dex(target))) extras.push(target);
      else rows.push(target);
    } else extras.push(target);
  }
  if (lineages.size === 1 && !extras.some((target) => isTotem(target.form_id))) return null;

  const lanes = [];
  const sidePaths = [];
  for (const rows of lineages.values()) {
    if (!rows.length) continue;
    const [main, ...branches] = familyUnits(rows, false, longestLine);
    lanes.push(main.targets);
    sidePaths.push(...branches);
  }
  const main =
    lanes.length > 1
      ? [{ targets: lanes.flat(), kind: "parallel", lanes: lanes.map((lane) => lane.length) }]
      : lanes.map(line);
  return [...main, ...sidePaths, ...specialUnits(extras)];
}

function connectThemes(units) {
  return themeUnitClusters(units).flatMap((cluster) => {
    if (cluster.length === 1) return cluster;
    const linked = cluster.flatMap(({ targets }) => targets);
    if (!cluster.some(({ kind }) => kind === "eevee" || kind === "parallel"))
      return [{ ...line(linked), units: cluster }];
    return [{ targets: linked, kind: "linked", units: cluster }];
  });
}

function themeUnitClusters(units) {
  const represented = new Set();
  return thematicClusters(units, (unit) =>
    unit.targets.filter((target) => {
      const species = dex(target);
      if (!themeIds(target).length || represented.has(species)) return false;
      represented.add(species);
      return true;
    }),
  );
}

function warnTheme(cluster, warnings, reason = "line_geometry") {
  const themes = new Map();
  for (const unit of cluster) {
    for (const id of new Set(unit.targets.flatMap(themeIds)))
      themes.set(id, (themes.get(id) || 0) + 1);
  }
  const group_ids = [...themes.keys()].filter((id) => themes.get(id) > 1);
  if (group_ids.length)
    warnings.push({
      group_ids,
      target_count: cluster.reduce((sum, { targets }) => sum + targets.length, 0),
      reason,
    });
}

function layoutUnits(ordered, mode, longestLine) {
  const rank = new Map(ordered.map((target, i) => [target.id, i]));
  const fitsOrder = (rows) => {
    const positions = rows.map(({ id }) => rank.get(id));
    return Math.max(...positions) - Math.min(...positions) + 1 === rows.length;
  };
  const families = speciesFamilies(ordered, mode === "dex" ? dexCompare : layoutCompare);
  const units = families.flatMap(
    (family) =>
      regionalUnits(family, longestLine) ??
      familyUnits(family, true, longestLine, mode === "dex" ? fitsOrder : undefined),
  );
  if (mode === "family") return units;
  // Interleaved evolutions stay together at their earliest National number.
  const firstRank = (unit) => Math.min(...unit.targets.map(({ id }) => rank.get(id)));
  return units.sort((a, b) => firstRank(a) - firstRank(b));
}

function placeUnits(canvases, units, mode) {
  let canvasIndex = 0;
  let floor = 0;
  const holes = [];
  let nextHole = 0;
  const assignments = new Map();
  const overflow = [];
  const theme_warnings = [];
  const assign = (unit, canvas, indices) => {
    indices.forEach((index, i) => (canvas.slots[index] = unit.targets[i]));
    assignments.set(unit, { canvas, indices });
  };
  function place(unit) {
    const first = unit.targets[0];
    const filler =
      unit.targets.length === 1 &&
      isBase(first) &&
      parent(first) === null &&
      !first.stage &&
      (Number(first.family_species_count) || 1) === 1;
    if (filler && nextHole < holes.length) {
      const { canvas, index } = holes[nextHole++];
      assign(unit, canvas, [index]);
      return;
    }
    for (let i = canvasIndex; i < canvases.length; i++) {
      const canvas = canvases[i];
      const start = i === canvasIndex ? floor : 0;
      const indices = placement(canvas, unit, start, canvas.slots.length, mode === "dex");
      if (!indices) continue;
      assign(unit, canvas, indices);
      for (let skipped = canvasIndex; skipped <= i; skipped++) {
        const previous = canvases[skipped];
        const end =
          skipped === i
            ? mode === "dex" || unit.kind === "parallel" || unit.units
              ? Math.max(...indices) + 1
              : Math.min(...indices) + 1
            : previous.slots.length;
        for (let index = skipped === canvasIndex ? floor : 0; index < end; index++) {
          if (previous.slots[index] === null) holes.push({ canvas: previous, index });
        }
        if (skipped === i) floor = end;
      }
      canvasIndex = i;
      return;
    }
    if (unit.units) {
      warnTheme(unit.units, theme_warnings);
      unit.units.forEach(place);
    } else overflow.push(unit);
  }
  units.forEach(place);
  return { canvases, assignments, overflow, theme_warnings, split: new Set() };
}

function assignWithin(plan, unit) {
  for (const canvas of plan.canvases) {
    if (!canvas.limit) break;
    const indices = placement(canvas, unit, 0, canvas.limit);
    if (!indices) continue;
    indices.forEach((index, i) => (canvas.slots[index] = unit.targets[i]));
    plan.assignments.set(unit, { canvas, indices });
    return true;
  }
  return false;
}

function compactUnits(plan, required, relaxGroups = false) {
  let offset = 0;
  for (const canvas of plan.canvases) {
    canvas.limit = Math.min(canvas.slots.length, Math.max(0, required - offset));
    offset += canvas.slots.length;
  }
  // Reuse earlier pockets for whole overflow groups and for groups that ended
  // up outside the requested prefix. Existing assignments are tentative here.
  const pending = plan.overflow;
  plan.overflow = [];
  for (const [unit, { canvas, indices }] of plan.assignments) {
    if (indices.some((index) => index >= canvas.limit)) {
      indices.forEach((index) => (canvas.slots[index] = null));
      plan.assignments.delete(unit);
      pending.push(unit);
    }
  }
  for (const unit of pending) {
    if (assignWithin(plan, unit)) continue;
    if (relaxGroups && assignSubgroups(plan, unit)) continue;
    plan.overflow.push(unit);
  }
  return plan;
}

function prefixHoles(plan) {
  let holes = 0;
  for (const { slots: cells, limit } of plan.canvases) {
    for (let i = 0; i < limit; i++) if (cells[i] === null) holes++;
  }
  return holes;
}

function subgroups(unit) {
  if (unit.units) return unit.units;
  if (unit.kind === "parallel") {
    let offset = 0;
    return unit.lanes.map((length) => {
      const lane = line(unit.targets.slice(offset, offset + length));
      offset += length;
      return lane;
    });
  }
  if (unit.kind === "line") {
    const base = unit.targets.filter(isBase);
    if (base.length > 1 && base.length < unit.targets.length && straight(base)) {
      return [line(base), ...specialUnits(unit.targets.filter((target) => !isBase(target)))];
    }
  }
  return [];
}

function assignSubgroups(plan, unit) {
  const parts = subgroups(unit);
  if (!parts.length) return false;
  const remaining = parts
    .toSorted((a, b) => b.targets.length - a.targets.length)
    .filter((part) => !assignWithin(plan, part));
  if (remaining.length === parts.length) return false;
  plan.split.add(unit);
  plan.overflow.push(...remaining.map((part) => ({ ...part, original: unit })));
  return true;
}

function fillRemaining(plan) {
  const pending = plan.overflow.flatMap((unit) => unit.targets.map((target) => ({ unit, target })));
  let next = 0;
  for (const canvas of plan.canvases) {
    for (let i = 0; i < canvas.limit; i++) {
      if (canvas.slots[i] !== null) continue;
      const { unit, target } = pending[next++];
      if (unit.targets.length > 1) plan.split.add(unit.original ?? unit);
      canvas.slots[i] = target;
    }
  }
  return {
    overflow: pending.slice(next).map(({ unit, target }) => ({
      ...target,
      overflow_reason: "capacity",
      overflow_group_size: unit.targets.length,
    })),
    split_groups: plan.split.size,
  };
}

function connectAlbumThemes(units, thematicEnabled, front, warnings) {
  if (!thematicEnabled) return units;
  const [first, ...rest] = units;
  if (front && first && dex(first.targets[0]) === 1) {
    const [cluster] = themeUnitClusters(units);
    const opening = placement(front, first);
    if (cluster.length > 1 && opening) {
      const [combined] = connectThemes(cluster);
      const destination = placement(front, combined);
      if (!opening.every((index, i) => index === destination?.[i])) {
        warnTheme(cluster, warnings);
        return [first, ...connectThemes(rest)];
      }
    }
  }
  return connectThemes(units);
}

function placeDense(spreads, ordered, order, required) {
  const canvases = spreads.map((pages) => new Spread(pages));
  const longestLine = canvases.reduce((max, { rows, cols }) => Math.max(max, rows, cols), 0);
  const themeWarnings = [];
  const units = connectAlbumThemes(
    layoutUnits(ordered, order.mode, longestLine),
    order.thematic_enabled,
    canvases[0],
    themeWarnings,
  );
  function repack(queue, relaxGroups = false) {
    return compactUnits(
      {
        canvases: spreads.map((pages) => new Spread(pages)),
        assignments: new Map(),
        overflow: queue,
        theme_warnings: [],
        split: new Set(),
      },
      required,
      relaxGroups,
    );
  }
  let plan = compactUnits(placeUnits(canvases, units, order.mode), required);
  let holes = prefixHoles(plan);
  if (holes) {
    // Try nearby whole groups in a different order before spreading a group
    // over separate rows. The opening #001 line stays fixed in every attempt.
    const opening = dex(units[0]?.targets[0] ?? {}) === 1 ? units.slice(0, 1) : [];
    const rest = units.slice(opening.length);
    for (const weight of [0, 2, 8, Infinity]) {
      const priority = rest.map((unit, index) => ({
        unit,
        score: Number.isFinite(weight)
          ? index - weight * unit.targets.length
          : -unit.targets.length,
      }));
      priority.sort((a, b) => a.score - b.score);
      const candidate = repack([...opening, ...priority.map(({ unit }) => unit)]);
      const candidateHoles = prefixHoles(candidate);
      if (candidateHoles < holes) {
        plan = candidate;
        holes = candidateHoles;
        if (!holes) break;
      }
    }
  }
  if (holes) {
    const candidate = repack(units, true);
    if (prefixHoles(candidate) < holes) plan = candidate;
    else {
      const remaining = plan.overflow;
      plan.overflow = [];
      for (const unit of remaining) if (!assignSubgroups(plan, unit)) plan.overflow.push(unit);
    }
  }
  const { overflow, split_groups } = fillRemaining(plan);
  for (const unit of plan.split) if (unit.units) warnTheme(unit.units, themeWarnings);
  const rank = new Map(ordered.map(({ id }, index) => [id, index]));
  let lastRank = -1;
  let dex_order = false;
  for (const [i, pages] of spreads.entries()) {
    for (const [j, slot] of pages.flatMap((page) => page.slots).entries()) {
      const target = plan.canvases[i].slots[j];
      slot.target = target;
      if (order.mode !== "dex" || target === null) continue;
      const currentRank = rank.get(target.id);
      if (currentRank < lastRank) dex_order = true;
      lastRank = currentRank;
    }
  }
  return {
    overflow,
    reserved: 0,
    theme_warnings: [...themeWarnings, ...plan.theme_warnings],
    compromises: { dex_order, split_groups },
  };
}

export function* slots(layout) {
  for (const album of layout.albums) {
    for (const page of album.pages) {
      for (const slot of page.slots) yield { album, page, slot };
    }
  }
}

export function generateLayout(targets, configs, mode = "family", thematicEnabled) {
  if (!["family", "dex", "thematic"].includes(mode))
    throw new Error("Неизвестный режим раскладки.");
  const order = normalizeOrder(mode, thematicEnabled);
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
  const prepared = formats.map(preparePages);
  const spreads = prepared.flatMap((item) => item.spreads);
  const albums = prepared.map((item) => item.album);
  const capacity = albums.reduce(
    (sum, album) => sum + album.pages.length * album.rows * album.cols,
    0,
  );
  const required = Math.min(ordered.length, capacity);
  const layout = placeDense(spreads, ordered, order, required);
  return {
    ...order,
    albums,
    ...layout,
    counts: { targets: ordered.length, placed: required, capacity },
  };
}
