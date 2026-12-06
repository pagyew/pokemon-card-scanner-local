import { isSinglePokemonCard } from "./card-eligibility.mjs";

const catalogAliases = new Map([
  ["555:galar", "555:galar-standard"],
  ["678:male-mega", "678:mega-male"],
  ["678:female-mega", "678:mega-female"],
]);
// The official Lycanroc-GX Box description identifies the promo as Midday Form.
// https://www.pokemon.com/uk/pokemon-tcg/product-gallery/lycanroc-gx-box
// Both Neo Discovery cards explicitly say Unown [A] on the card.
const verifiedPrints = new Map([
  ["english/sm-black-star-promos/sm14", "745:midday"],
  ["english/neo-discovery/14", "201:a"],
  ["english/neo-discovery/33", "201:a"],
]);

export const canonicalCatalogForm = (id) => catalogAliases.get(id) ?? id;

export function dexCardEvidence(card) {
  if (!isSinglePokemonCard(card)) return null;
  const formIds = (card.species_forms ?? []).map(canonicalCatalogForm);
  const [id] = formIds[0]?.split(":") ?? card.species_ids;
  const speciesId = Number(id);
  if (!Number.isSafeInteger(speciesId) || speciesId < 1) return null;
  const verified = verifiedPrints.get(card.printing_id);
  return {
    speciesId,
    formIds: !formIds.length && verified?.startsWith(speciesId + ":") ? [verified] : formIds,
  };
}

export function supportsForm(evidence, form) {
  const { speciesId, formIds } = evidence;
  if (!formIds.length) return form.category === "base" && form.id === "base";
  return (
    formIds.includes(canonicalCatalogForm(`${speciesId}:${form.id}`)) ||
    (form.category === "base" && formIds.includes(String(speciesId)))
  );
}
