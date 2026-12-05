import { maxCapacity } from "./album-format.mjs";
import { createHash } from "node:crypto";
import { generateLayout, normalizeAlbums, slots } from "./layout.mjs";
import { getDexState, isObject } from "./state.mjs";

function pocketView(row) {
  const fields = [
    "id",
    "name",
    "dex_number",
    "form",
    "form_id",
    "favorite",
    "collected",
    "status",
    "known_card",
    "preferred_print_id",
  ];
  const view = Object.fromEntries(fields.map((key) => [key, row[key] ?? null]));
  if (row.overflow_reason) {
    view.overflow_reason = row.overflow_reason;
    view.overflow_group_size = row.overflow_group_size;
  }
  view.printing_id =
    row.preferred_print_id ||
    row.owned_prints[0]?.printing_id ||
    row.owned_art[0]?.printing_id ||
    row.card_ids[0] ||
    null;
  return view;
}
function currentDex(ctx, saved, copies = ctx.copies()) {
  const settings = { ...saved.dex };
  const preferences = ctx.store.option("dex", {});
  for (const key of ["preferred_prints", "favorite_ids"]) {
    if (Object.hasOwn(preferences, key)) settings[key] = preferences[key];
  }
  return getDexState(ctx, settings, copies);
}
function binderView(ctx, saved) {
  if (!saved) return { albums: [], mode: "family", layout: null };
  const current = new Map(currentDex(ctx, saved).targets.map((row) => [row.id, pocketView(row)]));
  const layout = structuredClone(saved.layout);
  for (const { slot } of slots(layout)) {
    if (slot.target) slot.target = current.get(slot.target.id) || slot.target;
  }
  layout.overflow = layout.overflow.map((target) => ({ ...target, ...current.get(target.id) }));
  return { albums: saved.albums, mode: saved.mode, layout };
}

export function addressCopies(ctx, copies) {
  if (!copies.length) return copies;
  const saved = ctx.store.option("binder");
  if (!saved?.layout) return copies;
  const addresses = new Map();
  for (const { album, page, slot } of slots(saved.layout)) {
    if (slot.target)
      addresses.set(
        slot.target.id,
        `${album.name} · страница ${page.number} · ряд ${slot.row}, карман ${slot.col}`,
      );
  }
  const wanted = new Set(copies.map((copy) => copy.card?.printing_id));
  const byPrint = new Map();
  const byPainting = new Map();
  const byPreferredPrint = new Map();
  function record(map, key, value) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }
  for (const target of currentDex(ctx, saved, copies).targets) {
    const address = addresses.get(target.id);
    if (!address) continue;
    if (target.preferred_print_id) {
      record(byPreferredPrint, target.preferred_print_id, address);
      if (target.preferred_painting_id) record(byPainting, target.preferred_painting_id, address);
    } else {
      for (const id of target.card_ids) {
        if (wanted.has(id)) record(byPrint, id, [target.id, address]);
      }
    }
  }
  return copies.map((copy) => {
    const { address: oldAddress, ...row } = copy;
    const card = copy.card ?? {};
    const placed = (byPrint.get(card.printing_id) || [])
      .filter(([id]) => copy.printing_id || id.startsWith("species:"))
      .map(([, address]) => address);
    const addresses = new Set([
      ...placed,
      ...(byPreferredPrint.get(copy.printing_id) || []),
      ...(byPainting.get(card.painting_id) || []),
    ]);
    return addresses.size ? { ...row, address: [...addresses].join(" / ") } : row;
  });
}
function plan(ctx, input, mode) {
  const dex = getDexState(ctx);
  if (!dex.ready) throw new Error("Сначала подготовь данные покедекса на компьютере.");
  if (!Array.isArray(input) || !input.length) throw new Error("Добавь хотя бы один альбом.");
  const albums = normalizeAlbums(input);
  const capacity = albums.reduce(
    (sum, album) => sum + album.sheet_count * album.sides * album.rows * album.cols,
    0,
  );
  if (capacity > maxCapacity) throw new Error("За один раз можно разложить до 100 000 карманов.");
  const sizes = new Map();
  const parents = new Map();
  for (const species of dex.species) {
    sizes.set(species.family, (sizes.get(species.family) || 0) + 1);
    parents.set(species.species_id, species.parent);
  }
  const active = new Set(dex.targets.map((target) => target.species_id));
  function activeParent(target) {
    const visited = new Set([target.species_id]);
    let ancestor = target.parent;
    while (ancestor != null && !visited.has(ancestor)) {
      if (active.has(ancestor)) return ancestor;
      visited.add(ancestor);
      ancestor = parents.get(ancestor);
    }
    return null;
  }
  const targets = dex.targets.map((target) => ({
    ...target,
    family_species_count: sizes.get(target.family),
    layout_parent_id: activeParent(target),
  }));
  const layout = generateLayout(targets, albums, mode);
  const themes = new Map(dex.settings.thematic_groups.map(({ id, name }) => [id, name]));
  for (const warning of layout.theme_warnings)
    warning.group_names = warning.group_ids.map((id) => themes.get(id)).filter(Boolean);
  for (const { slot } of slots(layout)) if (slot.target) slot.target = pocketView(slot.target);
  layout.overflow = layout.overflow.map(pocketView);
  return { albums, mode, layout, dex: dex.settings };
}
const sortedKeys = (object) =>
  Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, object[key]]),
  );
function previewKey(result) {
  const signature = [
    result.albums.map(sortedKeys),
    result.mode,
    [...slots(result.layout)].map(({ slot }) => slot.target?.id ?? (slot.reserved ? false : null)),
    result.layout.overflow.map((target) => target.id),
  ];
  return createHash("sha256").update(JSON.stringify(signature)).digest("hex");
}
const apiError = (status, message) =>
  Object.assign(new Error(message), { status, statusCode: status });
export async function handleDex(path, body, ctx) {
  const url = new URL(path, "http://localhost");
  const query = { ...Object.fromEntries(url.searchParams), ...ctx.query };
  const pathname = url.pathname.replace(/^\/api\/album(?=\/|$)/, "/api/binder");
  if (pathname === "/api/binder" && body == null)
    return binderView(ctx, ctx.store.option("binder"));
  if (["/api/binder/preview", "/api/binder/save"].includes(pathname) && body != null) {
    const result = plan(ctx, body.albums, body.mode ?? "family");
    const key = previewKey(result);
    if (pathname.endsWith("/save")) {
      if (body.preview_key !== key)
        throw apiError(409, "Раскладка изменилась. Открой новый предпросмотр перед сохранением.");
      ctx.store.put("binder", result);
    }
    return { layout: result.layout, preview_key: key };
  }
  if (pathname === "/api/pokedex") {
    if (body != null && !isObject(body.settings)) throw apiError(400, "Нужны настройки покедекса.");
    const state = getDexState(ctx, body?.settings);
    if (body != null) ctx.store.put("dex", state.settings);
    state.targets = state.targets.map((target) => ({
      ...target,
      card_count: target.card_ids.length,
      card_ids: target.card_ids.slice(0, 1),
    }));
    return state;
  }
  if (pathname === "/api/pokedex/printings" && body == null) {
    const target = getDexState(ctx).targets.find((item) => item.id === query.target);
    if (!target) throw apiError(404, "Цель отсутствует в текущем профиле.");
    return ctx.catalog.search(query.q || "", {
      printing_ids: target.card_ids,
      language: query.language,
      images: query.images,
      offline: ctx.offline,
      preferCached: !query.q?.trim(),
      offset: Math.max(0, parseInt(query.offset, 10) || 0),
      limit: Math.max(1, Math.min(41, parseInt(query.limit, 10) || 40)),
    });
  }
  return undefined;
}
