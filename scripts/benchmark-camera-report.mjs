import { parseDiagnostic } from "../lib/recognition/diagnostic.mjs";

const sha256 = /^[\da-f]{64}$/u;
const slug = "[\\p{L}\\p{N}._+~-]+";
const printing = new RegExp(`^${slug}/${slug}/${slug}$`, "u");
const painting = new RegExp(`^(?:${slug}|print:${slug}/${slug}/${slug})$`, "u");
const locales = new Set(["en", "ja", "zh-Hans"]);

function interval(value) {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => Number.isFinite(n) && n >= 0) &&
    value[0] < value[1]
  );
}

function validId(value, pattern) {
  return value === null || (typeof value === "string" && pattern.test(value));
}

export function parseManifest(input, { stationary = false } = {}) {
  const { source, presentations } = input ?? {};
  if (
    !source ||
    !locales.has(source.language) ||
    !sha256.test(source.clip_sha256) ||
    !interval(source.original_interval_s) ||
    !Array.isArray(presentations) ||
    !presentations.length
  )
    throw Error("Invalid camera manifest. Use the docs/video-0618-data format.");
  const url = new URL(source.url);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw Error("Manifest source must be a public HTTP(S) URL.");

  const [start, end] = source.original_interval_s;
  let previousEnd = start;
  const indexes = new Set();
  for (const entry of presentations) {
    if (
      !entry ||
      !Number.isSafeInteger(entry.index) ||
      entry.index < 1 ||
      indexes.has(entry.index) ||
      !interval(entry.original_interval_s) ||
      entry.original_interval_s[0] < previousEnd ||
      entry.original_interval_s[1] > end ||
      !validId(entry.printing_id, printing) ||
      !validId(entry.painting_id, painting) ||
      typeof entry.name !== "string"
    )
      throw Error("Invalid, duplicated, or overlapping presentation in camera manifest.");
    indexes.add(entry.index);
    previousEnd = entry.original_interval_s[1];
  }
  if (stationary) {
    const [card] = presentations;
    if (
      source.fast_pack_opening !== false ||
      source.original_speed !== true ||
      presentations.length !== 1 ||
      card.view !== "stationary_physical_front" ||
      card.original_interval_s[0] !== start ||
      card.original_interval_s[1] !== end ||
      end - start + 1e-9 < 2
    )
      throw Error(
        "Stationary benchmark requires a reviewed original-speed source, no fast pack opening, and one uninterrupted full-card hold of at least two seconds covering the clip.",
      );
  }
  return {
    source: {
      language: source.language,
      url: url.href,
      original_interval_s: source.original_interval_s,
      clip_sha256: source.clip_sha256,
    },
    presentations: presentations.map(
      ({ index, name, printing_id, painting_id, original_interval_s }) => ({
        index,
        name,
        printing_id,
        painting_id,
        original_interval_s,
      }),
    ),
  };
}

function windowAt(episodes, time) {
  if (!Number.isFinite(time)) return null;
  return episodes.find(({ original_interval_s: [start, end] }) => start <= time && time < end);
}

function classify(copy, episode) {
  if (!episode) return "outside_window";
  if (copy.printing_id && episode.printing_id === copy.printing_id) return "correct_exact";
  if (!episode.painting_id) {
    if (!episode.printing_id) return "unlabelled";
    return copy.printing_id ? "wrong_printing" : "art_not_assessed";
  }
  if (copy.painting_id !== episode.painting_id) return "wrong_art";
  if (!copy.printing_id) return "correct_art";
  return episode.printing_id ? "wrong_printing" : "printing_not_assessed";
}

function counts(values) {
  const totals = new Map();
  for (const value of values) totals.set(value, (totals.get(value) ?? 0) + 1);
  return Object.fromEntries(totals);
}

export function scoreCamera({
  presentations,
  scans,
  writes,
  copies,
  firstClick,
  journalLinks,
  journalDiagnostics = new Map(),
  phaseSamples = [],
}) {
  const scansById = new Map(scans.filter((scan) => scan.id != null).map((scan) => [scan.id, scan]));
  const results = [];
  const seenEpisodes = new Set();
  for (const copy of copies) {
    const linked = writes.find((item) => item.copyId === copy.id && item.httpStatus === 200);
    const scan = scansById.get(journalLinks.get(copy.id) ?? linked?.scanId);
    const time = scan?.original_s ?? null;
    const episode = windowAt(presentations, time);
    const duplicate = episode != null && seenEpisodes.has(episode.index);
    if (episode) seenEpisodes.add(episode.index);
    results.push({
      printing_id: copy.printing_id,
      painting_id: copy.painting_id,
      window: episode?.index ?? null,
      original_s: time,
      verdict: time != null ? classify(copy, episode) : "unattributed",
      duplicate_in_window: duplicate,
      before_first_click: firstClick == null || copy.created < firstClick,
      capture_to_save_response_ms:
        scan?.frameEpoch != null && linked?.finishedAt != null
          ? Math.round(linked.finishedAt - scan.frameEpoch)
          : null,
    });
  }
  const episodes = presentations.map((episode) => {
    const submissions = scans.filter(
      (scan) => windowAt(presentations, scan.original_s) === episode,
    );
    const saved = results.filter((copy) => copy.window === episode.index);
    return {
      ...episode,
      // Do not hide a wrong first saved copy when a later attempt corrects it.
      outcome:
        episode.printing_id || episode.painting_id
          ? (saved[0]?.verdict ?? (submissions.length ? "no_record" : "no_submission"))
          : "unlabelled",
      requests: submissions.length,
      writes: saved.length,
      status_counts: counts(submissions.map((scan) => scan.status)),
      phase_samples: counts(
        phaseSamples
          .filter(
            ([time]) =>
              time >= episode.original_interval_s[0] && time < episode.original_interval_s[1],
          )
          .map(([, phase]) => phase),
      ),
    };
  });
  return {
    known_outcomes: counts(
      episodes
        .filter((episode) => episode.printing_id || episode.painting_id)
        .map((episode) => episode.outcome),
    ),
    duplicate_writes: results.filter((copy) => copy.duplicate_in_window).length,
    requests: {
      scan_statuses: counts(scans.map((scan) => scan.status)),
      scan_http_statuses: counts(scans.map((scan) => scan.httpStatus ?? "no_response")),
      write_http_statuses: counts(writes.map((write) => write.httpStatus ?? "no_response")),
      write_statuses: counts(writes.map((write) => write.status)),
    },
    episodes,
    scans: scans.map(
      ({ id, status, reason, httpStatus, httpMs, original_s, printingId, paintingId }) => ({
        status,
        reason,
        http_status: httpStatus,
        http_ms: httpMs,
        original_s,
        window: windowAt(presentations, original_s)?.index ?? null,
        candidate_printing_id: printingId,
        candidate_painting_id: paintingId,
        diagnostic: parseDiagnostic(journalDiagnostics.get(id)),
      }),
    ),
    writes: results,
  };
}
