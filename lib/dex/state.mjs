import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { normalizeOrder, orderSpecies } from "./layout.mjs";

import { categories, profiles, defaultCategories } from "./profiles.mjs";
const defaultGroups = [
  { id: "garden-eels", name: "Diglett and Wiglett", species_ids: [50, 51, 960, 961] },
  { id: "raikou-paradox", name: "Raikou and Raging Bolt", species_ids: [243, 1021] },
  { id: "entei-paradox", name: "Entei and Gouging Fire", species_ids: [244, 1020] },
  { id: "suicune-paradox", name: "Suicune and Walking Wake", species_ids: [245, 1009] },
];
export const isObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const unique = (values) => [...new Set(values)];
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const digits = (value) =>
  (typeof value === "string" || typeof value === "number") && /^[0-9]+$/.test(String(value));

export function normalizeSettings(input) {
  const settings = isObject(input) ? input : {};
  const order = normalizeOrder(settings.display_order, settings.thematic_enabled);
  const formCategories = Array.isArray(settings.form_categories)
    ? settings.form_categories
    : defaultCategories;
  const overrides = Object.fromEntries(
    Object.entries(isObject(settings.form_overrides) ? settings.form_overrides : {})
      .filter(([id, forms]) => digits(id) && isObject(forms))
      .map(([id, forms]) => [
        id,
        Object.fromEntries(Object.entries(forms).filter(([, value]) => typeof value === "boolean")),
      ]),
  );
  const rawGroups = Object.hasOwn(settings, "thematic_groups")
    ? settings.thematic_groups
    : defaultGroups;
  const groups = new Map();
  for (const group of Array.isArray(rawGroups) ? rawGroups : []) {
    if (
      !isObject(group) ||
      typeof group.id !== "string" ||
      !group.id.trim() ||
      groups.has(group.id) ||
      typeof group.name !== "string" ||
      !group.name.trim() ||
      !Array.isArray(group.species_ids)
    )
      continue;
    const members = unique(group.species_ids.filter(digits).map(Number).filter(positive));
    if (members.length)
      groups.set(group.id, { id: group.id, name: group.name, species_ids: members });
  }
  return {
    excluded_species: Array.isArray(settings.excluded_species)
      ? unique(settings.excluded_species.filter(positive)).sort((a, b) => a - b)
      : [],
    display_order: order.mode,
    thematic_enabled: order.thematic_enabled,
    form_mode: settings.form_mode === "forms" ? "forms" : "species",
    form_categories: categories.filter((category) => formCategories.includes(category)),
    known_cards_only: settings.known_cards_only !== false,
    form_overrides: overrides,
    reserved_form_ids: Array.isArray(settings.reserved_form_ids)
      ? unique(
          settings.reserved_form_ids.filter(
            (id) =>
              typeof id === "string" && id.length <= 128 && /^form:[1-9]\d*:[a-z0-9-]+$/u.test(id),
          ),
        )
      : [],
    favorite_ids: Array.isArray(settings.favorite_ids)
      ? unique(settings.favorite_ids.filter((x) => typeof x === "string"))
      : [],
    preferred_prints: Object.fromEntries(
      Object.entries(isObject(settings.preferred_prints) ? settings.preferred_prints : {}).filter(
        ([, value]) => typeof value === "string" && value,
      ),
    ),
    thematic_groups: [...groups.values()],
  };
}
const cachedFiles = new Map();
function loadDex(dataDir) {
  const path = join(dataDir, "dex.json");
  let info;
  try {
    info = statSync(path, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const key = `${info.ino}/${info.mtimeNs}/${info.size}`;
  const cached = cachedFiles.get(path);
  if (cached?.key === key) return cached.value;
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (cachedFiles.size >= 3 && !cachedFiles.has(path))
    cachedFiles.delete(cachedFiles.keys().next().value);
  cachedFiles.set(path, { key, value });
  return value;
}
// Existing versioned dex snapshots may still contain multi-species cards.
const eligibleSnapshots = new WeakMap();
function eligibleDex(prepared, excluded) {
  if (!prepared || !excluded?.size) return prepared;
  const cached = eligibleSnapshots.get(prepared);
  if (cached?.excluded === excluded) return cached.value;
  const keep = (ids) => ids.filter((id) => !excluded.has(id));
  const value = {
    ...prepared,
    species: prepared.species.map((species) => ({
      ...species,
      card_ids: keep(species.card_ids),
      form_cards: Object.fromEntries(
        Object.entries(species.form_cards).map(([key, ids]) => [key, keep(ids)]),
      ),
    })),
  };
  eligibleSnapshots.set(prepared, { excluded, value });
  return value;
}
function inventoryIndex(inventory) {
  const owned = new Map();
  const ownedArt = new Map();
  const paintings = new Set();
  for (const copy of inventory) {
    const card = copy.card ?? {};
    const id = copy.printing_id || card.printing_id;
    if (!id) continue;
    const index = copy.printing_id ? owned : ownedArt;
    if (!index.has(id))
      index.set(id, {
        ...card,
        printing_id: id,
        inventory_id: copy.id,
        art_only: !copy.printing_id,
      });
    if (card.painting_id) paintings.add(card.painting_id);
  }
  return { owned, ownedArt, paintings };
}
function ownedFor(ids, cards) {
  if (!cards.size) return [];
  if (cards.size >= ids.length) return ids.flatMap((id) => (cards.has(id) ? [cards.get(id)] : []));
  const valid = new Set(ids);
  return [...cards].filter(([id]) => valid.has(id)).map(([, card]) => card);
}
function selectTarget(
  species,
  form,
  groups,
  inventory,
  favorites,
  preference,
  preferredPaintings,
  catalogMapped,
) {
  const id = form?.target_id ?? `species:${species.species_id}`;
  const cardIds = form ? (species.form_cards[form.id] ?? []) : species.card_ids;
  const preferred =
    Object.hasOwn(preference, id) && cardIds.includes(preference[id]) ? preference[id] : null;
  const painting = preferredPaintings.get(preferred) || null;
  const ownedPrints = ownedFor(cardIds, inventory.owned);
  const ownedArt = form ? [] : ownedFor(cardIds, inventory.ownedArt);
  const collected = preferred
    ? inventory.owned.has(preferred) || inventory.paintings.has(painting)
    : Boolean(ownedPrints.length || ownedArt.length);
  const favorite = favorites.has(id);
  const known = Boolean(cardIds.length);
  const status = collected
    ? "collected"
    : known
      ? favorite || preferred
        ? "wanted"
        : "uncollected"
      : catalogMapped
        ? "unconfirmed"
        : "catalog_unavailable";
  return {
    id,
    species_id: species.species_id,
    dex_number: species.dex_number,
    name: species.name,
    identifier: species.identifier,
    form: form?.name ?? null,
    form_name: form?.name ?? null,
    form_id: form?.id ?? null,
    form_category: form?.category ?? null,
    family: species.family,
    family_id: species.family,
    parent: species.parent,
    parent_id: species.parent,
    stage: species.stage,
    generation: species.generation,
    types: form?.types ?? species.types,
    order: form?.order ?? 0,
    group_ids: groups,
    group_id: groups[0] ?? null,
    known_card: known,
    card_ids: cardIds,
    favorite,
    owned_prints: ownedPrints,
    owned_art: ownedArt,
    preferred_print: ownedPrints.find((card) => card.printing_id === preferred) ?? null,
    preferred_print_id: preferred,
    preferred_painting_id: painting,
    collected,
    status,
  };
}

export function getDexState(ctx, input = ctx.store.option("dex", {}), copies = ctx.copies()) {
  const settings = normalizeSettings(input);
  const prepared = eligibleDex(loadDex(ctx.dataDir), ctx.catalog?.excludedDexPrintings?.());
  const base = {
    ready: Boolean(prepared),
    settings,
    catalog_mapped: false,
    catalog_languages: [],
    species: [],
    targets: [],
    form_categories: categories,
    form_profiles: profiles,
    thematic_groups: settings.thematic_groups,
    unmapped_cards: 0,
  };
  if (!prepared) return base;

  const inventory = inventoryIndex(copies);
  const groupsBySpecies = new Map();
  for (const group of settings.thematic_groups) {
    for (const species of group.species_ids) {
      if (!groupsBySpecies.has(species)) groupsBySpecies.set(species, []);
      groupsBySpecies.get(species).push(group.id);
    }
  }
  const preference = settings.preferred_prints;
  const preferredPaintings = new Map();
  for (const id of unique(Object.values(preference))) {
    const owned = inventory.owned.get(id) || inventory.ownedArt.get(id);
    let painting = owned?.painting_id;
    if (!painting) {
      try {
        painting = ctx.card(id)?.painting_id;
      } catch (error) {
        if ((error.status ?? error.statusCode) !== 404) throw error;
      }
    }
    preferredPaintings.set(id, painting);
  }
  const excluded = new Set(settings.excluded_species);
  const reservedForms = new Set(settings.reserved_form_ids);
  const favorites = new Set(settings.favorite_ids);
  const targets = [];
  const allSpecies = [];
  const familyAnchors = new Map();
  for (const species of prepared.species) {
    const number = species.dex_number ?? species.species_id;
    const family = species.family ?? species.species_id;
    familyAnchors.set(family, Math.min(number, familyAnchors.get(family) ?? Infinity));
  }
  for (const species of prepared.species) {
    const { species_id: id, forms, form_cards: formCards, card_ids: cardIds, ...details } = species;
    const groups = groupsBySpecies.get(id) || [];
    const overrides = settings.form_overrides[id] || {};
    const targetId = `species:${id}`;
    let useForms = false;
    const formViews = forms.map((form) => {
      const knownCount = formCards[form.id]?.length ?? 0;
      const isBase = form.category === "base";
      const enabled =
        isBase ||
        (settings.form_mode === "forms" && settings.form_categories.includes(form.category));
      const available = !!knownCount || !settings.known_cards_only;
      const override = Object.hasOwn(overrides, form.id) ? overrides[form.id] : undefined;
      const formTarget = `form:${id}:${form.id}`;
      const reserved = reservedForms.has(formTarget);
      const requested = override ?? (enabled || reserved);
      const allowed = requested && !excluded.has(id);
      const reservedWithoutCard = reserved && allowed && !available;
      const included = allowed && (available || reservedWithoutCard);
      if (
        (allowed && available && (!isBase || override === true)) ||
        (override === false && enabled && (isBase || available))
      ) {
        useForms = true;
      }
      return {
        ...form,
        target_id: formTarget,
        requested,
        included,
        reserved_without_card: reservedWithoutCard,
        known_card: !!knownCount,
        card_count: knownCount,
        favorite: favorites.has(formTarget),
      };
    });
    useForms = forms.length > 1 && useForms;
    for (const form of formViews) {
      // A one-form reservation must not displace a species-wide target.
      form.included = form.included && (useForms || form.reserved_without_card);
      if (form.included) {
        targets.push(
          selectTarget(
            species,
            form,
            groups,
            inventory,
            favorites,
            preference,
            preferredPaintings,
            prepared.catalog_mapped,
          ),
        );
      }
    }
    if (!excluded.has(id) && !useForms && (cardIds.length || !settings.known_cards_only)) {
      targets.push(
        selectTarget(
          species,
          null,
          groups,
          inventory,
          favorites,
          preference,
          preferredPaintings,
          prepared.catalog_mapped,
        ),
      );
    }
    allSpecies.push({
      ...details,
      species_id: id,
      family_dex_number: familyAnchors.get(species.family ?? id),
      forms: formViews,
      group_ids: groups,
      card_count: cardIds.length,
      known_card: !!cardIds.length,
      target_id: targetId,
      favorite: favorites.has(targetId),
    });
  }
  for (const target of targets)
    target.family_dex_number = familyAnchors.get(target.family ?? target.species_id);
  return {
    ...base,
    targets,
    catalog_mapped: prepared.catalog_mapped,
    catalog_languages: prepared.catalog_languages || [],
    species: orderSpecies(allSpecies, settings.display_order, settings.thematic_enabled),
    unmapped_cards: prepared.unmapped_cards,
  };
}
