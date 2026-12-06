import { EXTENDED_FRACTION, STANDARD_FRACTION } from "./number-format.mjs";

export const PRINTING_UNRESOLVED = new Set(["art", "ambiguous", "unknown"]);

export const LANGUAGE_CLASSES = [
  "en",
  "fr",
  "de",
  "es",
  "it",
  "pt",
  "ja",
  "ko",
  "zh-Hans",
  "zh-Hant",
  "th",
  "id",
];
const numberLiteral = (number) =>
  /^\d{1,3}$/u.test(number) || STANDARD_FRACTION.test(number) || EXTENDED_FRACTION.test(number);
const canonicalCode = /^[A-Z0-9][A-Z0-9. /+\-]{1,14}$/u;
const boundedScore = (value, min) =>
  Number.isFinite(value) && value >= min && value <= 1 ? Math.round(value * 10000) / 10000 : null;
const boundedVotes = (value) => Number.isSafeInteger(value) && value > 0 && value <= 180;

export function sanitizeDiagnostic(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const output = {};
  const languageConfidence = boundedScore(input.language_confidence, 0);
  if (LANGUAGE_CLASSES.includes(input.observed_language) && languageConfidence !== null) {
    output.observed_language = input.observed_language;
    output.language_confidence = languageConfidence;
  }
  const similarity = boundedScore(input.visual_similarity, -1);
  if (similarity !== null) output.visual_similarity = similarity;
  for (const source of ["corner", "general"]) {
    const number = input[source + "_number"];
    const votes = input[source + "_votes"];
    if (typeof number === "string" && numberLiteral(number)) {
      output[source + "_number"] = number;
      if (boundedVotes(votes)) output[source + "_votes"] = votes;
    }
  }
  const code = input.set_code;
  if (typeof code === "string" && canonicalCode.test(code)) output.set_code = code;
  return Object.keys(output).length ? output : null;
}

export function parseDiagnostic(json) {
  if (typeof json !== "string" || json.length > 300) return null;
  try {
    return sanitizeDiagnostic(JSON.parse(json));
  } catch {
    return null;
  }
}

export function withScanDiagnostic(result, { language, anchor, read, setCode, ocrNumber }) {
  if (!PRINTING_UNRESOLVED.has(result.status)) return result;
  const diagnostic = sanitizeDiagnostic({
    observed_language: language?.language,
    language_confidence: language?.confidence,
    visual_similarity: anchor?.similarity,
    corner_number: read?.padded ?? read?.corner,
    corner_votes: read?.padded ? null : read?.corner_votes,
    general_number: read?.general?.value ?? ocrNumber,
    general_votes: read?.general?.votes,
    set_code: setCode,
  });
  return diagnostic ? { ...result, diagnostic } : result;
}
