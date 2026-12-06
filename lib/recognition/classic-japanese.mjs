const kana = /^[\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}ー]+$/u;
const printedLevel = /^lv\s*\.\s*([1-9]\d?)$/iu;
const titleLine =
  /^([\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}ー]+)\s*(?:(lv\s*\.)|(\.))?\s*([1-9]\d?)?$/iu;
const normalize = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .trim();
const good = (read, mean, floor) => read.confidence >= mean && read.minConfidence >= floor;

function parsedTitle(value) {
  const match = titleLine.exec(normalize(value));
  if (!match || Boolean(match[2] || match[3]) !== Boolean(match[4])) return null;
  return { name: match[1], explicit: !!match[2], level: match[4] ?? null };
}

export function classicTitleAnchor(names, expected, otherTitles) {
  expected = normalize(expected);
  if (!kana.test(expected) || [...expected].length < 4) return null;
  const parsed = names.flatMap((read) => {
    const title = parsedTitle(read.text);
    return title ? [{ ...title, read }] : [];
  });
  const rivals = new Set(otherTitles.map(normalize).filter((title) => title !== expected));
  if (parsed.some(({ name, read }) => rivals.has(name) && good(read, 0.9, 0.75))) return null;
  const same = parsed.filter(({ name }) => name === expected);
  if (same.some(({ level, explicit, read }) => (!level || explicit) && good(read, 0.9, 0.75)))
    return { name: expected, proven: true };
  const levels = [
    ...new Set(
      same.filter(({ level, read }) => level && good(read, 0.65, 0.3)).map(({ level }) => level),
    ),
  ];
  return levels.length ? { name: expected, proven: false, levels } : null;
}

export function confirmsClassicLevel(anchor, names, levels) {
  if (!anchor) return false;
  if (anchor.proven) return true;
  const confirmedNames = names.filter(
    (read) => normalize(read.text) === anchor.name && good(read, 0.75, 0.5),
  );
  const visibleLevels = new Set(
    levels
      .filter((read) => good(read, 0.9, 0.7))
      .flatMap((read) => {
        const match = printedLevel.exec(normalize(read.text));
        return match ? [match[1]] : [];
      }),
  );
  return (
    confirmedNames.length >= 2 &&
    visibleLevels.size === 1 &&
    anchor.levels.includes([...visibleLevels][0])
  );
}

function distance(a, b) {
  const left = [...a],
    right = [...b];
  if (Math.abs(left.length - right.length) >= 3) return 3;
  let previous = right.map((_, j) => j + 1);
  previous.unshift(0);
  for (let i = 0; i < left.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < right.length; j++) {
      next.push(
        Math.min(previous[j + 1] + 1, next[j] + 1, previous[j] + Number(left[i] !== right[j])),
      );
    }
    previous = next;
  }
  return Math.min(previous[right.length], 3);
}

function nearestAttack(text, vocabulary) {
  const seen = normalize(text);
  if (!kana.test(seen) || [...seen].length < 5) return null;
  const ranked = vocabulary
    .map((attack) => ({ attack, edit: distance(seen, attack) }))
    .sort((a, b) => a.edit - b.edit);
  const [best, next] = ranked;
  if (!best || [...best.attack].length < 6 || best.edit > 1 || (next && next.edit - best.edit < 2))
    return null;
  return best;
}

function separateRows(a, b) {
  const [top, bottom] = a.band[0] < b.band[0] ? [a.band, b.band] : [b.band, a.band];
  return top[1] < bottom[0] && (bottom[0] + bottom[1] - top[0] - top[1]) / 2 >= 0.08;
}

export function classicJapaneseMoves(roster, lines) {
  const { known, rest } = roster;
  const vocabulary = [...new Set([known, ...rest].flatMap((row) => [...row.attacks]))];
  const readings = lines.flatMap((read) => {
    if (!Array.isArray(read.band) || !good(read, 0.8, 0.4)) return [];
    const match = nearestAttack(read.text, vocabulary);
    return match ? [{ ...match, band: read.band }] : [];
  });
  if (readings.some(({ attack }) => !known.attacks.has(attack))) return false;
  return readings.some((a) =>
    readings.some(
      (b) =>
        a.attack !== b.attack &&
        separateRows(a, b) &&
        !rest.some((other) => other.attacks.has(a.attack) && other.attacks.has(b.attack)),
    ),
  );
}
