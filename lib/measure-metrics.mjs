const statuses = ["exact", "art", "ambiguous", "unknown", "error"];
export const isAutomaticClaim = (status) => status === "exact" || status === "art";
const ratio = (count, total) => (total ? Math.round((count / total) * 100000) / 100000 : null);

export function measurementStatus({ status, printing_id, painting_id }) {
  if ((status === "exact" && !printing_id) || (status === "art" && !painting_id)) return "error";
  return statuses.includes(status) ? status : "error";
}

export const confirmablePrinting = (observed) =>
  observed?.status === "exact" ? observed.printing_id : undefined;

export function claimCorrectness(expected, observed, language) {
  if (!isAutomaticClaim(observed.status)) return null;
  if (expected === null) return false;
  if (!expected) return null;

  if (observed.status === "exact") {
    if (expected.printing_id) return observed.printing_id === expected.printing_id;
    if (language && observed.language && observed.language !== language) return false;
    if (
      expected.painting_id &&
      observed.painting_id !== expected.painting_id &&
      observed.painting_id
    )
      return false;
    return null;
  }
  if (expected.painting_id && observed.painting_id)
    return observed.painting_id === expected.painting_id;
  return expected.printing_id && observed.printing_id === expected.printing_id ? true : null;
}

function counter() {
  return { claims: 0, correct: 0, wrong: 0, unverified: 0 };
}
function precision(counts) {
  return {
    ...counts,
    precision_on_verifiable: ratio(counts.correct, counts.correct + counts.wrong),
  };
}

export function summarizeMeasurements(rows) {
  const counts = Object.fromEntries(statuses.map((status) => [status, 0]));
  const exact = counter();
  const art = counter();
  const negative = { cases: 0, exact: 0, art: 0, ambiguous: 0, unknown: 0, error: 0 };
  const withoutAutomaticMatch = { cases: 0, ambiguous: 0, unknown: 0, error: 0 };
  let knownPrintings = 0;
  let knownCards = 0;

  for (const { expected, observed, language } of rows) {
    const { status } = observed;
    if (!Object.hasOwn(counts, status)) continue;
    counts[status]++;
    if (expected === null) {
      negative.cases++;
      negative[status]++;
    } else if (expected?.printing_id || expected?.painting_id) {
      knownCards++;
      if (expected.printing_id) knownPrintings++;
      if (!isAutomaticClaim(status)) {
        withoutAutomaticMatch.cases++;
        withoutAutomaticMatch[status]++;
      }
    }

    if (!isAutomaticClaim(status)) continue;
    const target = status === "exact" ? exact : art;
    const verdict = claimCorrectness(expected, observed, language);
    target.claims++;
    target[verdict === null ? "unverified" : verdict ? "correct" : "wrong"]++;
  }
  const combined = Object.fromEntries(
    Object.keys(exact).map((field) => [field, exact[field] + art[field]]),
  );
  return {
    cases: rows.length,
    statuses: counts,
    automatic: { ...precision(combined), coverage: ratio(combined.claims, rows.length) },
    exact_coverage: ratio(exact.claims, rows.length),
    exact: {
      ...precision(exact),
      known_printing_cases: knownPrintings,
      correct_share_of_known_printings: ratio(exact.correct, knownPrintings),
      correct_share_of_all_cases: ratio(exact.correct, rows.length),
    },
    art: precision(art),
    negative: {
      ...negative,
      false_automatic_rate: ratio(negative.exact + negative.art, negative.cases),
    },
    without_automatic_match: { ...withoutAutomaticMatch, known_card_cases: knownCards },
  };
}

export function latencySummary(values) {
  const elapsed = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const mid = Math.floor(elapsed.length / 2);
  return {
    median: elapsed.length
      ? elapsed.length % 2
        ? elapsed[mid]
        : (elapsed[mid - 1] + elapsed[mid]) / 2
      : null,
    p95_nearest_rank: elapsed.length ? elapsed[Math.ceil(elapsed.length * 0.95) - 1] : null,
  };
}
