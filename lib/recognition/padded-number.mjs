import { CORE_LANGUAGES, normalizeNumber } from "./assets.mjs";
import { EXTENDED_FRACTION } from "./number-format.mjs";

// Require agreement between independently placed corner templates. Variations
// within one template can corroborate a reading but cannot count as two.
export function literalPaddedNumber(lines, positions) {
  const regions = new Map();
  for (const [i, line] of lines.entries()) {
    const { side, slot } = positions[i];
    if (!side || !EXTENDED_FRACTION.test(line)) continue;
    if (!regions.has(slot)) regions.set(slot, { side, votes: new Map() });
    const votes = regions.get(slot).votes;
    votes.set(line, (votes.get(line) ?? 0) + 1);
  }
  const consensus = new Map();
  for (const { side, votes } of regions.values()) {
    const [[first, count], [, next = 0] = []] = [...votes].sort((a, b) => b[1] - a[1]);
    if (count < 6) continue;
    // A competing confident reading anywhere in the footer prevents a result.
    if (count < 3 * next) return null;
    const agreement = consensus.get(first) ?? { left: 0, right: 0 };
    agreement[side] += 1;
    consensus.set(first, agreement);
  }
  if (consensus.size !== 1) return null;
  const [[literal, agreement]] = consensus;
  return agreement.left >= 2 || agreement.right >= 2 ? literal : null;
}

export async function matchPaddedPrinting(
  read,
  worldwide,
  observation,
  catalog,
  { selected, setId, minimum, margin, readKnownMark, codes },
) {
  const literal = read.padded;
  const { language, confidence } = observation;
  if (
    !literal ||
    !EXTENDED_FRACTION.test(literal) ||
    !CORE_LANGUAGES.includes(language) ||
    confidence < 0.9 ||
    (selected && language !== selected)
  )
    return null;
  const number = normalizeNumber(literal);
  if (read.general?.value !== literal || (read.corner && read.corner !== number)) return null;
  const anchor = worldwide[0];
  if (
    !anchor?.painting_id ||
    anchor.language !== language ||
    anchor.number !== literal ||
    anchor.similarity < minimum ||
    (setId && anchor.set_id !== setId) ||
    worldwide.some(
      (row) =>
        row.painting_id !== anchor.painting_id && anchor.similarity - row.similarity < margin,
    )
  )
    return null;
  // Check the whole installed art group, including stamped reprints outside
  // the visual shortlist. A user's chosen set cannot break that tie.
  const [matching, conflict] = catalog.number(anchor.painting_id, language, number);
  if (
    !matching ||
    conflict ||
    matching.printing_id !== anchor.printing_id ||
    CORE_LANGUAGES.some(
      (locale) => locale !== language && catalog.number(anchor.painting_id, locale, number).length,
    )
  )
    return null;
  const rows = catalog.textGroup(anchor.painting_id);
  const own = rows.find((row) => row.printing_id === anchor.printing_id);
  const family = anchor.set_id.split("/").at(-1);
  if (!own) return null;
  // Unsupported sibling records lack full numbers in the sidecar. Retain the
  // ambiguity if any foreign print is from this set or its title is unknown.
  if (
    rows.some(
      (row) =>
        row.language !== language &&
        (!own.title ||
          !row.title ||
          row.title === own.title ||
          row.printing_id.split("/")[1] === family),
    )
  )
    return null;
  if (own.title) return anchor;
  // The text sidecar has no title for some prints. A separately read set
  // mark must identify the same language and a unique catalog printing.
  const mark = await readKnownMark?.();
  if (
    !mark ||
    mark.language !== language ||
    codes?.[anchor.set_id] !== mark.code ||
    Object.values(codes).filter((code) => code === mark.code).length !== 1
  )
    return null;
  const [marked, duplicate] = catalog.printedCodeNumber(mark.code, number);
  return !duplicate && marked?.printing_id === anchor.printing_id ? anchor : null;
}
