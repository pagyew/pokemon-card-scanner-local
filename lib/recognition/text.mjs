import { existsSync } from "node:fs";
import { CORE_LANGUAGES, normalizeNumber } from "./assets.mjs";
import { contrast, gray, planar, resize } from "./pixels.mjs";
import { createSession, infer, readLines } from "./readers.mjs";

const TITLE_REGIONS = [
  [0.1, 0.035, 0.76, 0.105],
  [0.045, 0.017, 0.8, 0.128, true],
];
const INSET_TITLES = [
  [0.13, 0.012, 0.68, 0.08, true],
  [0.13, 0.027, 0.69, 0.095, true],
  [0.21, 0.015, 0.72, 0.086, true],
  [0.12, 0.04, 0.7, 0.111],
];
const HP_REGIONS = [
  [0.67, 0.008, 0.95, 0.079],
  [0.67, 0.02, 0.95, 0.09],
  [0.72, 0.02, 0.93, 0.09],
  [0.77, 0.008, 0.94, 0.079],
  [0.72, 0.008, 0.93, 0.079, true],
];
const NUMBER_REGIONS = [
  [0.13, 0.923, 0.31, 0.961],
  [0.13, 0.942, 0.32, 0.981],
  [0.13, 0.959, 0.33, 0.997],
  [0.08, 0.921, 0.34, 0.967, true],
  [0.08, 0.944, 0.34, 0.991, true],
  [0.66, 0.923, 0.97, 0.97],
  [0.66, 0.946, 0.97, 0.994, true],
];
const FULL_NUMBER = /(?<![\p{L}\p{N}])\d{1,3}\s*\/\s*\d{1,3}(?![\p{L}\p{N}])/gu;
const key = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const phrase = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, " ")
    .replace(
      /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu,
      "",
    );
const reliable = (read) => read.confidence >= 0.7 && read.minConfidence >= 0.3;
const result = (card, candidates, evidence = card.printing_id) => ({
  status: "art",
  candidates: [
    card,
    ...candidates.filter(
      (item) => item.printing_id !== card.printing_id && item.language === card.language,
    ),
  ],
  reason: "printing_unconfirmed",
  print_evidence: evidence,
});

function crop(image, region) {
  const [x, y, right, bottom, adjusted] = region;
  const box = [x, y, right, bottom].map((value, i) =>
    Math.round(value * (i % 2 ? image.height : image.width)),
  );
  const resized = resize(image, Math.max(1, box[2] - box[0]), Math.max(1, box[3] - box[1]), box);
  return adjusted ? contrast(gray(resized)) : resized;
}

function localizedTitle(reads, card) {
  const title = key(card.name);
  if (title.length < 2 || (card.language !== "en" && /^[a-z0-9]+$/u.test(title))) return false;
  const strong = new Set(
    reads
      .filter((read) => read.confidence >= 0.9 && read.minConfidence >= 0.75)
      .map((read) => key(read.text)),
  );
  if (strong.size) return strong.size === 1 && strong.has(title);
  const matching = reads.filter((read) => read.confidence >= 0.75 && key(read.text) === title);
  return matching.length >= 2 && matching.some((read) => read.confidence >= 0.9);
}

function consensusTitle(reads) {
  const found = new Map();
  for (const read of reads) {
    const title = key(read.text);
    if (title.length < 3 || read.confidence < 0.78 || read.minConfidence < 0.52) continue;
    if (!found.has(title)) found.set(title, []);
    found.get(title).push(read);
  }
  const accepted = [...found.values()].filter(
    (items) => items.length >= 2 && items.some((item) => item.confidence >= 0.86),
  );
  return accepted.length === 1
    ? accepted[0].toSorted((a, b) => b.confidence - a.confidence)[0].text
    : null;
}

function consensusHp(reads) {
  const votes = new Map();
  for (const read of reads) {
    if (read.confidence < 0.88 || read.minConfidence < 0.75) continue;
    const match = read.text
      .normalize("NFKC")
      .trim()
      .match(/^(?:hp\s*|[-–—]\s*)?([0-9]{2,3})(?:\s*hp)?$/iu);
    const hp = match ? Number(match[1]) : 0;
    if (hp >= 20 && hp <= 500 && hp % 10 === 0) votes.set(hp, (votes.get(hp) ?? 0) + 1);
  }
  return votes.size === 1 && votes.values().next().value >= 2 ? votes.keys().next().value : null;
}

function standaloneMove(move) {
  return (
    move.split(" ").filter((token) => token.length >= 2).length >= 2 ||
    /^\p{Script_Extensions=Han}{4,}$/u.test(move) ||
    /^[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]{4,}$/u.test(
      move,
    )
  );
}

function findTextPrint(rows, title, moves, minMoves) {
  if (!rows.length || rows.some((row) => !row.title)) return null;
  const matching = rows
    .filter((row) => title.has(phrase(row.title)))
    .map((row) => ({
      ...row,
      attacks: new Set(row.moves ? JSON.parse(row.moves).map(phrase) : []),
    }));
  if (
    new Set(matching.map((row) => phrase(row.title))).size !== 1 ||
    matching.some((row) => !row.attacks.size)
  )
    return null;
  const words = new Set(matching.flatMap((row) => [...row.attacks]));
  const attested = [...moves].filter((move) => words.has(move));
  if (attested.length < minMoves || (attested.length < 2 && !attested.some(standaloneMove)))
    return null;
  const eligible = matching.filter((row) => attested.every((move) => row.attacks.has(move)));
  return eligible.length === 1 ? eligible[0] : null;
}

function completeMoves(row) {
  if (!row?.printing_id || !row.language || !phrase(row.title) || !row.moves) return null;
  try {
    const moves = JSON.parse(row.moves);
    if (
      !Array.isArray(moves) ||
      !moves.length ||
      moves.some((move) => typeof move !== "string" || !phrase(move))
    )
      return null;
    return new Set(moves.map(phrase));
  } catch {
    return null;
  }
}

export function englishPrintProof(target, rows, catalog, read, candidates) {
  if (target.language !== "en" || !target.painting_id) return null;
  const [sole, duplicate] = catalog.siblings(target.painting_id, "en", 2);
  if (sole?.printing_id !== target.printing_id || duplicate) return null;
  const english = rows.filter((row) => row.language === "en");
  if (english.length !== 1 || english[0].printing_id !== target.printing_id) return null;
  const title = phrase(target.name);
  if (!title || title !== phrase(english[0].title)) return null;
  const peers = rows.map((row) => ({ ...row, attacks: completeMoves(row) }));
  if (peers.some((row) => !row.attacks)) return null;
  const own = peers.find((row) => row.printing_id === target.printing_id);
  const rivals = peers.filter((row) => row.printing_id !== target.printing_id);
  const moves = [...own.attacks];
  const pairs = [];
  for (const [i, first] of moves.entries())
    for (const second of moves.slice(i + 1))
      if (
        !rivals.some((row) => {
          const shared = Number(row.attacks.has(first)) + Number(row.attacks.has(second));
          return shared === 2 || (shared === 1 && row.attacks.size < own.attacks.size);
        })
      )
        pairs.push([first, second]);
  if (!pairs.length) return null;

  const expected = normalizeNumber(target.number);
  if (
    !expected ||
    [read.corner, read.padded].some(
      (raw) =>
        raw && ![expected, normalizeNumber(target.number_short)].includes(normalizeNumber(raw)),
    )
  )
    return null;
  const value = read.general?.votes >= 5 ? normalizeNumber(read.general.value) : "";
  if (value && value !== expected) {
    const [digits, total] = value.split("/");
    if (total && total === expected.split("/")[1]) return null;
    const known =
      candidates.some(
        (row) =>
          row.printing_id !== target.printing_id &&
          [row.number, row.number_short].some(
            (number) => number && normalizeNumber(number) === value,
          ),
      ) ||
      CORE_LANGUAGES.some((language) =>
        catalog
          .number(target.painting_id, language, value)
          .some((row) => row.printing_id !== target.printing_id),
      );
    if (known || (!total && digits !== expected.split("/")[0])) return null;
  }
  return {
    title,
    pairs,
    foreignTitles: new Set(rivals.map((row) => phrase(row.title)).filter((name) => name !== title)),
  };
}

const literalRead = (read) => read.confidence >= 0.9 && read.minConfidence >= 0.7;

export function readsEnglishTitle({ title, foreignTitles }, regions) {
  const all = regions.filter(literalRead).map((read) => phrase(read.text));
  return (
    !all.some((read) => foreignTitles.has(read)) && all.filter((read) => read === title).length >= 2
  );
}

export function readsEnglishAttacks({ pairs }, reads) {
  const words = new Set(
    reads
      .filter((read) => read.confidence >= 0.9 && read.minConfidence >= 0.75)
      .map((read) => phrase(read.text)),
  );
  return pairs.some((pair) => pair.every((attack) => words.has(attack)));
}

// This fallback uses the same-image CTC number as exactly one piece of evidence.
// A literal localized title and distinct attacks independently identify the locale.
export function localeFromPrintedText(rows, expected, titles, lines) {
  if (
    !rows.length ||
    rows.some((row) => !row.title || !row.moves) ||
    rows.filter((row) => row.language === expected.language).length !== 1 ||
    !localizedTitle(titles, expected)
  ) {
    return null;
  }
  const translations = rows.map((row) => ({
    ...row,
    attacks: new Set(JSON.parse(row.moves).map(key).filter(Boolean)),
  }));
  const target = translations.find((row) => row.printing_id === expected.printing_id);
  if (!target || translations.some((row) => row.attacks.size === 0)) return null;

  const known = new Set(translations.flatMap((row) => [...row.attacks]));
  const attested = new Set(
    lines
      .filter((read) => read.confidence >= 0.9 && read.minConfidence >= 0.75)
      .map((read) => key(read.text))
      .filter((move) => known.has(move)),
  );
  if (attested.size < 2 || [...attested].some((move) => !target.attacks.has(move))) return null;

  // A different title never makes shared attack wording proof of a locale.
  const sameWording = translations.some(
    (row) =>
      row.printing_id !== target.printing_id &&
      [...attested].every((move) => row.attacks.has(move)),
  );
  return sameWording ? null : target.language;
}

function components(mask, width, height) {
  const visited = new Uint8Array(mask.length);
  const todo = new Int32Array(mask.length);
  const boxes = [];
  for (let position = 0; position < mask.length; position++) {
    if (visited[position] || mask[position] < 0.3) continue;
    let next = 0,
      end = 1,
      high = 0,
      left = width,
      top = height,
      right = 0,
      bottom = 0;
    todo[0] = position;
    visited[position] = 1;
    while (next < end) {
      const p = todo[next++],
        x = p % width,
        y = Math.floor(p / width);
      high = Math.max(high, mask[p]);
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      for (let dy = -1; dy <= 1; dy++) {
        if (y + dy < 0 || y + dy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width) continue;
          const i = p + dy * width + dx;
          if (!visited[i] && mask[i] >= 0.3) {
            visited[i] = 1;
            todo[end++] = i;
          }
        }
      }
    }
    const h = bottom - top,
      w = right - left;
    if (high >= 0.58 && w >= 12 && h >= 4 && w >= 1.35 * h) boxes.push([left, top, right, bottom]);
  }
  return boxes;
}

function joinedLines(boxes, width) {
  const joined = [];
  for (const [left, top, initialRight, bottom] of boxes) {
    let y1 = top,
      right = initialRight,
      y2 = bottom;
    for (let step = 1; step < 5; step++) {
      const height = y2 - y1;
      const neighbor = boxes.find(
        ([x, y, maxX, maxY]) =>
          x - right >= -0.4 * height &&
          x - right <= 0.8 * height &&
          maxX > right &&
          maxX - left <= width * 0.8 &&
          Math.abs(y + maxY - top - bottom) <= 0.7 * height &&
          maxY - y >= 0.6 * height &&
          maxY - y <= 1.5 * height,
      );
      if (!neighbor) break;
      const [, candidateY, candidateRight, candidateBottom] = neighbor;
      right = candidateRight;
      y1 = Math.min(y1, candidateY);
      y2 = Math.max(y2, candidateBottom);
      joined.push([left, y1, right, y2]);
    }
  }
  return [...new Map(joined.map((box) => [box.join(","), box])).values()];
}

export class PrintedText {
  constructor(files, catalog, alphabet) {
    this.files = files;
    this.catalog = catalog;
    this.alphabet = alphabet;
  }

  recognizer() {
    return (this.ocr ??= createSession(this.files.textRecognizer, 2));
  }

  async lines(image, regions) {
    return readLines(
      await this.recognizer(),
      this.alphabet,
      regions.map((region) => crop(image, region)),
    );
  }

  async bodyLines(upright) {
    if (!existsSync(this.files.textDetector)) return [];
    const section = crop(upright, [0.04, 0.4, 0.96, 0.89]);
    const width = 832;
    const height = Math.max(32, Math.round((width * section.height) / section.width / 32) * 32);
    const pixels = resize(section, width, height, undefined, true);
    const input = planar(pixels, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225], true);
    const [mask] = await infer(
      await (this.detector ??= createSession(this.files.textDetector, 2)),
      input,
      [1, 3, height, width],
    );
    const [, , h, w] = mask.dims;
    const boxes = components(mask.data, w, h)
      .map(([x, y, right, bottom]) => {
        const dx = Math.max((bottom - y) * 0.6, 5),
          dy = Math.max((bottom - y) * 0.4, 5);
        return [
          Math.max(0, (x - dx) / w),
          Math.max(0, (y - dy) / h),
          Math.min(1, (right + dx) / w),
          Math.min(1, (bottom + dy) / h),
        ];
      })
      .filter(([x, y, right, bottom]) => x <= 0.73 && right - x <= 0.8 && right > x && bottom > y)
      .sort((a, b) => a[1] - b[1] || a[0] - b[0])
      .slice(0, 24);
    return this.lines(section, [...boxes, ...joinedLines(boxes, 1).slice(0, 8)]);
  }

  async freeNumber(card, corroboration) {
    const votes = new Map();
    const readings = await this.lines(card, NUMBER_REGIONS);
    for (const reading of readings) {
      if (reading.confidence < 0.9 || reading.minConfidence < 0.55) continue;
      const found = reading.text.normalize("NFKC").match(FULL_NUMBER) ?? [];
      if (found.length === 1) {
        const value = normalizeNumber(found[0]);
        votes.set(value, (votes.get(value) ?? 0) + 1);
      }
    }
    if (votes.size !== 1) return null;
    const [[value, count]] = votes;
    return count >= 2 || value === corroboration ? value : null;
  }

  async printedLocale(upright, target) {
    const rows = this.catalog.textGroup(target.painting_id);
    if (!rows.length || rows.filter((row) => row.language === target.language).length !== 1)
      return null;
    const titles = await this.lines(upright, INSET_TITLES);
    if (!localizedTitle(titles, target)) return null;
    return localeFromPrintedText(rows, target, titles, await this.bodyLines(upright));
  }

  async resolve(card, decision, candidates, language, selected, read, detectorConfidence) {
    if (
      !["no_confident_match", "printing_unconfirmed", "check_language", "choose_printing"].includes(
        decision.reason,
      )
    )
      return null;
    const best = candidates[0];
    if (!best?.painting_id) return null;
    const rival = candidates.find((row) => row.painting_id !== best.painting_id)?.similarity ?? 0;
    const margin = best.similarity - rival;
    const observed = language.confidence >= 0.85 ? language.language : null;
    let names;
    let body;
    if (
      decision.status === "art" &&
      best.language === "en" &&
      best.similarity >= 0.9 &&
      margin >= 0.12 &&
      detectorConfidence >= 0.7 &&
      (!selected || selected === "en") &&
      (!observed || observed === "en")
    ) {
      const proof = englishPrintProof(
        best,
        this.catalog.textGroup(best.painting_id),
        this.catalog,
        read,
        candidates,
      );
      if (proof) {
        names = await this.lines(card, TITLE_REGIONS);
        const inset = await this.lines(card, INSET_TITLES);
        if (readsEnglishTitle(proof, [...names, ...inset])) {
          body = await this.bodyLines(card);
          if (readsEnglishAttacks(proof, body)) {
            const exact = result(best, candidates);
            return { status: "exact", candidates: exact.candidates, reason: null };
          }
        }
      }
    }
    if (
      decision.status === "art" &&
      CORE_LANGUAGES.includes(language.language) &&
      language.confidence >= 0.8 &&
      (!selected || language.language === selected)
    ) {
      const local = this.catalog.siblings(decision.candidates[0].painting_id, language.language, 2);
      if (local.length === 1) {
        const direct = candidates.find((row) => row.printing_id === local[0].printing_id);
        if (
          direct?.similarity >= 0.9 &&
          (!read.corner || read.corner === normalizeNumber(direct.number))
        ) {
          names ??= await this.lines(card, TITLE_REGIONS);
          if (localizedTitle(names, direct)) return result(direct, candidates);
        }
      }
    }
    const strong = best.similarity >= 0.88 && margin >= 0.06;
    if (!strong && (best.similarity < 0.82 || margin < 0.15 || detectorConfidence < 0.65))
      return null;
    const rows = this.catalog.textGroup(best.painting_id);
    if (!rows.length || rows.some((row) => !row.title)) return null;
    names ??= await this.lines(card, TITLE_REGIONS);
    const title = new Set(names.filter(reliable).map((reading) => phrase(reading.text)));
    if (!rows.some((row) => title.has(phrase(row.title)))) return null;
    const moves = new Set(
      (body ?? (await this.bodyLines(card)))
        .filter(reliable)
        .map((reading) => phrase(reading.text)),
    );
    const resolved = findTextPrint(rows, title, moves, strong ? 1 : 2);
    if (
      !resolved ||
      (selected && selected !== resolved.language) ||
      (observed && observed !== resolved.language)
    )
      return null;
    const direct = candidates.find(
      (row) =>
        row.painting_id === best.painting_id &&
        row.printing_id === resolved.printing_id &&
        best.similarity - row.similarity < 0.06,
    );
    if (!direct) return null;
    const number = normalizeNumber(direct.number);
    if (
      read.corner &&
      read.corner !== number &&
      (read.corner.split("/")[0] !== number.split("/")[0] ||
        this.catalog.number(direct.painting_id, direct.language, read.corner).length)
    )
      return null;
    return result(direct, candidates);
  }
}

export async function headerEvidence(
  runtime,
  text,
  upright,
  detected,
  observation,
  selected,
  read,
  original,
) {
  const language = observation.language;
  if (
    !runtime.catalog.hp ||
    observation.confidence < 0.9 ||
    !CORE_LANGUAGES.includes(language) ||
    (selected && selected !== language) ||
    detected.confidence < 0.68
  )
    return null;
  const title = consensusTitle(await text.lines(upright, [...INSET_TITLES, ...TITLE_REGIONS]));
  if (!title || language !== "ja" || !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(title))
    return null;
  const hp = consensusHp(await text.lines(upright, HP_REGIONS));
  if (hp === null) return null;
  const records = runtime.catalog.named(language, title);
  if (!records.length || records.length >= 100) return null;
  const matching = new Map(
    records.filter((card) => key(card.name) === key(title)).map((card) => [card.printing_id, card]),
  );
  if (!matching.size) return null;
  const inset = crop(upright, [0, 0, 1, 0.96]);
  const features = await runtime.embed([upright, inset]);
  const allowed = new Set(matching.keys());
  const views = [];
  for (const feature of features) {
    const ranked = (await runtime.index.rank(feature, 12, language, null, allowed)).core;
    const best = ranked[0],
      painting = matching.get(best?.printingId)?.painting_id;
    const rival =
      ranked.find((row) => matching.get(row.printingId)?.painting_id !== painting)?.similarity ?? 0;
    if (
      !painting ||
      best.similarity < 0.76 ||
      best.similarity - rival < 0.1 ||
      (views.length && views[0].printingId !== best.printingId)
    )
      return null;
    views.push(best);
  }
  if ((views[0].similarity + views[1].similarity) / 2 < 0.78) return null;
  const winner = matching.get(views[0].printingId);
  const similarity = Math.max(...views.map((row) => row.similarity));
  if (
    original.some(
      (row) => row.painting_id !== winner.painting_id && row.similarity >= similarity - 0.03,
    ) ||
    runtime.catalog.hitPoints(winner.printing_id) !== hp ||
    (read.corner && normalizeNumber(winner.number) !== read.corner)
  )
    return null;
  const siblings = runtime.catalog.siblings(winner.painting_id, language, 2);
  return siblings.length === 1 && siblings[0].printing_id === winner.printing_id
    ? result({ ...winner, similarity }, [])
    : null;
}
