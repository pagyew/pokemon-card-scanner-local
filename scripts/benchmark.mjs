import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { scan, warmup } from "../lib/recognition/index.mjs";

const APP = fileURLToPath(new URL("../", import.meta.url));
const LANGUAGES = ["en", "ja", "zh-Hans"];
const IMAGE_LIMIT = 40_000_000;
const AUTO = new Set(["exact", "art"]);
const JPEG = { quality: 90, chromaSubsampling: "4:2:0" };
const STRESS_JPEG = { quality: 96, chromaSubsampling: "4:4:4" };
const ARTIFACT = "pokelocal-recognition-v1";

const help = `Usage: node scripts/benchmark.mjs --inputs DOCS_SOURCE --data-dir DATA --out NEW_DIR [options]

--inputs DIR       Folder containing paths named by the manifest (usually the upstream checkout root)
--data-dir DIR     Prepared, local Node inference data (read only)
--manifest FILE    JSONL label manifest, optionally repeated (default: docs/benchmark/public.jsonl)
--out DIR          New directory for JSON and JSONL results
--warmup N         Number of sample scans excluded from timing (default: 3)
--validate         Check labels and input hashes without loading assets or creating output
--help, -h         Show usage

The benchmark does not download assets, write collections, or save images.`;

function relativeFile(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !path.posix.isAbsolute(value) &&
    !path.win32.isAbsolute(value) &&
    !value.includes("\\") &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

const shaValue = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shaValid = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const rounded = (value) => Math.round(value * 10) / 10;
const ratio = (count, total) => (total ? Math.round((count / total) * 100000) / 100000 : null);

async function shaFile(file) {
  const hash = createHash("sha256");
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest("hex");
}

function parseExpected(expected, id) {
  if (expected === null) return null;
  if (
    !expected ||
    !["printing_id", "painting_id"].some(
      (key) => typeof expected[key] === "string" && expected[key],
    )
  ) {
    throw new Error(`Case ${id}: expected must contain a printing_id, a painting_id, or be null`);
  }
  return Object.fromEntries(
    ["printing_id", "painting_id"]
      .filter((key) => expected[key])
      .map((key) => {
        if (typeof expected[key] !== "string" || !expected[key].length)
          throw new Error(`Case ${id}: invalid ${key}`);
        return [key, expected[key]];
      }),
  );
}

function parseCase(row, ordinal) {
  const {
    id,
    file,
    crop,
    synthetic,
    source_sha256,
    source_url,
    label,
    suite = "public",
    language = null,
  } = row ?? {};
  if (typeof id !== "string" || !/^[\w.\-#]+$/u.test(id))
    throw new Error(`Invalid case ID at row ${ordinal}`);
  if (
    !["public", "glare", "negative", "local"].includes(suite) ||
    (language && !LANGUAGES.includes(language))
  ) {
    throw new Error(`Case ${id}: invalid suite or language`);
  }
  if (synthetic && !["glare", "playing-card", "empty-field"].includes(synthetic))
    throw new Error(`Case ${id}: unknown synthetic recipe`);
  const derivedNegative = ["playing-card", "empty-field"].includes(synthetic);
  if ((!derivedNegative && !relativeFile(file)) || (derivedNegative && file !== undefined))
    throw new Error(`Case ${id}: supply a relative input path`);
  if (
    crop !== undefined &&
    (!Array.isArray(crop) ||
      crop.length !== 4 ||
      crop.some((value) => !Number.isSafeInteger(value) || value < 0) ||
      crop[2] <= crop[0] ||
      crop[3] <= crop[1])
  )
    throw new Error(`Case ${id}: invalid EXIF-oriented crop [left, top, right, bottom]`);
  if (source_sha256 !== undefined && !shaValid(source_sha256))
    throw new Error(`Case ${id}: invalid input SHA-256`);
  if (
    source_url !== undefined &&
    (!URL.canParse(source_url) || new URL(source_url).protocol !== "https:")
  )
    throw new Error(`Case ${id}: invalid HTTPS source URL`);
  if (
    label !== undefined &&
    (!relativeFile(label.file) ||
      !Number.isSafeInteger(label.index) ||
      label.index < 1 ||
      !shaValid(label.sha256))
  ) {
    throw new Error(`Case ${id}: invalid upstream label locator`);
  }
  const expected = parseExpected(row.expected, id);
  if ((derivedNegative && expected !== null) || (synthetic === "glare" && (!crop || !expected)))
    throw new Error(`Case ${id}: invalid expectation or glare input`);
  return {
    id,
    suite,
    language,
    file,
    crop,
    synthetic,
    source_sha256,
    source_url,
    label: label && { file: label.file, index: label.index, sha256: label.sha256 },
    expected,
  };
}

async function loadManifests(files) {
  const cases = [],
    manifests = [],
    ids = new Set();
  for (const file of files) {
    const bytes = await readFile(file);
    manifests.push({ name: path.basename(file), sha256: shaValue(bytes) });
    for (const [i, line] of bytes.toString("utf8").split(/\r?\n/u).entries()) {
      if (!line.trim()) continue;
      let row;
      try {
        row = parseCase(JSON.parse(line), i + 1);
      } catch (error) {
        throw new Error(`${path.basename(file)} line ${i + 1}: ${error.message}`);
      }
      if (ids.has(row.id)) throw new Error(`Duplicate benchmark case ID: ${row.id}`);
      ids.add(row.id);
      cases.push(row);
    }
  }
  if (!cases.length) throw new Error("Empty benchmark manifest");
  return { cases, manifests };
}

async function inputFile(root, name) {
  const candidate = await realpath(path.join(root, ...name.split("/")));
  if (!candidate.startsWith(root + path.sep))
    throw new Error(`Benchmark input escapes the local input directory: ${name}`);
  return candidate;
}

async function validateSources(root, cases) {
  const images = new Map(),
    labels = new Map();
  for (const row of cases) {
    if (row.file) {
      if (!images.has(row.file)) {
        const local = await inputFile(root, row.file);
        images.set(row.file, { local, sha256: await shaFile(local) });
      }
      if (row.source_sha256 && images.get(row.file).sha256 !== row.source_sha256)
        throw new Error(`Unexpected source bytes: ${row.file}`);
    }
    if (row.label) {
      if (!labels.has(row.label.file)) {
        const local = await inputFile(root, row.label.file);
        const bytes = await readFile(local);
        labels.set(row.label.file, {
          sha256: shaValue(bytes),
          data: JSON.parse(bytes.toString("utf8")),
        });
      }
      const verified = labels.get(row.label.file);
      if (
        verified.sha256 !== row.label.sha256 ||
        verified.data.cards?.[row.label.index - 1]?.label?.print !== row.expected?.printing_id
      ) {
        throw new Error(`Manual upstream label differs: ${row.id}`);
      }
    }
  }
  return { images, labels };
}

function svg(width, height, fragments) {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${fragments}</svg>`,
  );
}

function emptyOrPlayingCard(playing) {
  const index =
    '<path d="M26 61 48 10 70 61M34 43h28" fill="none" stroke="#b10e21" stroke-width="6"/>' +
    '<path d="M48 113C37 101 23 93 23 80c0-14 16-21 25-8 9-13 25-6 25 8 0 13-14 21-25 33Z" fill="#b10e21"/>';
  const paper =
    `<g transform="translate(230 133) rotate(11 210 292)"><rect x="9" y="16" width="420" height="584" rx="25" fill="#453b2f"/>` +
    '<rect width="420" height="584" rx="20" fill="#fffdf3" stroke="#cecabf" stroke-width="2"/>' +
    `<g transform="translate(18 15)">${index}</g>` +
    `<g transform="translate(402 569) rotate(180)">${index}</g>` +
    '<path d="M210 402C165 363 101 323 101 264c0-46 57-74 109-24 52-50 109-22 109 24 0 59-64 99-109 138Z" fill="#b10e21"/></g>';
  const background =
    '<defs><pattern id="wood" width="12" height="18" patternUnits="userSpaceOnUse"><rect width="12" height="18" fill="#776751"/>' +
    '<path d="M0 0h12" stroke="#70634f"/></pattern></defs><rect width="880" height="850" fill="url(#wood)"/>';
  return sharp(svg(880, 850, `${background}${playing ? paper : ""}`))
    .jpeg(STRESS_JPEG)
    .toBuffer();
}

async function glare(raw, width, height) {
  const points =
    `0,${Math.floor(height * 0.3)} ${width},${Math.floor(height * 0.09)} ` +
    `${width},${Math.floor(height * 0.25)} 0,${Math.floor(height * 0.46)}`;
  const stripe = await sharp(
    svg(
      width,
      height,
      `<rect width="${width}" height="${height}" fill="black"/><polygon points="${points}" fill="#cdcdcd"/>`,
    ),
  )
    .greyscale()
    .blur(Math.max(0.3, width * 0.027))
    .toColourspace("b-w")
    .raw()
    .toBuffer();
  if (stripe.length !== width * height)
    throw new Error("Unexpected image dimensions in glare mask");
  const white = [255, 254, 245];
  for (let i = 0; i < stripe.length; i++) {
    const weight = stripe[i] / 255;
    for (let c = 0; c < 3; c++)
      raw[i * 3 + c] = Math.round(raw[i * 3 + c] * (1 - weight) + white[c] * weight);
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg(STRESS_JPEG)
    .toBuffer();
}

async function frame(row, sources) {
  if (row.synthetic === "playing-card" || row.synthetic === "empty-field")
    return emptyOrPlayingCard(row.synthetic === "playing-card");
  const input = sources.images.get(row.file).local;
  if (!row.crop && row.suite === "local") return readFile(input);
  let image = sharp(input, { limitInputPixels: IMAGE_LIMIT, failOn: "error" }).autoOrient();
  if (row.crop) {
    const [left, top, right, bottom] = row.crop;
    image = image.extract({ left, top, width: right - left, height: bottom - top });
  }
  image = image.toColourspace("srgb").removeAlpha();
  if (row.synthetic !== "glare") {
    return image
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
      .jpeg(JPEG)
      .toBuffer();
  }
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  return glare(data, info.width, info.height);
}

async function listFiles(folder, predicate, prefix = "") {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isDirectory())
      found.push(...(await listFiles(path.join(folder, entry.name), predicate, relative + "/")));
    else if (predicate(relative)) found.push(relative);
  }
  return found.sort();
}

async function environment(dataDir, manifests, sources, warmup) {
  const lock = JSON.parse(await readFile(path.join(APP, "package-lock.json"), "utf8"));
  const packageInfo = JSON.parse(await readFile(path.join(APP, "package.json"), "utf8"));
  const indexDir = path.join(dataDir, "models", "index");
  const pipeline = path.join(dataDir, "models", "pipeline.json");
  const compiled = await listFiles(path.join(dataDir, "onnx"), (file) => file.endsWith(".onnx"));
  const index = await listFiles(indexDir, (file) => /\.(?:npy|json|jsonl\.gz)$/u.test(file));
  const engineFiles = await listFiles(path.join(APP, "lib", "recognition"), (file) =>
    file.endsWith(".mjs"),
  );
  const artifacts = [
    "catalog.sqlite3",
    "printed-text.sqlite3",
    "models/pipeline.json",
    "models/models/heads.safetensors",
    "models/models/language-classifier.onnx",
    "models/models/number-reader.json",
    "models/models/corner-reader.json",
    "ocr/ch_PP-OCRv5_rec_mobile.onnx",
    "ocr/ch_PP-OCRv5_det_mobile.onnx",
    ...compiled.map((file) => `onnx/${file}`),
    ...index.map((file) => `models/index/${file}`),
  ];
  const assetHashes = {};
  for (const file of artifacts)
    assetHashes[file] = existsSync(path.join(dataDir, file))
      ? await shaFile(path.join(dataDir, file))
      : null;
  const engineHashes = {};
  for (const file of engineFiles)
    engineHashes[file] = await shaFile(path.join(APP, "lib", "recognition", file));
  return {
    schema: ARTIFACT,
    version: packageInfo.version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? null,
    available_parallelism: availableParallelism(),
    onnxruntime_node: lock.packages?.["node_modules/onnxruntime-node"]?.version ?? null,
    sharp: sharp.versions,
    execution_provider: "CPUExecutionProvider",
    methodology: {
      warmup_cases: warmup,
      recognition: "sequential scan(Buffer, { dataDir }) with Auto language and no set filter",
      timing:
        "recognition from prepared frame bytes, excludes hashing, fixture generation, model initialization and pre-scan warmup",
      network: "the in-process scanner does not fetch at runtime and benchmark fetch is disabled",
      image_preprocessing:
        "EXIF orientation, manifest rectangle if present, longest side ≤1600 and JPEG quality 90; glare uses the deterministic SVG mask and JPEG quality 96",
    },
    index_release: JSON.parse(await readFile(path.join(indexDir, "release.json"), "utf8")),
    pipeline: JSON.parse(await readFile(pipeline, "utf8")),
    engine_sha256: engineHashes,
    assets_sha256: assetHashes,
    benchmark_sha256: await shaFile(fileURLToPath(import.meta.url)),
    manifests,
    images_sha256: Object.fromEntries(
      [...sources.images].map(([key, value]) => [key, value.sha256]),
    ),
    labels_sha256: Object.fromEntries(
      [...sources.labels].map(([key, value]) => [key, value.sha256]),
    ),
  };
}

function assess(row, output, milliseconds) {
  const first = output.candidates[0];
  const printing = first?.printing_id ?? null;
  const painting = first?.painting_id ?? null;
  const exact =
    row.expected?.printing_id && printing ? row.expected.printing_id === printing : null;
  const art =
    exact === true
      ? true
      : row.expected?.painting_id && painting
        ? row.expected.painting_id === painting
        : null;
  const correct = !AUTO.has(output.status)
    ? null
    : row.expected === null
      ? false
      : output.status === "exact"
        ? exact
        : art;
  const evidence = output.print_evidence ?? null;
  return {
    id: row.id,
    suite: row.suite,
    language: row.language,
    expected: row.expected,
    status: output.status,
    reason: output.reason,
    printing_id: printing,
    painting_id: painting,
    print_evidence: evidence,
    print_evidence_correct: evidence
      ? row.expected === null
        ? false
        : row.expected.printing_id
          ? evidence === row.expected.printing_id
          : null
      : null,
    correct_at_claimed_depth: correct,
    milliseconds,
  };
}

function summarize(rows) {
  const statuses = Object.fromEntries(
    ["exact", "art", "ambiguous", "unknown", "error"].map((status) => [
      status,
      rows.filter((row) => row.status === status).length,
    ]),
  );
  const claims = rows.filter((row) => AUTO.has(row.status));
  const correct = claims.filter((row) => row.correct_at_claimed_depth === true).length;
  const incorrect = claims.filter((row) => row.correct_at_claimed_depth === false).length;
  const insufficient = claims.length - correct - incorrect;
  const evidence = rows.filter((row) => row.print_evidence);
  const elapsed = rows
    .map((row) => row.milliseconds)
    .filter((value) => typeof value === "number")
    .sort((a, b) => a - b);
  const mid = Math.floor(elapsed.length / 2);
  return {
    cases: rows.length,
    statuses,
    automatic: {
      claims: claims.length,
      correct,
      wrong: incorrect,
      unverified: insufficient,
      precision_on_verifiable: ratio(correct, correct + incorrect),
      coverage: ratio(claims.length, rows.length),
    },
    exact_coverage: ratio(statuses.exact, rows.length),
    print_evidence: {
      claims: evidence.length,
      correct: evidence.filter((row) => row.print_evidence_correct === true).length,
      wrong: evidence.filter((row) => row.print_evidence_correct === false).length,
      not_counted_as_single_frame_exact: true,
    },
    warm_ms: {
      median: elapsed.length
        ? rounded(elapsed.length % 2 ? elapsed[mid] : (elapsed[mid - 1] + elapsed[mid]) / 2)
        : null,
      p95_nearest_rank: elapsed.length ? elapsed[Math.ceil(elapsed.length * 0.95) - 1] : null,
    },
  };
}

const putJson = (output, name, value) =>
  writeFile(path.join(output, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const putLines = (output, name, rows) =>
  writeFile(path.join(output, name), rows.map((row) => JSON.stringify(row)).join("\n") + "\n", {
    flag: "wx",
  });

async function main() {
  const { values } = parseArgs({
    options: {
      "data-dir": { type: "string" },
      inputs: { type: "string" },
      manifest: { type: "string", multiple: true },
      out: { type: "string" },
      warmup: { type: "string", default: "3" },
      validate: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if (!values.inputs || (!values.validate && (!values["data-dir"] || !values.out)))
    throw new Error(help);
  const root = await realpath(values.inputs);
  const { cases, manifests } = await loadManifests(
    values.manifest ?? [path.join(APP, "docs/benchmark/public.jsonl")],
  );
  const sources = await validateSources(root, cases);
  if (values.validate) {
    console.log(`${cases.length} labelled cases, ${sources.images.size} source files`);
    return;
  }
  const warmCount = Number(values.warmup);
  if (!Number.isSafeInteger(warmCount) || warmCount < 0 || warmCount > cases.length)
    throw new Error("Invalid warmup count");
  const dataDir = await realpath(values["data-dir"]);
  const output = path.resolve(values.out);
  const destinationParent = await realpath(path.dirname(output));
  const destination = path.join(destinationParent, path.basename(output));
  if (
    [dataDir, root].some((base) => destination === base || destination.startsWith(base + path.sep))
  ) {
    throw new Error("Use an output directory outside the data and input trees");
  }
  const firstPerLanguage = LANGUAGES.map((language) =>
    cases.find((row) => row.suite === "public" && row.language === language),
  ).filter(Boolean);
  const warmCases = [...new Set([...firstPerLanguage, ...cases])].slice(0, warmCount);
  const metadata = await environment(
    dataDir,
    manifests,
    sources,
    warmCases.map((row) => row.id),
  );
  globalThis.fetch = () => {
    throw new Error("Network disabled for the benchmark");
  };
  await mkdir(destination);
  const start = performance.now();
  await warmup(dataDir);
  metadata.initialize_ms = rounded(performance.now() - start);
  for (const row of warmCases) await scan(await frame(row, sources), { dataDir });
  await putJson(destination, "environment.json", metadata);
  await putLines(destination, "manifest.jsonl", cases);
  const rows = [];
  for (const input of cases) {
    let result;
    try {
      const image = await frame(input, sources);
      const started = performance.now();
      const output = await scan(image, { dataDir });
      result = assess(input, output, rounded(performance.now() - started));
    } catch (error) {
      // Store a class only, so file paths or environment-specific error details cannot leak into public artefacts.
      result = assess(
        input,
        { status: "error", candidates: [], reason: error.constructor.name },
        null,
      );
      console.error(`${input.id}: ${error.message}`);
    }
    rows.push(result);
    console.log(
      `${result.id} ${result.status}${result.milliseconds === null ? "" : ` ${result.milliseconds} ms`}`,
    );
  }
  await putLines(destination, "results.jsonl", rows);
  await putJson(destination, "metrics.json", {
    overall: summarize(rows),
    by_suite: Object.fromEntries(
      [...new Set(rows.map((row) => row.suite))].map((suite) => [
        suite,
        summarize(rows.filter((row) => row.suite === suite)),
      ]),
    ),
    public_by_language: Object.fromEntries(
      LANGUAGES.map((language) => [
        language,
        summarize(rows.filter((row) => row.suite === "public" && row.language === language)),
      ]),
    ),
    wrong_or_unverified: rows
      .filter(
        (row) =>
          (AUTO.has(row.status) && row.correct_at_claimed_depth !== true) ||
          row.print_evidence_correct === false,
      )
      .map((row) => row.id),
  });
  if (rows.some((row) => row.status === "error")) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
