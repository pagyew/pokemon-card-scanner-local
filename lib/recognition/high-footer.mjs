import { normalizeNumber } from "./assets.mjs";
import { EXTENDED_FRACTION } from "./number-format.mjs";
import { readNumber, readSetMark } from "./readers.mjs";

const NUMBER_SLOTS = [
  { cx: 0.19, cy: 0.881, w: 0.1, h: 0.0149 },
  { cx: 0.17, cy: 0.886, w: 0.145, h: 0.018 },
];
const CODE_SLOTS = [
  { cx: 0.077, cy: 0.88, w: 0.0544, h: 0.02 },
  { cx: 0.1, cy: 0.886, w: 0.0515, h: 0.0193 },
];
const CROPS = [
  [0.126, 0.866, 0.29, 0.893],
  [0.126, 0.876, 0.29, 0.903],
];
const FRACTION = /^(\d{3}\/\d{3})(?![\d/])/u;
const expectedRegion = new Set(["zh-Hans"]);

export function eligibleHighFooter(decision, candidates, locale, oldNumber, catalog) {
  const best = candidates[0];
  return (
    decision.status === "art" &&
    decision.reason === "printing_unconfirmed" &&
    expectedRegion.has(locale.language) &&
    locale.confidence >= 0.9 &&
    !oldNumber.corner &&
    best?.painting_id &&
    best.similarity >= 0.92 &&
    best.language === locale.language &&
    decision.candidates[0]?.painting_id === best.painting_id &&
    candidates.every(
      (row) => row.painting_id === best.painting_id || best.similarity - row.similarity >= 0.06,
    ) &&
    catalog.siblings(best.painting_id, locale.language, 2).length === 2
  );
}

export function readHighFraction(rows) {
  const values = rows.map((row) => {
    const glyphs = row.glyphs.filter(([value]) => value.trim());
    const match = glyphs
      .map(([symbol]) => symbol)
      .join("")
      .match(FRACTION);
    if (!match) return null;
    const scores = glyphs.slice(0, match[1].length).map(([, confidence]) => confidence);
    if (
      scores.length !== match[1].length ||
      scores.some((score) => score < 0.65) ||
      scores.reduce((sum, score) => sum + score, 0) / scores.length < 0.88
    )
      return null;
    return normalizeNumber(match[1]);
  });
  return values.length === 2 && values[0] && values[0] === values[1] ? values[0] : null;
}

export function highMatch({ number, mark, settings, catalog, expected, observation }) {
  if (!mark?.language || observation.language !== mark.language) return null;
  const sets = Object.entries(settings.codes).filter(([, code]) => mark.code === code);
  if (sets.length !== 1) return null;
  const [setId] = sets[0];
  const matches = catalog.printedCodeNumber(mark.code, number);
  if (
    matches.length !== 1 ||
    EXTENDED_FRACTION.test(matches[0].number) ||
    matches[0].painting_id !== expected ||
    matches[0].language !== mark.language ||
    matches[0].set_id !== setId
  )
    return null;
  return matches[0];
}

export async function fromHighFooter({
  upright,
  text,
  catalog,
  files,
  models,
  expected,
  observation,
  observeMark,
}) {
  const pp = readHighFraction(await text.lines(upright, CROPS));
  if (!pp) return null;
  const read = await readNumber(models.number, upright, { ...files.numbers, slots: NUMBER_SLOTS });
  if (read.corner !== pp || read.general?.value !== pp || read.general.votes < 10) return null;
  const mark = await readSetMark(models.corner, upright, { ...files.corners, slots: CODE_SLOTS });
  observeMark?.(mark);
  return highMatch({ number: pp, mark, settings: files.corners, catalog, expected, observation });
}
