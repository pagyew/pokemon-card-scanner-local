// A binder pocket represents one species, including multi-piece cards such as V-UNION.
export function isSinglePokemonCard(card) {
  if (!card || (card.card_type && card.card_type !== "pokemon")) return false;
  const ids = new Set(
    [
      ...(card.species_ids || []),
      ...(card.species_forms || []).map((form) => String(form).split(":")[0]),
    ].map(String),
  );
  return (
    ids.size === 1 &&
    !/[&＆]|\bTAG\s+TEAM\b/i.test([card.english_name, card.name].filter(Boolean).join(" "))
  );
}
