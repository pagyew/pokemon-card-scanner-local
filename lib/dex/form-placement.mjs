export function formPlacement(form, { target, generalTarget, knownOnly, included, override }) {
  if (target) return form.reserved_without_card ? "reserved" : "included";
  if (included && form.requested && knownOnly && !form.known_card && override === true)
    return "waiting_for_card";
  if (form.category === "base" && generalTarget && override !== true) return "species";
  return "excluded";
}
