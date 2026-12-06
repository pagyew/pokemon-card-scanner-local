import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  CORE_LANGUAGES,
  LocalCatalog,
  PrintIndex,
  ScannerUnavailable,
  VisualIndex,
  normalizeLanguage,
  normalizeNumber,
  paths,
} from "./assets.mjs";
import { area, coverage, cutOff, decodeBoxes, detectorInput, edgeLength } from "./geometry.mjs";
import { InvalidFrame, decodeImage, matcherPixels, planar, resize, warp } from "./pixels.mjs";
import {
  createSession,
  dot,
  infer,
  onnxAlphabet,
  orientationScore,
  readLanguage,
  readNumber,
  readSetMark,
  unitVector,
} from "./readers.mjs";
import { PrintedText, headerEvidence } from "./text.mjs";
import { withScanDiagnostic } from "./diagnostic.mjs";
import { eligibleHighFooter, fromHighFooter } from "./high-footer.mjs";
import { matchPaddedPrinting } from "./padded-number.mjs";
import { EXTENDED_FRACTION, STANDARD_FRACTION } from "./number-format.mjs";

export { InvalidFrame, ScannerUnavailable };

const MIN_SIMILARITY = 0.84;
const EXACT_SIMILARITY = 0.9;
const ART_MARGIN = 0.06;
const LANGUAGE_CONFIDENCE = 0.85;
const BURST_OVERLAP = 0.72;
const KEY = Symbol.for("pokelocal.recognition.engines");
const engines = (globalThis[KEY] ??= new Map());
const answer = (status, candidates = [], reason = null) => ({ status, candidates, reason });

async function releaseSessions(sessions) {
  const outcomes = await Promise.allSettled(
    sessions.map(async (pending) => {
      // A failed session creation owns no session to release.
      const session = await Promise.resolve(pending).catch(() => null);
      await session?.release();
    }),
  );
  const failed = outcomes.filter((outcome) => outcome.status === "rejected");
  if (failed.length)
    throw new AggregateError(
      failed.map((outcome) => outcome.reason),
      "Не удалось освободить модели.",
    );
}

function visualCodeMatches(mark, sets, candidate, language) {
  if (!mark || (mark.language && mark.language !== language)) return false;
  const prefix = candidate.set_id.split("/")[0] + "/";
  const matching = Object.entries(sets).filter(
    ([id, code]) =>
      id.startsWith(prefix) && (mark.code === code || mark.code === code.split(" ")[0]),
  );
  return matching.length === 1 && matching[0][0] === candidate.set_id;
}

function combine(primary, rest) {
  return [primary, ...rest.filter((card) => card.printing_id !== primary.printing_id)];
}

function visualArtwork({ core, worldwide }, catalog) {
  const global = worldwide[0];
  if (!global || global.similarity < EXACT_SIMILARITY) return null;
  const matchesGlobal = (row) =>
    row.printingId === global.printingId || (global.artwork && row.artwork === global.artwork);
  const nearby = core.filter(
    (row) => row.similarity >= MIN_SIMILARITY && global.similarity - row.similarity < ART_MARGIN,
  );
  // The worldwide index also contains prints that are absent from this catalog.
  const painting =
    catalog.get(global.printingId)?.painting_id ||
    nearby
      .filter(matchesGlobal)
      .map((row) => catalog.get(row.printingId)?.painting_id)
      .find(Boolean);
  if (!painting) return null;
  const rival = [...worldwide, ...nearby].some((row) => {
    if (global.similarity - row.similarity >= ART_MARGIN) return false;
    const local = catalog.get(row.printingId)?.painting_id;
    return local ? local !== painting : !matchesGlobal(row);
  });
  return rival ? null : { painting, nearby };
}

export function multipleCardChoices(fronts, catalog, { selected, setId } = {}) {
  const choices = [];
  if (fronts.length < 2) return answer("unknown", choices, "multiple_cards");
  const paintings = new Set();
  for (const front of fronts.slice(0, 2)) {
    const match = visualArtwork(front, catalog);
    if (!match || paintings.has(match.painting)) continue;
    const { painting, nearby } = match;
    for (const row of nearby) {
      const card = catalog.get(row.printingId);
      if (
        card?.painting_id !== painting ||
        (selected && card.language !== selected) ||
        (setId && card.set_id !== setId)
      )
        continue;
      paintings.add(painting);
      choices.push({ ...card, similarity: row.similarity });
      break;
    }
  }
  return answer(choices.length ? "ambiguous" : "unknown", choices, "multiple_cards");
}

function completeQuad(front, { width, height }) {
  return (
    front?.quad?.length === 4 &&
    front.quad.every(([x, y]) => x >= 0 && x <= width && y >= 0 && y <= height)
  );
}

function burstPainting(result) {
  const painting = result.candidates[0]?.painting_id;
  if (
    result.status === "ambiguous" &&
    result.reason === "choose_printing" &&
    result.candidates.every((candidate) => candidate.painting_id === painting)
  )
    return painting;
  if (result.status === "art" && result.reason === "printing_unconfirmed") return painting;
  return null;
}

function observedLanguage(result) {
  const observation = result?.diagnostic;
  return observation?.language_confidence >= LANGUAGE_CONFIDENCE
    ? observation.observed_language
    : null;
}

function burstConflict(first, card, codes, catalog) {
  const evidence = first.diagnostic;
  const language = observedLanguage(first);
  if (language && language !== card.language) return "check_language";
  const code = codes[card.set_id];
  const differentNumber = (observed) => {
    if (EXTENDED_FRACTION.test(observed ?? "")) return observed !== card.number;
    if (!STANDARD_FRACTION.test(observed ?? "")) return false;
    return normalizeNumber(observed) !== normalizeNumber(card.number);
  };
  // The general sweep can read unrelated parts of the card. Only a
  // competing print of this artwork makes that reading a contradiction.
  const general = evidence?.general_number;
  const competingPrint =
    evidence?.general_votes >= 5 &&
    differentNumber(general) &&
    catalog
      .number(card.painting_id, card.language, normalizeNumber(general))
      .some(
        (match) =>
          match.printing_id !== card.printing_id &&
          (EXTENDED_FRACTION.test(general)
            ? match.number === general
            : !EXTENDED_FRACTION.test(match.number)),
      );
  if (
    (first.print_evidence && first.print_evidence !== card.printing_id) ||
    (code &&
      evidence?.set_code &&
      evidence.set_code !== code &&
      evidence.set_code !== code.split(" ")[0]) ||
    differentNumber(evidence?.corner_number) ||
    competingPrint
  )
    return "choose_printing";
  return null;
}

function cardHeight(quad) {
  return Math.max(edgeLength(quad[0], quad[3]), edgeLength(quad[1], quad[2]));
}

export function hint(result, detected, hasCutOff, { width, height }) {
  if (
    !hasCutOff &&
    detected.confidence >= 0.68 &&
    ["ambiguous", "unknown"].includes(result.status) &&
    cardHeight(detected.quad) < 240
  ) {
    return { ...result, capture_hint: "card_too_small" };
  }
  if (
    result.status !== "art" ||
    result.reason !== "printing_unconfirmed" ||
    result.print_evidence ||
    hasCutOff ||
    detected.cutOff ||
    !(detected.confidence >= 0.68)
  )
    return result;

  const { quad } = detected;
  if (quad?.length !== 4 || !quad.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)))
    return result;
  const longSide = Math.max(...quad.map((point, i) => edgeLength(point, quad[(i + 1) % 4])));
  if (longSide > 480 || area(quad) <= 0) return result;

  const x = quad.map(([x]) => x);
  const y = quad.map(([, y]) => y);
  const left = Math.min(...x),
    right = Math.max(...x),
    top = Math.min(...y),
    bottom = Math.max(...y);
  // A 20% closer view centered on the current card should still fit in the frame.
  const roomX = (right - left) * 0.1;
  const roomY = (bottom - top) * 0.1;
  if (left >= roomX && width - right >= roomX && top >= roomY && height - bottom >= roomY)
    return { ...result, capture_hint: "card_too_small" };
  return result;
}

export class ScannerRuntime {
  #pending = Promise.resolve();

  static async load(dataDir) {
    let models = [];
    let catalog, index;
    try {
      const files = await paths(dataDir);
      index = await VisualIndex.load(files.index);
      models = [
        createSession(files.detector),
        createSession(files.matcher),
        createSession(files.number),
        createSession(files.language, 2),
        createSession(files.corner),
      ];
      const [detector, matcher, number, language, corner] = await Promise.all(models);
      catalog = new LocalCatalog(dataDir);
      return new ScannerRuntime(files, index, catalog, {
        detector,
        matcher,
        number,
        language,
        corner,
      });
    } catch (error) {
      await releaseSessions(models).catch(() => {});
      await index?.close().catch(() => {});
      catalog?.close();
      if (error instanceof ScannerUnavailable) throw error;
      throw new ScannerUnavailable(
        `Prepare the local catalog and ONNX models first: ${error.message}`,
      );
    }
  }

  constructor(files, index, catalog, models) {
    this.files = files;
    this.index = index;
    this.catalog = catalog;
    this.models = models;
  }

  queue(work) {
    const result = this.#pending.then(work);
    this.#pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async close() {
    await this.#pending;
    try {
      await releaseSessions([
        ...Object.values(this.models),
        this.picker,
        this.textReader?.ocr,
        this.textReader?.detector,
      ]);
    } finally {
      try {
        await this.index.close();
      } finally {
        this.catalog.close();
      }
    }
  }

  async embed(images) {
    const { embedder } = this.files.config;
    const size = embedder.size;
    const batch = new Float32Array(images.length * 3 * size ** 2);
    const resized = await Promise.all(images.map((image) => matcherPixels(image, size)));
    for (let i = 0; i < resized.length; i++)
      batch.set(planar(resized[i], embedder.mean, embedder.std), i * 3 * size ** 2);
    const [output] = await infer(this.models.matcher, batch, [images.length, 3, size, size]);
    const [, dimension] = output.dims;
    return images.map((_, i) => unitVector(output.data, i * dimension, dimension));
  }

  async rotate(image, detected) {
    const { quad } = detected;
    const rotations = Array.from({ length: 4 }, (_, turn) => [
      ...quad.slice(turn),
      ...quad.slice(0, turn),
    ]);
    const { heads, config } = this.files;
    const features = [];
    const byTurn = new Map();
    const ranked = async (turn) => {
      if (!byTurn.has(turn)) byTurn.set(turn, this.index.rank(features[turn]));
      return byTurn.get(turn);
    };
    const orientedBox = async (turn) => ({
      ...detected,
      quad: rotations[turn],
      feature: features[turn],
      ...(await ranked(turn)),
      back: heads.back_prototype
        ? dot(heads.back_prototype.data, features[turn]) >= config.rules.back_sim
        : false,
    });

    // A portrait card normally enters the camera upright. Require both the
    // orientation head and a worldwide fingerprint match before skipping the
    // other three embeddings. Printing verification still runs separately.
    const portrait = edgeLength(quad[0], quad[1]) < 0.87 * edgeLength(quad[0], quad[3]);
    if (heads.orient_probe && portrait) {
      const firstCrop = warp(image, quad, 384, 536);
      if (!firstCrop) return null;
      const [feature] = await this.embed([firstCrop]);
      features.push(feature);
      if (
        orientationScore(feature, heads) >= 0.995 &&
        ((await ranked(0)).worldwide[0]?.similarity ?? 0) >= config.orientation.match_floor
      )
        return orientedBox(0);
    }
    const crops = rotations.slice(features.length).map((ordered) => warp(image, ordered, 384, 536));
    if (crops.some((crop) => crop === null)) return null;
    features.push(...(await this.embed(crops)));
    const scores = features.map((feature) => orientationScore(feature, heads) ?? 0);
    const order = [0, 1, 2, 3].sort((a, b) => scores[b] - scores[a]);
    const probe = order[0];
    const probeTop = (await ranked(probe)).worldwide[0]?.similarity ?? 0;
    let chosen = probe;
    if (probeTop < config.orientation.match_floor) {
      for (const turn of order.slice(1)) {
        // A confident upright view with a plausible fingerprint already
        // settles the orientation. Search costly alternate embeddings only
        // when the orientation head itself leaves meaningful support.
        if (probeTop >= 0.76 && scores[probe] >= 0.92 && scores[turn] < 0.08) continue;
        if (scores[probe] >= 0.89 && turn !== (probe + 2) % 4 && scores[turn] < 0.2) continue;
        const alternate = (await ranked(turn)).worldwide[0]?.similarity ?? 0;
        const current = (await ranked(chosen)).worldwide[0]?.similarity ?? 0;
        if (
          (alternate >= config.orientation.match_floor &&
            alternate - current >= config.orientation.match_margin) ||
          (!heads.orient_probe && alternate > current)
        )
          chosen = turn;
      }
    }
    return orientedBox(chosen);
  }

  async cards(detected, selected, setId) {
    const ranked =
      selected || setId
        ? (await this.index.rank(detected.feature, 15, selected, setId)).core
        : detected.core;
    return ranked
      .map((candidate) => {
        const record = this.catalog.get(candidate.printingId);
        return record ? { ...record, similarity: candidate.similarity } : null;
      })
      .filter(Boolean);
  }

  async text() {
    if (this.textReader === undefined) {
      this.textReader = null;
      if (existsSync(this.files.textRecognizer)) {
        const alphabet = onnxAlphabet(await readFile(this.files.textRecognizer));
        if (alphabet) this.textReader = new PrintedText(this.files, this.catalog, alphabet);
      }
    }
    return this.textReader;
  }

  async pick(upright, candidates) {
    const anchor = candidates[0];
    const sameArt = candidates.filter(
      (row) => row.painting_id === anchor.painting_id && anchor.similarity - row.similarity < 0.04,
    );
    if (sameArt.length < 2) return candidates;
    const index = await (this.printIndex ??= PrintIndex.load(this.files.index));
    const group = index.group(anchor.printing_id);
    const rankedIds = new Set(group.map((row) => row.id));
    if (sameArt.filter((row) => rankedIds.has(row.printing_id)).length < 2) return candidates;
    const { size, backbone } = this.files.config.picker;
    const [height, width] = size;
    const pixels = resize(upright, width, height, undefined, true);
    const model = await (this.picker ??= createSession(this.files.picker));
    const [output] = await infer(model, planar(pixels, backbone.mean, backbone.std), [
      1,
      3,
      height,
      width,
    ]);
    const scores = index.rank(unitVector(output.data), group);
    const sorted = sameArt.toSorted((a, b) => {
      const combined = (record) => record.similarity + 0.1 * (scores.get(record.printing_id) ?? 0);
      return combined(b) - combined(a);
    });
    return [...sorted, ...candidates.filter((row) => !sameArt.includes(row))];
  }

  async decide(image, detected, selected, setId, { numberOnly = false } = {}) {
    const candidates = await this.cards(detected, selected, setId);
    const all = selected || setId ? await this.cards(detected, null, null) : candidates;
    const anchor = all[0],
      best = candidates[0];
    const unknown = () =>
      numberOnly
        ? null
        : withScanDiagnostic(answer("unknown", [], "no_confident_match"), { anchor });
    const possibleTitle = (anchor && anchor.similarity >= 0.74) || detected.confidence >= 0.68;
    if (!possibleTitle) return unknown();
    const upright = warp(image, detected.quad, 960, 1340);
    if (!upright) return unknown();
    const language = await readLanguage(this.models.language, upright);
    const observed = language.confidence >= LANGUAGE_CONFIDENCE ? language.language : null;
    let read = { general: null, corner: null };
    let text;
    let ocrNumber;
    const readCodes = new Set();
    const observeMark = (mark) => {
      if (mark?.code) readCodes.add(mark.code);
    };
    const readKnownMark = async () => {
      const mark = await readSetMark(this.models.corner, upright, this.files.corners);
      observeMark(mark);
      return mark;
    };
    const diagnose = (result) => {
      const [code] = readCodes;
      const setCode =
        readCodes.size === 1 && Object.values(this.files.corners.codes).includes(code)
          ? code
          : null;
      return withScanDiagnostic(result, { language, anchor, read, setCode, ocrNumber });
    };
    const canVerifyLanguage =
      CORE_LANGUAGES.includes(observed) && (!selected || selected === observed);
    if (numberOnly && !canVerifyLanguage)
      return diagnose(answer("unknown", [], "no_confident_match"));
    if (anchor && anchor.similarity >= MIN_SIMILARITY) {
      read = await readNumber(this.models.number, upright, this.files.numbers);
      // A full number may be shared across languages. Verify the locale
      // from literal card text when the visual classifier is inconclusive.
      if (
        !numberOnly &&
        !observed &&
        !setId &&
        CORE_LANGUAGES.includes(language.language) &&
        (!selected || selected === language.language) &&
        detected.confidence >= 0.68 &&
        anchor.painting_id &&
        anchor.similarity >= EXACT_SIMILARITY &&
        all.every(
          (row) =>
            row.painting_id === anchor.painting_id ||
            anchor.similarity - row.similarity >= ART_MARGIN,
        ) &&
        STANDARD_FRACTION.test(read.corner ?? "") &&
        read.general?.value === read.corner &&
        read.general.votes >= 10
      ) {
        const [target, conflict] = this.catalog.number(
          anchor.painting_id,
          language.language,
          read.corner,
        );
        if (target && !conflict) {
          text = await this.text();
          const verifiedLocale = await text?.printedLocale(upright, target);
          if (verifiedLocale) {
            const validated = await this.verifiedNumber(
              read,
              readKnownMark,
              all,
              candidates,
              verifiedLocale,
              setId,
            );
            if (validated) return validated;
          }
        }
      }
      if (canVerifyLanguage) {
        const validated = await this.verifiedNumber(
          read,
          readKnownMark,
          all,
          candidates,
          observed,
          setId,
        );
        if (validated) return validated;
        const padded = await matchPaddedPrinting(read, all, language, this.catalog, {
          selected,
          setId,
          minimum: MIN_SIMILARITY,
          margin: ART_MARGIN,
          readKnownMark,
          codes: this.files.corners.codes,
        });
        if (padded) return answer("exact", combine(padded, candidates));
        if (numberOnly) return null;
        text = await this.text();
        ocrNumber = await text?.freeNumber(upright, read.padded ?? read.corner);
        if (ocrNumber && !EXTENDED_FRACTION.test(ocrNumber) && ocrNumber !== read.corner) {
          const corroborated = await this.verifiedNumber(
            { corner: ocrNumber },
            readKnownMark,
            all,
            candidates,
            observed,
            setId,
          );
          if (corroborated) return corroborated;
        }
      }
    }
    if (numberOnly) return null;
    let result;
    if (!best || best.similarity < MIN_SIMILARITY) {
      result = answer("unknown", [], "no_confident_match");
      if (
        selected &&
        !setId &&
        anchor?.painting_id &&
        anchor.similarity >= EXACT_SIMILARITY &&
        all.every(
          (card) =>
            card.painting_id === anchor.painting_id ||
            anchor.similarity - card.similarity >= ART_MARGIN,
        )
      ) {
        const localized = this.catalog.siblings(anchor.painting_id, selected);
        if (localized.length) result = answer("art", localized, "printing_unconfirmed");
      }
    } else {
      const conflict = observed && observed !== best.language;
      const sameArt =
        best.painting_id &&
        candidates.every(
          (card) =>
            card.painting_id === best.painting_id ||
            best.similarity - card.similarity >= ART_MARGIN,
        );
      result =
        sameArt && best.similarity >= EXACT_SIMILARITY
          ? answer(
              "art",
              await this.pick(upright, candidates),
              conflict ? "check_language" : "printing_unconfirmed",
            )
          : answer("ambiguous", candidates, conflict ? "check_language" : "choose_printing");
    }
    if (!setId && !result.print_evidence) {
      text ??= await this.text();
      if (text) {
        const resolved = await text.resolve(
          upright,
          result,
          all,
          language,
          selected,
          read,
          detected.confidence,
        );
        if (resolved) return diagnose(resolved);
        if (result.status === "unknown") {
          const identified = await headerEvidence(
            this,
            text,
            upright,
            detected,
            language,
            selected,
            read,
            all,
          );
          if (identified) return diagnose(identified);
        }
      }
    }
    if (
      !selected &&
      !setId &&
      text &&
      eligibleHighFooter(result, all, language, read, this.catalog)
    ) {
      const confirmed = await fromHighFooter({
        upright,
        text,
        catalog: this.catalog,
        files: this.files,
        models: this.models,
        expected: all[0].painting_id,
        observation: language,
        observeMark,
      });
      if (confirmed) return answer("exact", combine(confirmed, candidates));
    }
    return diagnose(result);
  }

  async verifiedNumber(read, readKnownMark, worldwide, candidates, language, setId) {
    const anchor = worldwide[0];
    const near = worldwide.filter((row) => anchor.similarity - row.similarity < ART_MARGIN);
    const signals = [];
    if (read.corner) signals.push({ number: read.corner, independent: true });
    if (read.general?.votes >= 5 && read.general.value !== read.corner)
      signals.push({ number: read.general.value, independent: false });
    for (const { number: literal, independent } of signals) {
      const extended = EXTENDED_FRACTION.test(literal);
      const number = extended ? normalizeNumber(literal) : literal;
      // Preserve the established leading-zero path only when the OCR keeps the
      // complete printed fraction. Longer fractions still need their own proof.
      if (
        extended &&
        (independent ||
          !literal.startsWith("0") ||
          !STANDARD_FRACTION.test(number) ||
          (read.corner && read.corner !== number) ||
          (read.padded && read.padded !== literal))
      )
        continue;
      if (!independent && anchor.similarity < EXACT_SIMILARITY) continue;
      const direct = near.filter(
        (row) =>
          row.language === language &&
          (!setId || row.set_id === setId) &&
          row.similarity >= MIN_SIMILARITY &&
          normalizeNumber(row.number) === number,
      );
      let verifiedSet = setId;
      if (!STANDARD_FRACTION.test(number)) {
        if (direct.length !== 1) continue;
        const mark = await readKnownMark();
        if (!visualCodeMatches(mark, this.files.corners.codes, direct[0], language)) continue;
        verifiedSet = direct[0].set_id;
      }
      if (!independent && !direct.some((row) => row.similarity >= EXACT_SIMILARITY)) continue;
      const unambiguousPicture = near.every((row) => row.painting_id === anchor.painting_id);
      if (
        direct.length > 1 ||
        (!direct.length && (!unambiguousPicture || setId || anchor.similarity < EXACT_SIMILARITY))
      )
        continue;
      const directMatch = direct[0];
      // Check the raw number as well as the normalized catalog lookup.
      const acceptsPrintedNumber = (printed) =>
        extended ? printed === literal : !EXTENDED_FRACTION.test(printed);
      if (!acceptsPrintedNumber(directMatch?.number)) continue;
      const picture = directMatch?.painting_id ?? anchor.painting_id;
      if (!picture) {
        if (directMatch && directMatch.similarity >= EXACT_SIMILARITY && verifiedSet)
          return answer("exact", combine(directMatch, candidates));
        continue;
      }
      const matches = this.catalog.number(picture, language, number, verifiedSet);
      if (
        matches.length !== 1 ||
        !acceptsPrintedNumber(matches[0].number) ||
        (directMatch && matches[0].printing_id !== directMatch.printing_id)
      )
        continue;
      if (
        !unambiguousPicture &&
        near.some(
          (row) =>
            row.painting_id !== picture &&
            normalizeNumber(row.number) === number &&
            row.language === language,
        )
      )
        continue;
      return answer(
        "exact",
        combine(
          directMatch ?? matches[0],
          candidates.filter((row) => row.language === language),
        ),
      );
    }
    return null;
  }

  async locate(image) {
    const input = detectorInput(image);
    const raw = await infer(this.models.detector, input.input, input.dims);
    const { config } = this.files;
    const boxes = cutOff(
      decodeBoxes(raw, input.gainX, input.gainY, config),
      image.width,
      image.height,
      config.detector.conf,
    );
    const hasCutOff = boxes.some((box) => box.cutOff && box.confidence >= config.detector.conf);
    const fronts = [],
      kept = [];
    for (const detected of boxes.filter((box) => !box.cutOff).slice(0, 12)) {
      if (detected.confidence < (config.rules.rescue_conf ?? 0.05)) continue;
      const needsRescue = detected.confidence < config.detector.conf;
      if (
        kept.some(
          (box) =>
            coverage(detected.quad, box.quad) > 0.72 ||
            (needsRescue &&
              (coverage(detected.quad, box.quad) >= config.rules.rescue_overlap ||
                coverage(box.quad, detected.quad) >= config.rules.rescue_overlap)),
        )
      )
        continue;
      const box = await this.rotate(image, detected);
      if (!box) continue;
      const similarity = box.core[0]?.similarity ?? 0;
      if (needsRescue && similarity < config.rules.rescue_sim) continue;
      if (
        !box.back &&
        box.confidence < config.rules.junk_conf &&
        similarity < config.rules.junk_sim
      )
        continue;
      kept.push(box);
      if (!box.back) fronts.push(box);
      if (fronts.length > 1) break;
    }
    return { fronts, hasCutOff };
  }

  async inspect(image, selected, setId) {
    if (selected && !this.catalog.languages.has(selected))
      throw new RangeError(`This language is not installed: ${selected}`);
    const { fronts, hasCutOff } = await this.locate(image);
    if (!fronts.length)
      return { result: answer("unknown", [], hasCutOff ? "card_cut_off" : "no_card") };
    if (fronts.length > 1)
      return { result: multipleCardChoices(fronts, this.catalog, { selected, setId }) };
    const [front] = fronts;
    const result = hint(await this.decide(image, front, selected, setId), front, hasCutOff, image);
    return { result, front, hasCutOff };
  }

  async scan(image, selected, setId) {
    return (await this.inspect(image, selected, setId)).result;
  }

  async scanBurst(image, loadAlternate, selected, setId) {
    const { result, front, hasCutOff } = await this.inspect(image, selected, setId);
    const single = { ...result, frames_used: 1 };
    const painting = burstPainting(result);
    if (
      !loadAlternate ||
      hasCutOff ||
      !painting ||
      !completeQuad(front, image) ||
      visualArtwork(front, this.catalog)?.painting !== painting
    )
      return single;
    const alternate = await loadAlternate();
    if (
      !alternate ||
      alternate.width !== image.width ||
      alternate.height !== image.height ||
      Buffer.compare(image.data, alternate.data) === 0
    )
      return single;

    const second = await this.locate(alternate);
    const two = (decision) => ({ ...decision, frames_used: 2 });
    if (second.fronts.length > 1)
      return two(multipleCardChoices(second.fronts, this.catalog, { selected, setId }));
    const [next] = second.fronts;
    if (second.hasCutOff || !completeQuad(next, alternate)) return two(result);
    const match = visualArtwork(next, this.catalog);
    if (!match) return two(result);
    if (
      match.painting !== painting ||
      coverage(next.quad, front.quad) < BURST_OVERLAP ||
      coverage(front.quad, next.quad) < BURST_OVERLAP
    )
      return two(answer("unknown", [], "no_confident_match"));

    // The alternate must pass the existing number checks on its own. Skip
    // the slower text recovery paths on this optional frame.
    const checked = await this.decide(alternate, next, selected, setId, { numberOnly: true });
    const firstLanguage = observedLanguage(result) ?? selected;
    const secondLanguage = observedLanguage(checked);
    if (firstLanguage && secondLanguage && firstLanguage !== secondLanguage)
      return two(answer("ambiguous", result.candidates, "check_language"));
    if (checked?.status !== "exact") return two(result);
    const card = checked.candidates[0];
    if (card?.painting_id !== painting) return two(answer("unknown", [], "no_confident_match"));
    const conflict = burstConflict(result, card, this.files.corners.codes, this.catalog);
    if (conflict) return two(answer("ambiguous", combine(card, result.candidates), conflict));
    return two(checked);
  }
}

async function engine(dataDir) {
  const directory = path.resolve(dataDir ?? process.env.POKELOCAL_DATA_DIR ?? "data");
  if (!engines.has(directory)) {
    const loading = ScannerRuntime.load(directory).catch((error) => {
      engines.delete(directory);
      throw error;
    });
    engines.set(directory, loading);
  }
  return engines.get(directory);
}

export async function warmup(dataDir) {
  await engine(dataDir);
}

export async function releaseRecognition(dataDir) {
  const directory = path.resolve(dataDir ?? process.env.POKELOCAL_DATA_DIR ?? "data");
  const loading = engines.get(directory);
  if (!loading) return;
  const runtime = await loading.catch(() => null);
  try {
    await runtime?.close();
  } finally {
    engines.delete(directory);
  }
}

export async function scan(
  frameBuffer,
  { dataDir, language = null, setId = null, set_id = null } = {},
) {
  const selected = normalizeLanguage(language);
  const image = await decodeImage(frameBuffer);
  const runtime = await engine(dataDir);
  return runtime.queue(() => runtime.scan(image, selected, setId ?? set_id));
}

export async function scanBurst(
  first,
  alternate,
  { dataDir, language = null, setId = null, set_id = null } = {},
) {
  const selected = normalizeLanguage(language);
  const image = await decodeImage(first);
  const runtime = await engine(dataDir);
  const loadAlternate =
    alternate == null ||
    alternate === first ||
    (Buffer.isBuffer(first) && Buffer.isBuffer(alternate) && first.equals(alternate))
      ? null
      : async () => {
          try {
            return await decodeImage(alternate);
          } catch (error) {
            if (error instanceof InvalidFrame) return null;
            throw error;
          }
        };
  return runtime.queue(() => runtime.scanBurst(image, loadAlternate, selected, setId ?? set_id));
}
