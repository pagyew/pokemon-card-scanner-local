import { dexCardEvidence } from "./form-evidence.mjs";

function nationalNumber(card) {
  if (
    (card?.species_ids != null && !Array.isArray(card.species_ids)) ||
    (card?.species_forms != null &&
      (!Array.isArray(card.species_forms) ||
        card.species_forms.some((form) => typeof form !== "string")))
  )
    return null;
  return dexCardEvidence(card)?.speciesId ?? null;
}

export function orderSessionCopies(copies) {
  return copies
    .map((copy, index) => ({
      copy,
      number: nationalNumber(copy.card),
      position: index + 1,
    }))
    .sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.position - b.position);
}
