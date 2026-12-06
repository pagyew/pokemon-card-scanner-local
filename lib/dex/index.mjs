import { maxCapacity } from "./album-format.mjs";
import { createHash } from "node:crypto";
import { dexCardEvidence, supportsForm } from "./form-evidence.mjs";
import { generateLayout, normalizeAlbums, normalizeOrder, slots } from "./layout.mjs";
import { getDexState, isObject, normalizeSettings } from "./state.mjs";

function pocketView(row) {
  const fields = [
    "id",
    "name",
    "identifier",
    "species_id",
    "dex_number",
    "form",
    "form_id",
    "form_category",
    "favorite",
    "collected",
    "status",
    "known_card",
    "preferred_print_id",
    "preferred_painting_id",
  ];
  const view = Object.fromEntries(fields.map((key) => [key, row[key] ?? null]));
  if (row.overflow_reason) {
    view.overflow_reason = row.overflow_reason;
    view.overflow_group_size = row.overflow_group_size;
  }
  view.printing_id = row.preferred_print_id || null;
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
  if (!saved) {
    const { display_order, thematic_enabled } = normalizeSettings(ctx.store.option("dex", {}));
    return { albums: [], mode: display_order, thematic_enabled, layout: null };
  }
  const order = normalizeOrder(
    saved.mode ?? saved.layout.mode ?? saved.dex?.display_order ?? "family",
    saved.thematic_enabled ?? saved.layout.thematic_enabled ?? saved.dex?.thematic_enabled,
  );
  const dex = currentDex(ctx, saved);
  const layout = { ...structuredClone(saved.layout), ...order };
  if (!dex.catalog_mapped) {
    layout.catalog_unavailable = true;
    return { albums: saved.albums, ...order, layout };
  }
  const current = new Map(dex.targets.map((row) => [row.id, pocketView(row)]));
  const confirmed = new Set();
  for (const species of dex.species) {
    if (species.known_card) confirmed.add(species.target_id);
    for (const form of species.forms) confirmed.add(form.target_id);
  }
  let removedPockets = 0;
  for (const { slot } of slots(layout)) {
    if (!slot.target) continue;
    if (!confirmed.has(slot.target.id)) {
      slot.target = null;
      removedPockets++;
    } else {
      slot.target = current.get(slot.target.id) || slot.target;
    }
  }
  const overflow = layout.overflow
    .filter((target) => confirmed.has(target.id))
    .map((target) => ({ ...target, ...current.get(target.id) }));
  const removed = removedPockets + layout.overflow.length - overflow.length;
  layout.overflow = overflow;
  if (removed) {
    layout.unconfirmed_targets = removed;
    layout.counts.placed -= removedPockets;
    layout.counts.targets -= removed;
  }
  return { albums: saved.albums, ...order, layout };
}

function historicalAddresses(copies, pockets) {
  const bySpecies = Object.groupBy(pockets, ({ target }) => target.species_id);
  return copies.map(({ address: oldAddress, ...copy }) => {
    const card = copy.card ?? {};
    const evidence = dexCardEvidence(card);
    const addresses = [];
    for (const { target, address } of bySpecies[evidence?.speciesId] ?? []) {
      if (target.known_card === false) continue;
      const preferred = target.preferred_print_id ?? target.printing_id;
      const form = target.form_id ?? /^form:\d+:(.+)$/.exec(target.id)?.[1];
      const matches = preferred
        ? copy.printing_id === preferred ||
          (target.preferred_painting_id && card.painting_id === target.preferred_painting_id)
        : !form ||
          (copy.printing_id &&
            supportsForm(evidence, {
              id: form,
              category: target.form_category ?? (form === "base" ? "base" : null),
            }));
      if (matches) addresses.push(address);
    }
    return addresses.length ? { ...copy, address: addresses.join(" / ") } : copy;
  });
}

export function addressCopies(ctx, copies) {
  if (!copies.length) return copies;
  const saved = ctx.store.option("binder");
  if (!saved?.layout) return copies;
  const pockets = [];
  for (const { album, page, slot } of slots(saved.layout)) {
    if (slot.target)
      pockets.push({
        target: slot.target,
        address: `${album.name} · страница ${page.number} · ряд ${slot.row}, карман ${slot.col}`,
      });
  }
  const dex = currentDex(ctx, saved, copies);
  if (!dex.catalog_mapped) return historicalAddresses(copies, pockets);
  const addresses = new Map(pockets.map(({ target, address }) => [target.id, address]));
  const wanted = new Set(copies.map((copy) => copy.card?.printing_id));
  const byPrint = new Map();
  const byPainting = new Map();
  const byPreferredPrint = new Map();
  function record(map, key, value) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }
  for (const target of dex.targets) {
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
  if (!dex.catalog_mapped) throw new Error("Сначала подготовь каталог покедекса на компьютере.");
  if (!Array.isArray(input) || !input.length) throw new Error("Добавь хотя бы один альбом.");
  const albums = normalizeAlbums(input);
  const capacity = albums.reduce(
    (sum, album) => sum + album.sheet_count * album.sides * album.rows * album.cols,
    0,
  );
  if (capacity > maxCapacity) throw new Error("За один раз можно разложить до 100 000 карманов.");
  const sizes = new Map();
  const speciesById = new Map();
  for (const species of dex.species) {
    const family = species.family ?? species.species_id;
    sizes.set(family, (sizes.get(family) || 0) + 1);
    speciesById.set(species.species_id, species);
  }
  const active = new Set(dex.targets.map((target) => target.species_id));
  function activeParent(target) {
    const visited = new Set([target.species_id]);
    let ancestor = target.parent;
    while (ancestor != null && !visited.has(ancestor)) {
      if (active.has(ancestor)) return ancestor;
      visited.add(ancestor);
      ancestor = speciesById.get(ancestor)?.parent;
    }
    return null;
  }
  const targets = dex.targets.map((target) => ({
    ...target,
    family_species_count: sizes.get(target.family ?? target.species_id),
    evolutions: speciesById.get(target.species_id)?.evolutions,
    layout_parent_id: activeParent(target),
  }));
  const layout = generateLayout(
    targets,
    albums,
    mode ?? dex.settings.display_order,
    dex.settings.thematic_enabled,
  );
  const themes = new Map(dex.settings.thematic_groups.map(({ id, name }) => [id, name]));
  for (const warning of layout.theme_warnings)
    warning.group_names = warning.group_ids.map((id) => themes.get(id)).filter(Boolean);
  for (const { slot } of slots(layout)) if (slot.target) slot.target = pocketView(slot.target);
  layout.overflow = layout.overflow.map(pocketView);
  return {
    albums,
    mode: layout.mode,
    thematic_enabled: layout.thematic_enabled,
    layout,
    dex: dex.settings,
  };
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
    result.thematic_enabled,
    [...slots(result.layout)].map(({ slot }) => slot.target?.id ?? (slot.reserved ? false : null)),
    result.layout.overflow.map((target) => target.id),
  ];
  return createHash("sha256").update(JSON.stringify(signature)).digest("hex");
}
const apiError = (status, message) =>
  Object.assign(new Error(message), { status, statusCode: status });
const dexRuleFields = new Set([
  "display_order",
  "thematic_enabled",
  "form_mode",
  "form_categories",
  "known_cards_only",
  "thematic_groups",
  "excluded_species",
  "form_overrides",
  "reserved_form_ids",
]);
export async function handleDex(path, body, ctx) {
  const url = new URL(path, "http://localhost");
  const query = { ...Object.fromEntries(url.searchParams), ...ctx.query };
  const pathname = url.pathname.replace(/^\/api\/album(?=\/|$)/, "/api/binder");
  if (pathname === "/api/binder" && body == null)
    return binderView(ctx, ctx.store.option("binder"));
  if (["/api/binder/preview", "/api/binder/save"].includes(pathname) && body != null) {
    const result = plan(ctx, body.albums, body.mode);
    const key = previewKey(result);
    if (pathname.endsWith("/save")) {
      if (body.preview_key !== key)
        throw apiError(409, "Раскладка изменилась. Открой новый предпросмотр перед сохранением.");
      ctx.store.put("binder", result);
    }
    return { layout: result.layout, preview_key: key };
  }
  if (pathname === "/api/pokedex") {
    let settings = body?.settings;
    if (body != null) {
      if (Object.hasOwn(body, "settings_patch")) {
        const patch = body.settings_patch;
        if (
          Object.hasOwn(body, "settings") ||
          !isObject(patch) ||
          Object.keys(patch).some((key) => !dexRuleFields.has(key))
        )
          throw apiError(400, "Некорректное изменение правил покедекса.");
        settings = { ...normalizeSettings(ctx.store.option("dex", {})), ...patch };
      } else if (!isObject(settings)) {
        throw apiError(400, "Нужны настройки покедекса.");
      }
    }
    const state = getDexState(ctx, settings);
    if (body != null) ctx.store.put("dex", state.settings);
    state.targets = state.targets.map((target) => ({
      ...target,
      card_count: target.card_ids.length,
      card_ids: target.card_ids.slice(0, 1),
    }));
    return state;
  }
  if (pathname === "/api/pokedex/from-copy" && body == null) {
    const copies = ctx.copies();
    const copy = copies.find((item) => item.id === query.copy);
    if (!copy) throw apiError(404, "Экземпляр уже удалён из коллекции.");
    if (!copy.printing_id) throw apiError(400, "Сначала уточни выпуск карты в коллекции.");
    const card = ctx.card(copy.printing_id);
    const targets = getDexState(ctx, undefined, copies)
      .targets.filter((target) => target.card_ids.includes(card.printing_id))
      .map(({ id, name, form }) => ({ id, name, form }));
    return { card, targets };
  }
  if (pathname === "/api/pokedex/illustration" && body != null) {
    const state = getDexState(ctx);
    const target = state.targets.find((item) => item.id === body.target);
    if (!target || !target.card_ids.includes(body.printing_id))
      throw apiError(400, "Эта карта не подходит выбранному виду или форме.");
    state.settings.preferred_prints[target.id] = body.printing_id;
    ctx.store.put("dex", state.settings);
    ctx.cacheReference?.(ctx.card(body.printing_id));
    return { saved: true };
  }
  if (pathname === "/api/pokedex/printings" && body == null) {
    const target = getDexState(ctx).targets.find((item) => item.id === query.target);
    if (!target) throw apiError(404, "Цель отсутствует в текущем профиле.");
    return ctx.catalog.search(query.q || "", {
      printing_ids: target.card_ids,
      language: query.language,
      offline: ctx.offline,
      newest: true,
      skip: query.skip,
      offset: Math.max(0, parseInt(query.offset, 10) || 0),
      limit: Math.max(1, Math.min(41, parseInt(query.limit, 10) || 40)),
    });
  }
  return undefined;
}
