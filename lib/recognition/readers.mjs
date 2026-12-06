import { availableParallelism } from "node:os";
import ort from "onnxruntime-node";
import { contrast, gray, planar, resize, resizeGrayInto } from "./pixels.mjs";
import { normalizeNumber } from "./assets.mjs";
import { literalPaddedNumber } from "./padded-number.mjs";
import { LANGUAGE_CLASSES } from "./diagnostic.mjs";
import { EXTENDED_FRACTION, STANDARD_FRACTION } from "./number-format.mjs";

const THREADS = Math.min(6, Math.max(1, availableParallelism() - 1));
const LANGUAGE_REGIONS = [
  [0, 0.02, 0.75, 0.11, 80],
  [0, 0.88, 0.75, 0.99, 80],
  [0.04, 0.58, 0.96, 0.84, 176],
];
const RGB_MEAN = [0.485, 0.456, 0.406];
const RGB_STD = [0.229, 0.224, 0.225];
const CTC_CODE = /^(?=[A-Z0-9/.\-]*\d)[0-9A-Z][0-9A-Z/.\-]{2,11}$/u;

export const createSession = (model, threads = THREADS) =>
  ort.InferenceSession.create(model, {
    executionProviders: ["cpu"],
    graphOptimizationLevel: "all",
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    logSeverityLevel: 3,
  });

export async function infer(session, data, shape) {
  const values = await session.run({
    [session.inputNames[0]]: new ort.Tensor("float32", data, shape),
  });
  return session.outputNames.map((name) => values[name]);
}

export function unitVector(data, offset = 0, size = data.length) {
  let squared = 0;
  for (let i = 0; i < size; i++) squared += data[offset + i] ** 2;
  const norm = Math.sqrt(squared) || 1;
  const unit = new Float32Array(size);
  for (let i = 0; i < size; i++) unit[i] = data[offset + i] / norm;
  return unit;
}

export function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < b.length; i++) sum += a[i] * b[i];
  return sum;
}

export function orientationScore(feature, heads) {
  const probe = heads.orient_probe;
  const hidden = heads.orient_hidden;
  if (!probe) return null;
  let features = feature;
  if (hidden) {
    const [rows, width] = hidden.shape;
    features = new Float32Array(rows);
    for (let i = 0; i < rows; i++) {
      const weights = hidden.data.subarray(i * width, (i + 1) * width);
      features[i] = Math.max(0, dot(weights, feature) + weights.at(-1));
    }
  }
  const [rows, width] = probe.shape;
  const values = [];
  for (let i = 0; i < rows; i++) {
    const weights = probe.data.subarray(i * width, (i + 1) * width);
    values.push(dot(weights, features) + weights.at(-1));
  }
  return 1 / values.reduce((sum, value) => sum + Math.exp(value - values[0]), 0);
}

export async function readLanguage(session, card) {
  const width = 448;
  const expected = session.inputMetadata?.[0]?.shape;
  const regions = expected?.[2] === 160 ? LANGUAGE_REGIONS.slice(0, 2) : LANGUAGE_REGIONS;
  const parts = regions.map(([left, top, right, bottom, height]) =>
    resize(
      card,
      width,
      height,
      [
        Math.floor(card.width * left),
        Math.floor(card.height * top),
        Math.floor(card.width * right),
        Math.floor(card.height * bottom),
      ],
      true,
    ),
  );
  const height = parts.reduce((total, part) => total + part.height, 0);
  const data = new Uint8Array(width * height * 3);
  let offset = 0;
  for (const part of parts) {
    data.set(part.data, offset);
    offset += part.data.length;
  }
  const [output] = await infer(
    session,
    planar({ data, width, height, channels: 3 }, RGB_MEAN, RGB_STD),
    [1, 3, height, width],
  );
  const logits = output.data;
  let best = 0;
  for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i;
  return {
    language: LANGUAGE_CLASSES[best],
    confidence: 1 / logits.reduce((sum, item) => sum + Math.exp(item - logits[best]), 0),
  };
}

function decodeCtc(logits, offset, steps, classes, charset, probabilities = false) {
  let previous = 0;
  const glyphs = [];
  let text = "",
    score = 0,
    min = 1,
    count = 0;
  for (let t = 0; t < steps; t++) {
    const at = offset + t * classes;
    let symbol = 0;
    for (let i = 1; i < classes; i++) if (logits[at + i] > logits[at + symbol]) symbol = i;
    if (symbol > 0 && symbol !== previous) {
      text += charset[symbol - 1] ?? "";
      if (probabilities) {
        const p = logits[at + symbol];
        glyphs.push([charset[symbol - 1] ?? "", p]);
        score += p;
        min = Math.min(min, p);
        count++;
      }
    }
    previous = symbol;
  }
  return {
    text: text.trim(),
    confidence: count ? score / count : 0,
    minConfidence: count ? min : 0,
    ...(probabilities ? { glyphs } : {}),
  };
}

function appendStrip(data, index, image, position, strip) {
  const [height, maxWidth] = strip;
  const { cx, cy, width, height: slotHeight } = position;
  const box = [cx - width / 2, cy - slotHeight / 2, cx + width / 2, cy + slotHeight / 2].map(
    Math.trunc,
  );
  const shrunkWidth = Math.min(
    maxWidth,
    Math.max(16, Math.floor(((box[2] - box[0]) * height) / Math.max(1, box[3] - box[1]))),
  );
  resizeGrayInto(image, shrunkWidth, height, box, data, index * height * maxWidth, maxWidth);
}

function numberStrips(image, settings) {
  return settings.slots.flatMap((slot, index) =>
    [-0.025, -0.012, 0, 0.012, 0.025].flatMap((dy) =>
      [-0.04, 0, 0.04].flatMap((dx) =>
        [0.92, 1.12].map((scale) => ({
          slot: index,
          side: slot.w < 0.25 ? (slot.cx < 0.36 ? "left" : slot.cx > 0.75 ? "right" : null) : null,
          cx: (slot.cx + dx) * image.width,
          cy: (slot.cy + dy) * image.height,
          width: slot.w * image.width * 1.55 * scale,
          height: slot.h * image.height * 2.1 * scale,
        })),
      ),
    ),
  );
}

function cornerStrips(image, settings) {
  return settings.slots.flatMap((slot) =>
    settings.dy.flatMap((dy) =>
      settings.dx.flatMap((dx) =>
        settings.widths.map((width) => ({
          cx: (slot.cx + dx) * image.width,
          cy: (slot.cy + dy) * image.height,
          width: width * image.width,
          height: settings.height * slot.h * image.height,
        })),
      ),
    ),
  );
}

async function ctcStrips(session, card, settings, positions) {
  const [height, width] = settings.strip;
  const data = new Float32Array(positions.length * height * width).fill(0.5);
  for (let i = 0; i < positions.length; i++)
    appendStrip(data, i, card, positions[i], settings.strip);
  const lines = [];
  for (let start = 0; start < positions.length; start += 64) {
    const count = Math.min(64, positions.length - start);
    const [output] = await infer(
      session,
      data.subarray(start * height * width, (start + count) * height * width),
      [count, 1, height, width],
    );
    const [, steps, classes] = output.dims;
    for (let i = 0; i < count; i++)
      lines.push(
        decodeCtc(output.data, i * steps * classes, steps, classes, settings.charset).text,
      );
  }
  return lines;
}

function count(votes, key) {
  votes.set(key, (votes.get(key) ?? 0) + 1);
}
const byCount = (votes) => [...votes].sort((a, b) => b[1] - a[1]);

export async function readNumber(session, upright, settings) {
  const card = gray(upright);
  const positions = numberStrips(card, settings);
  const lines = await ctcStrips(session, card, settings, positions);
  return numberEvidence(lines, positions, settings.denominators);
}

export function numberEvidence(lines, positions, knownDenominators = []) {
  const cornerVotes = { left: new Map(), right: new Map() };
  const general = new Map();
  const denominators = new Set(knownDenominators);
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (EXTENDED_FRACTION.test(text)) {
      count(general, text);
      continue;
    }
    if (STANDARD_FRACTION.test(text)) {
      const [n, d] = text.split("/").map(Number);
      if (d >= 10 && d <= 300 && n >= 1 && n <= d + 60) count(general, normalizeNumber(text));
    } else if (CTC_CODE.test(text) && (/^\d{3}$/u.test(text) || !/^[\d/]+$/u.test(text))) {
      count(general, normalizeNumber(text));
    }
    const side = positions[i].side;
    if (side && (STANDARD_FRACTION.test(text) || /^\d{3}$/u.test(text)))
      count(cornerVotes[side], normalizeNumber(text));
  }
  const winners = [];
  for (const votes of Object.values(cornerVotes)) {
    const [best, second] = byCount(votes);
    if (best?.[1] >= 10 && (!second || best[1] >= 2 * second[1])) winners.push(best);
  }
  function score([text, votes]) {
    if (!STANDARD_FRACTION.test(text) && !EXTENDED_FRACTION.test(text)) return votes;
    return votes + 2 + (denominators.has(Number(text.split("/")[1])) ? 6 : 0);
  }
  const best = [...general].sort((a, b) => score(b) - score(a) || b[1] - a[1])[0];
  const corner =
    winners.length && winners.every(([value]) => value === winners[0][0]) ? winners[0][0] : null;
  return {
    general: best ? { value: best[0], votes: best[1] } : null,
    corner,
    ...(corner ? { corner_votes: winners.reduce((sum, [, votes]) => sum + votes, 0) } : {}),
    padded: literalPaddedNumber(lines, positions),
  };
}

async function readCodeView(session, image, settings) {
  const lines = await ctcStrips(session, image, settings, cornerStrips(image, settings));
  const votes = new Map();
  for (const line of lines) {
    const normalized = line.toUpperCase().replace(/\s+/gu, " ");
    if (/^[A-Z0-9][A-Z0-9. /+\-]{1,14}$/u.test(normalized) && /[A-Z]/u.test(normalized))
      count(votes, normalized);
  }
  return byCount(votes)[0];
}

export async function readSetMark(session, upright, settings) {
  const grayscale = gray(upright);
  const first = await readCodeView(session, grayscale, settings);
  if (!first || first[1] < settings.min_votes) return null;
  const second = await readCodeView(session, contrast(grayscale), settings);
  if (
    !second ||
    first[0] !== second[0] ||
    second[1] < settings.min_votes ||
    Math.max(first[1], second[1]) < settings.min_votes * 2
  )
    return null;
  const code = first[0];
  const explicit = Object.entries(settings.codes).filter(([, printed]) => printed === code);
  const inferredMarks = new Set(explicit.map(([id]) => id.split("/")[0]));
  const known = code.split(" ").at(-1);
  const language =
    settings.marks[known] ??
    (inferredMarks.size === 1 && inferredMarks.has("zh-hans") && code.endsWith("C")
      ? "zh-Hans"
      : null);
  return { code, language };
}

// ModelProto.metadata_props (field 14) is a repeated string pair. The Node
// binding does not expose custom metadata, so read the verified weight's
// own recognition alphabet directly rather than bundling another dictionary.
export function onnxAlphabet(buffer) {
  function varint(position, end) {
    let value = 0,
      shift = 0;
    while (position < end && shift < 49) {
      const byte = buffer[position++];
      value += (byte & 127) * 2 ** shift;
      if ((byte & 128) === 0) return [value, position];
      shift += 7;
    }
    throw new Error("Invalid ONNX metadata");
  }
  function* fields(start, end) {
    for (let i = start; i < end;) {
      const [tag, valueStart] = varint(i, end);
      const type = tag & 7,
        field = tag >>> 3;
      i = valueStart;
      if (type === 0) [, i] = varint(i, end);
      else if (type === 1) i += 8;
      else if (type === 5) i += 4;
      else if (type === 2) {
        const [size, body] = varint(i, end);
        i = body + size;
        if (i > end) throw new Error("Invalid ONNX metadata length");
        yield [field, body, i];
      } else throw new Error("Unsupported ONNX metadata wire type");
    }
  }
  for (const [field, start, end] of fields(0, buffer.length)) {
    if (field !== 14) continue;
    const properties = new Map(
      [...fields(start, end)].map(([key, left, right]) => [
        key,
        buffer.toString("utf8", left, right),
      ]),
    );
    if (properties.get(1) === "character") return [...properties.get(2).split("\n"), " "];
  }
  return null;
}

export async function readLines(session, alphabet, crops) {
  const readings = [];
  for (const source of crops) {
    const width = Math.max(1, Math.min(384, Math.ceil((48 * source.width) / source.height)));
    const padded = Math.max(32, Math.ceil(width / 32) * 32);
    const rgb = resize(source, width, 48, undefined, true);
    const size = padded * 48;
    const input = new Float32Array(3 * size);
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < 48; y++) {
        for (let x = 0; x < width; x++) {
          const offset = (y * width + x) * source.channels;
          input[c * size + y * padded + x] =
            rgb.data[offset + (source.channels === 1 ? 0 : 2 - c)] / 127.5 - 1;
        }
      }
    }
    const [output] = await infer(session, input, [1, 3, 48, padded]);
    const [, steps, classes] = output.dims;
    if (classes !== alphabet.length + 1)
      throw new Error("OCR recognition alphabet does not match model");
    readings.push(decodeCtc(output.data, 0, steps, classes, alphabet, true));
  }
  return readings;
}
