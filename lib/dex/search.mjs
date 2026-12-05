export const matchesQuery = (species, query) => {
  if (!query) return true;
  const digits = query.replace(/^#|^№\s*/u, "");
  if (/^\d+$/.test(digits))
    return (
      String(species.dex_number ?? species.species_id)
        .padStart(4, "0")
        .startsWith(digits.padStart(4, "0")) ||
      String(species.dex_number).startsWith(String(Number(digits)))
    );
  return [
    species.name,
    ...Object.values(species.names || {}),
    ...(species.forms || []).map((form) => form.name),
  ].some((name) => typeof name === "string" && name.toLocaleLowerCase().includes(query));
};
