import { isSinglePokemonCard } from "../dex/card-eligibility.mjs";
const regionalForms = new Set(["alola", "galar", "hisui", "paldea"]);
const cosmeticSpecies = new Set([
  412, 422, 423, 585, 586, 664, 665, 666, 669, 670, 671, 676, 774, 869, 925, 978,
]);
const miniorColors = new Set(["orange", "yellow", "green", "blue", "indigo", "violet"]);
const pikachuCostumes = new Set(["cosplay", "rock-star", "belle", "pop-star", "phd", "libre"]);
const evidenceCategories = new Set([
  "mega",
  "primal",
  "regional",
  "costume",
  "cosmetic",
  "alternate",
  "gigantamax",
]);
const catalogAliases = new Map([
  ["555:galar", "galar-standard"],
  ["678:male-mega", "mega-male"],
  ["678:female-mega", "mega-female"],
]);
// Official Lycanroc-GX Box description identifies the promo as Midday Form:
// https://www.pokemon.com/uk/pokemon-tcg/product-gallery/lycanroc-gx-box
// Both Neo Discovery cards explicitly say Unown [A] on the card.
const confirmedForms = new Map([
  ["english/sm-black-star-promos/sm14", "745:midday"],
  ["english/neo-discovery/14", "201:a"],
  ["english/neo-discovery/33", "201:a"],
]);

function collectorCategory(dex, key) {
  if (dex === 744 && key === "own-tempo") return "battle";
  if (dex === 201) return "alternate"; // Unown letters change silhouette.
  if (dex === 774 && miniorColors.has(key)) return "cosmetic"; // Same silhouette as Red Core.
  return null;
}

function category(dex, key, row, isBase) {
  if (isBase) return "base";
  const exception = collectorCategory(dex, key);
  if (exception) return exception;
  if (key === "gmax" || key.endsWith("-gmax")) return "gigantamax";
  if (row.is_mega === "1") return "mega";
  if (key === "primal") return "primal";
  if (regionalForms.has(key.split("-")[0])) return "regional";
  if (pikachuCostumes.has(key) || key.endsWith("-cap")) return "costume";
  if (row.is_battle_only === "1") return "battle";
  if (cosmeticSpecies.has(dex)) return "cosmetic";
  return "alternate";
}

function append(map, id, value) {
  if (!map.has(id)) map.set(id, []);
  map.get(id).push(value);
}

function byId(rows) {
  return new Map(rows.map((row) => [row.id, row]));
}

function typeSlots(rows, key, typeNames) {
  const groups = new Map();
  for (const row of rows) append(groups, row[key], row);
  return new Map(
    Array.from(groups, ([id, slots]) => [
      id,
      slots
        .sort((a, b) => Number(a.slot) - Number(b.slot))
        .map((row) => typeNames.get(row.type_id).identifier),
    ]),
  );
}

function title(identifier) {
  return identifier.replaceAll("-", " ").replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

export function nationalDex(tables) {
  const supportedNames = new Set(["en", "ja", "zh-hans", "zh-hant"]);
  const languages = new Map(
    tables.languages
      .filter((row) => supportedNames.has(row.identifier))
      .map((row) => [row.id, row.identifier]),
  );
  const speciesRows = byId(tables.pokemon_species);
  const numberOf = new Map(
    tables.pokemon_dex_numbers
      .filter((row) => row.pokedex_id === "1")
      .map((row) => [row.species_id, Number(row.pokedex_number)]),
  );
  const names = new Map();
  for (const row of tables.pokemon_species_names) {
    const language = languages.get(row.local_language_id);
    if (!language) continue;
    if (!names.has(row.pokemon_species_id)) names.set(row.pokemon_species_id, {});
    names.get(row.pokemon_species_id)[language] = row.name;
  }
  const formNames = new Map(
    tables.pokemon_form_names
      .filter((row) => languages.get(row.local_language_id) === "en" && row.form_name)
      .map((row) => [row.pokemon_form_id, row.form_name]),
  );
  const pokemon = byId(tables.pokemon);
  const types = byId(tables.types);
  const varietyTypes = typeSlots(tables.pokemon_types, "pokemon_id", types);
  const formTypes = typeSlots(tables.pokemon_form_types, "pokemon_form_id", types);
  const formsBySpecies = new Map();
  const formsById = new Map();
  for (const row of tables.pokemon_forms) {
    const variety = pokemon.get(row.pokemon_id);
    if (!variety) throw new Error(`Missing PokéAPI variety: ${row.pokemon_id}`);
    const dex = numberOf.get(variety.species_id);
    if (dex === undefined) continue;
    const id = row.form_identifier || "base";
    const form = {
      id,
      name: formNames.get(row.id) || (id === "base" ? "Standard" : title(id)),
      category: category(dex, id, row, row.is_default === "1" && variety.is_default === "1"),
      order: Number(row.form_order),
      types: formTypes.get(row.id) ?? varietyTypes.get(row.pokemon_id) ?? [],
      pokemon_form_id: Number(row.id),
      pokemon_id: Number(row.pokemon_id),
      source: "pokeapi",
    };
    append(formsBySpecies, variety.species_id, form);
    formsById.set(row.id, form);
  }

  const edges = new Map();
  for (const row of tables.pokemon_evolution) {
    const species = row.evolved_species_id;
    const parent = numberOf.get(speciesRows.get(species)?.evolves_from_species_id);
    if (parent === undefined || !numberOf.has(species)) continue;
    const edge = {
      parent,
      parent_form_id: formsById.get(row.required_pokemon_form_id)?.id ?? null,
      form_id: formsById.get(row.evolved_pokemon_form_id)?.id ?? null,
      minimum_level: row.minimum_level ? Number(row.minimum_level) : null,
      time_of_day: row.time_of_day || null,
    };
    if (
      !edges
        .get(species)
        ?.some((prior) => Object.keys(edge).every((key) => prior[key] === edge[key]))
    )
      append(edges, species, edge);
  }

  return [...numberOf]
    .sort((a, b) => a[1] - b[1])
    .map(([id, dex]) => {
      const row = speciesRows.get(id);
      let root = id;
      let stage = 0;
      while (speciesRows.get(root)?.evolves_from_species_id) {
        root = speciesRows.get(root).evolves_from_species_id;
        if (++stage > speciesRows.size) throw new Error(`Cycle in PokéAPI evolutions: ${id}`);
      }
      const forms = new Map();
      for (const form of (formsBySpecies.get(id) ?? []).sort(
        (a, b) =>
          Number(a.category !== "base") - Number(b.category !== "base") ||
          a.order - b.order ||
          a.pokemon_form_id - b.pokemon_form_id,
      )) {
        if (!forms.has(form.id)) forms.set(form.id, form);
      }
      const base = [...forms.values()].find((form) => form.category === "base");
      if (!base) throw new Error(`No default PokéAPI form for National Dex #${dex}`);
      const localized = names.get(id) ?? {};
      return {
        species_id: dex,
        dex_number: dex,
        identifier: row.identifier,
        name: localized.en || title(row.identifier),
        names: localized,
        generation: Number(row.generation_id),
        family: numberOf.get(root),
        parent: numberOf.get(row.evolves_from_species_id) ?? null,
        stage,
        types: base.types,
        evolutions: edges.get(id) ?? [],
        forms: [...forms.values()],
        form_cards: {},
        card_ids: [],
      };
    });
}

function augmentForms(species, corpusSpecies) {
  const aliases = new Map();
  const corpus = new Map(corpusSpecies.map((entry) => [entry.dex, entry]));
  for (const entry of species) {
    const dex = entry.species_id;
    const forms = new Map(entry.forms.map((form) => [form.id, form]));
    aliases.set(String(dex), entry.forms.find((form) => form.category === "base").id);
    for (const key of forms.keys()) aliases.set(`${dex}:${key}`, key);
    let order = Math.max(...entry.forms.map((form) => form.order));
    for (const source of corpus.get(dex)?.forms ?? []) {
      const prefix = source.id.indexOf(":");
      if (prefix < 0 || prefix === source.id.length - 1) continue;
      const key = catalogAliases.get(source.id) ?? source.id.slice(prefix + 1);
      const knownCategory = evidenceCategories.has(source.category);
      const existing = forms.get(key);
      if (!existing) {
        const form = {
          id: key,
          name: source.name,
          category: knownCategory ? source.category : "alternate",
          order: ++order,
          types: entry.types,
          source: "cardcorpus",
        };
        forms.set(key, form);
        entry.forms.push(form);
      } else if (knownCategory && existing.category !== "base" && !collectorCategory(dex, key)) {
        existing.category = source.category;
      }
      aliases.set(source.id, key);
    }
  }
  return aliases;
}

export function linkDex(species, corpusSpecies, cards) {
  const aliases = augmentForms(species, corpusSpecies);
  const byDex = new Map(species.map((entry) => [entry.species_id, entry]));
  let unmapped = 0;
  const forms = new Set();
  for (const card of cards) {
    if (!isSinglePokemonCard(card)) continue;
    const formsByDex = new Map();
    for (const id of card.species_forms) {
      const [dex] = id.split(":", 1);
      if (/^[0-9]+$/.test(dex)) append(formsByDex, Number(dex), id);
    }
    let missing = false;
    for (const dex of new Set([...card.species_ids, ...formsByDex.keys()])) {
      const entry = byDex.get(dex);
      if (!entry) {
        missing = true;
        continue;
      }
      entry.card_ids.push(card.printing_id);
      let evidence = formsByDex.get(dex);
      if (!evidence) {
        const confirmed = confirmedForms.get(card.printing_id);
        if (confirmed?.startsWith(dex + ":")) evidence = [confirmed];
        else if (entry.forms.length === 1 || aliases.get(String(dex)) === "base")
          evidence = [String(dex)];
        // A game default alone cannot identify a named form or pattern.
        else continue;
      }
      const keys = new Set();
      for (const id of evidence) {
        const key = aliases.get(id);
        if (key === undefined) {
          forms.add(id);
          missing = true;
        } else keys.add(key);
      }
      for (const key of keys) (entry.form_cards[key] ??= []).push(card.printing_id);
    }
    if (missing) unmapped++;
  }
  return { unmapped_cards: unmapped, unmapped_form_ids: [...forms].sort() };
}
