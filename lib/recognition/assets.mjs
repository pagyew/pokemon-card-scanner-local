import { createReadStream, existsSync } from "node:fs";
import { open, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { createGunzip } from "node:zlib";
import { NativeRankKernel, sameRankSource, useNativeRank } from "./rank-kernel.mjs";

export const CORE_LANGUAGES = Object.freeze(["en", "ja", "zh-Hans"]);

export class ScannerUnavailable extends Error {}

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const normalized = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .trim();
export const normalizeNumber = (text) =>
  normalized(text)
    .replace(/\s+/gu, "")
    .replace(/(^|\/)0+(?=[0-9])/g, "$1");

export function normalizeLanguage(value) {
  const name = normalized(value);
  if (!name || ["auto", "all", "any"].includes(name)) return null;
  if (["en", "english"].includes(name)) return "en";
  if (["ja", "japanese", "jp"].includes(name)) return "ja";
  if (["zh-hans", "zh_hans", "zh-cn", "zh", "cn", "simplified chinese"].includes(name))
    return "zh-Hans";
  throw new RangeError(`Unsupported language: ${value}`);
}

function float16Values() {
  const table = new Float32Array(65536);
  for (let bits = 0; bits < table.length; bits++) {
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    const value =
      exponent === 31
        ? fraction
          ? NaN
          : Infinity
        : exponent
          ? (1 + fraction / 1024) * 2 ** (exponent - 15)
          : fraction * 2 ** -24;
    table[bits] = bits & 0x8000 ? -value : value;
  }
  return table;
}

const FLOAT16 = float16Values();

export function numpyMatrix(buffer) {
  if (
    buffer[0] !== 0x93 ||
    buffer.toString("ascii", 1, 6) !== "NUMPY" ||
    ![1, 2, 3].includes(buffer[6])
  ) {
    throw new ScannerUnavailable("Invalid scanner NPY matrix");
  }
  const shortLength = buffer[6] === 1;
  const headerStart = shortLength ? 10 : 12;
  const offset = headerStart + (shortLength ? buffer.readUInt16LE(8) : buffer.readUInt32LE(8));
  const header = buffer.toString("ascii", headerStart, offset);
  const shape = header.match(/['"]shape['"]\s*:\s*\(\s*(\d+)\s*,\s*(\d+)\s*,?\s*\)/u);
  const dtype = header.match(/['"]descr['"]\s*:\s*['"]<f([24])['"]/u);
  if (!shape || !dtype || !/['"]fortran_order['"]\s*:\s*False/u.test(header)) {
    throw new ScannerUnavailable("Unsupported scanner matrix dtype or shape");
  }
  const [, rowCount, columnCount] = shape.map(Number);
  const bytesPerElement = Number(dtype[1]);
  const count = rowCount * columnCount;
  if (
    offset > buffer.length ||
    count < 1 ||
    offset + count * bytesPerElement !== buffer.length ||
    (buffer.byteOffset + offset) % bytesPerElement !== 0
  ) {
    throw new ScannerUnavailable("Incomplete scanner matrix");
  }
  const data = new (bytesPerElement === 2 ? Uint16Array : Float32Array)(
    buffer.buffer,
    buffer.byteOffset + offset,
    count,
  );
  return { data, rowCount, columnCount, offset, half: bytesPerElement === 2 };
}

export function tensorHeads(buffer) {
  const length = Number(buffer.readBigUInt64LE(0));
  if (length > buffer.length - 8) throw new ScannerUnavailable("Incomplete orientation weights");
  const descriptors = JSON.parse(buffer.toString("utf8", 8, length + 8));
  const entries = {};
  for (const [name, descriptor] of Object.entries(descriptors)) {
    if (!descriptor || descriptor.dtype !== "F32") continue;
    const [start, end] = descriptor.data_offsets;
    const size = descriptor.shape.reduce((total, current) => total * current, 1);
    if (start < 0 || end > buffer.length - length - 8 || end - start !== 4 * size) {
      throw new ScannerUnavailable("Invalid orientation weight layout");
    }
    const unpacked = new Float32Array(size);
    for (let i = 0; i < size; i++) unpacked[i] = buffer.readFloatLE(length + 8 + start + i * 4);
    entries[name] = { data: unpacked, shape: descriptor.shape };
  }
  return entries;
}

async function indexMatrix(file, native) {
  if (!native) return { matrix: numpyMatrix(await readFile(file)) };
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat({ bigint: true });
    const matrix = numpyMatrix(await handle.readFile());
    const source = sameRankSource(stat, await handle.stat({ bigint: true }))
      ? { path: file, stat }
      : null;
    return { matrix, source };
  } finally {
    await handle.close();
  }
}

async function indexPart(folder, native) {
  const [handles, groups, { matrix, source }] = await Promise.all([
    readJson(path.join(folder, "rows.json")),
    readJson(path.join(folder, "dupe-groups.json")),
    indexMatrix(path.join(folder, "embeddings.npy"), native),
  ]);
  if (handles.length !== matrix.rowCount)
    throw new ScannerUnavailable("Fingerprint rows do not match index");
  const rows = new Map(),
    standIns = new Map();
  const input = createReadStream(path.join(folder, "cards.jsonl.gz"));
  const unpacked = input.pipe(createGunzip());
  input.on("error", (error) => unpacked.destroy(error));
  for await (const line of createInterface({ input: unpacked, crlfDelay: Infinity })) {
    if (!line) continue;
    const source = JSON.parse(line);
    const printingId =
      source.print ?? (source.set && source.card ? `${source.set}/${source.card}` : null);
    const group = groups[source.handle];
    const row = {
      printingId,
      group,
      artwork: source.artwork_group ?? null,
      language: source.language,
      number: source.number,
      setId: source.set,
      prior: source.scan_prior ?? 0,
    };
    rows.set(source.handle, row);
    if (group && printingId && !standIns.has(group)) standIns.set(group, row);
  }
  const records = handles.map((handle) => {
    const row = rows.get(handle);
    return row?.printingId ? row : (standIns.get(groups[handle]) ?? null);
  });
  return { matrix, records, source };
}

export function cosine(matrix, row, vector) {
  const { data, columnCount, half } = matrix;
  let value = 0,
    second = 0,
    third = 0,
    fourth = 0;
  const offset = row * columnCount;
  const end = columnCount - (columnCount % 4);
  if (half) {
    for (let i = 0; i < end; i += 4) {
      value += FLOAT16[data[offset + i]] * vector[i];
      second += FLOAT16[data[offset + i + 1]] * vector[i + 1];
      third += FLOAT16[data[offset + i + 2]] * vector[i + 2];
      fourth += FLOAT16[data[offset + i + 3]] * vector[i + 3];
    }
    for (let i = end; i < columnCount; i++) value += FLOAT16[data[offset + i]] * vector[i];
  } else {
    for (let i = 0; i < end; i += 4) {
      value += data[offset + i] * vector[i];
      second += data[offset + i + 1] * vector[i + 1];
      third += data[offset + i + 2] * vector[i + 2];
      fourth += data[offset + i + 3] * vector[i + 3];
    }
    for (let i = end; i < columnCount; i++) value += data[offset + i] * vector[i];
  }
  return value + second + third + fourth;
}

function addRanked(ranked, entry, similarity, limit) {
  if (ranked.length === limit && similarity <= ranked.at(-1).similarity) return;
  const position = ranked.findIndex((row) => row.printingId === entry.printingId);
  if (position >= 0) {
    if (ranked[position].similarity >= similarity) return;
    ranked.splice(position, 1);
  }
  const before = ranked.findIndex((row) => similarity > row.similarity);
  ranked.splice(before === -1 ? ranked.length : before, 0, { ...entry, similarity });
  if (ranked.length > limit) ranked.pop();
}

const MAX_NORM_SQUARED = 1.21;
const ROUNDING_MARGIN = 0.0001;

// For up to 512 FP32 multiply-adds, bounded input norms imply a dot-product
// error below half this margin. Native scores can only be used to shortlist.
function boundedRows({ data, columnCount, half }) {
  if (!half || columnCount > 512) return false;
  for (let offset = 0; offset < data.length; offset += columnCount) {
    let square = 0;
    for (let j = 0; j < columnCount; j++) square += FLOAT16[data[offset + j]] ** 2;
    if (!Number.isFinite(square) || square > MAX_NORM_SQUARED) return false;
  }
  return true;
}

function boundedQuery(vector) {
  let square = 0;
  for (const value of vector) square += value ** 2;
  return Number.isFinite(square) && square <= MAX_NORM_SQUARED;
}

function minimum(ranked, limit) {
  return ranked.length === limit ? ranked.at(-1).similarity - ROUNDING_MARGIN : -Infinity;
}

export class VisualIndex {
  constructor(parts, kernel = null) {
    this.parts = parts;
    this.kernel = kernel;
  }

  static async load(folder) {
    const release = await readJson(path.join(folder, "release.json"));
    const parts = release.parts?.length ? release.parts : [{ path: "." }];
    const native = parts.length === 1 && useNativeRank();
    const loaded = [];
    for (const part of parts) {
      const directory = path.resolve(folder, part.path);
      if (directory !== folder && !directory.startsWith(`${folder}${path.sep}`)) {
        throw new ScannerUnavailable("Unexpected scanner index part path");
      }
      loaded.push(await indexPart(directory, native));
    }
    const { matrix, source } = loaded[0];
    const kernel =
      native && source && boundedRows(matrix) ? await NativeRankKernel.load(source, matrix) : null;
    return new VisualIndex(loaded, kernel);
  }

  async rank(vector, limit = 12, selected = null, setId = null, printingIds = null) {
    const request = { limit, selected, setId, printingIds };
    const kernel = this.kernel;
    if (kernel && !printingIds && vector.length === kernel.columns && boundedQuery(vector)) {
      try {
        const approximate = await kernel.scores(vector);
        const first = this.#rank(vector, request, approximate);
        const cutoffs = {
          core: minimum(first.core, limit),
          worldwide: minimum(first.worldwide, limit),
        };
        return this.#rank(vector, request, approximate, cutoffs);
      } catch {
        if (this.kernel === kernel) await this.close().catch(() => {});
      }
    }
    return this.#rank(vector, request);
  }

  async close() {
    const kernel = this.kernel;
    this.kernel = null;
    await kernel?.close();
  }

  #rank(vector, { limit, selected, setId, printingIds }, approximate, cutoffs) {
    const core = [],
      worldwide = [];
    for (const { matrix, records } of this.parts) {
      if (vector.length !== matrix.columnCount)
        throw new ScannerUnavailable("Fingerprint model and index disagree");
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (!record || (printingIds && !printingIds.has(record.printingId))) continue;
        const isCore =
          CORE_LANGUAGES.includes(record.language) &&
          (!selected || record.language === selected) &&
          (!setId || record.setId === setId);
        if (approximate && !Number.isFinite(approximate[i]))
          throw new Error("Non-finite fingerprint score");
        if (
          cutoffs &&
          approximate[i] < cutoffs.worldwide &&
          (!isCore || approximate[i] < cutoffs.core)
        )
          continue;
        const similarity = approximate && !cutoffs ? approximate[i] : cosine(matrix, i, vector);
        if (!Number.isFinite(similarity)) continue;
        addRanked(worldwide, record, similarity, limit);
        if (isCore) addRanked(core, record, similarity, limit);
      }
    }
    return { core, worldwide };
  }
}

export class PrintIndex {
  constructor(groups, groupForPrint) {
    this.groups = groups;
    this.groupForPrint = groupForPrint;
  }

  static async load(folder) {
    const release = await readJson(path.join(folder, "release.json"));
    const groups = new Map(),
      groupForPrint = new Map();
    for (const part of release.parts?.length ? release.parts : [{ path: "." }]) {
      const directory = path.resolve(folder, part.path);
      if (directory !== folder && !directory.startsWith(`${folder}${path.sep}`)) continue;
      if (!existsSync(path.join(directory, "picker-embeddings.npy"))) continue;
      const [matrix, records] = await Promise.all([
        readFile(path.join(directory, "picker-embeddings.npy")).then(numpyMatrix),
        readJson(path.join(directory, "picker-rows.json")),
      ]);
      if (matrix.rowCount !== records.length)
        throw new ScannerUnavailable("Print picker rows do not match index");
      for (let i = 0; i < records.length; i++) {
        const { print: id, group } = records[i];
        if (!group || !id) continue;
        const key = `${part.path}:${group}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ id, matrix, row: i });
        groupForPrint.set(id, key);
      }
    }
    return new PrintIndex(groups, groupForPrint);
  }

  group(printingId) {
    return this.groups.get(this.groupForPrint.get(printingId)) ?? [];
  }

  rank(features, group) {
    const scores = new Map();
    for (const { id, matrix, row } of group) {
      if (matrix.columnCount !== features.length) continue;
      const score = cosine(matrix, row, features);
      if (score > (scores.get(id) ?? -Infinity)) scores.set(id, score);
    }
    return scores;
  }
}

export class LocalCatalog {
  constructor(dataDir) {
    this.db = new DatabaseSync(path.join(dataDir, "catalog.sqlite3"), { readOnly: true });
    this.card = this.db.prepare("SELECT record FROM cards WHERE printing_id = ?");
    this.byPainting = this.db.prepare(
      "SELECT record FROM cards WHERE painting_id = ? AND language = ? ORDER BY printing_id LIMIT ?",
    );
    this.allByPainting = this.db.prepare(
      "SELECT printing_id, language FROM cards WHERE painting_id = ?",
    );
    this.withNumber = this.db
      .prepare(`SELECT record FROM cards WHERE painting_id = ? AND language = ?
      AND (number = ? OR number_short = ?) AND (? IS NULL OR set_id = ?) ORDER BY printing_id LIMIT 2`);
    this.byTitle = this.db.prepare(
      "SELECT record FROM cards WHERE language = ? AND instr(search_text, ?) > 0 LIMIT 100",
    );
    this.languages = new Set(
      this.db
        .prepare("SELECT DISTINCT language FROM cards")
        .all()
        .map((row) => row.language),
    );
    this.text = null;
    const localText = path.join(dataDir, "printed-text.sqlite3");
    if (existsSync(localText)) {
      const source = new DatabaseSync(localText, { readOnly: true });
      const version = source.prepare("PRAGMA user_version").get().user_version;
      if ([1, 2].includes(version)) {
        this.text = source;
        this.group = source.prepare(
          "SELECT printing_id, language, title, moves FROM art LEFT JOIN text USING (printing_id) WHERE painting_id = ?",
        );
        this.proofGroup =
          version === 2
            ? source.prepare(
                "SELECT printing_id, language, title, moves, hp FROM art LEFT JOIN text USING (printing_id) WHERE painting_id = ?",
              )
            : null;
        this.hp =
          version === 2 ? source.prepare("SELECT hp FROM text WHERE printing_id = ?") : null;
      } else source.close();
    }
  }

  get(id) {
    return this.records([this.card.get(id)])[0] ?? null;
  }

  siblings(painting, language, limit = 12) {
    return this.records(this.byPainting.all(painting, language, limit));
  }

  number(painting, language, number, setId = null) {
    return this.records(this.withNumber.all(painting, language, number, number, setId, setId));
  }

  printedCodeNumber(code, number) {
    this.byPrintedCode ??= this.db.prepare(
      `SELECT record FROM cards WHERE number_short = ? AND number = ?
      AND upper(trim(json_extract(record, '$.set_code'))) = ? LIMIT 2`,
    );
    return this.records(this.byPrintedCode.all(number.split("/")[0], number, code));
  }

  named(language, value) {
    return this.records(this.byTitle.all(language, normalized(value)));
  }

  textGroup(painting) {
    return this.group?.all(painting) ?? [];
  }

  printedSiblings(painting) {
    const printed = this.proofGroup?.all(painting) ?? this.textGroup(painting);
    const listed = new Map(printed.map((row) => [row.printing_id, row]));
    for (const card of this.allByPainting.all(painting)) {
      const printed = listed.get(card.printing_id);
      if (!printed || printed.language !== card.language) listed.set(card.printing_id, card);
    }
    return [...listed.values()];
  }

  hitPoints(id) {
    return this.hp?.get(id)?.hp ?? null;
  }

  close() {
    try {
      this.text?.close();
    } finally {
      this.db.close();
    }
  }

  records(rows) {
    return rows.filter(Boolean).map((row) => {
      const record = JSON.parse(row.record);
      if (record.original_name?.trim()) record.name = record.original_name.trim();
      return record;
    });
  }
}

export async function paths(dataDir) {
  const local = path.join(dataDir, "models");
  const modelDir = path.join(local, "models");
  const compiledDir = path.join(dataDir, "onnx");
  const compiled = await readdir(compiledDir);
  function model(kind) {
    const matches = compiled.filter((file) =>
      new RegExp(`^${kind}-[a-f0-9]+-v1\\.onnx$`, "u").test(file),
    );
    if (matches.length !== 1)
      throw new ScannerUnavailable(`Prepare the pinned ONNX ${kind} model first`);
    return path.join(compiledDir, matches[0]);
  }
  const [config, heads, numbers, corners] = await Promise.all([
    readJson(path.join(local, "pipeline.json")),
    readFile(path.join(modelDir, "heads.safetensors")).then(tensorHeads),
    readJson(path.join(modelDir, "number-reader.json")),
    readJson(path.join(modelDir, "corner-reader.json")),
  ]);
  return {
    config,
    heads,
    numbers,
    corners,
    index: path.join(local, "index"),
    detector: model("detector"),
    matcher: model("matcher"),
    number: model("number-reader"),
    corner: model("corner-reader"),
    picker: model("picker"),
    language: path.join(modelDir, "language-classifier.onnx"),
    textRecognizer: path.join(dataDir, "ocr", "ch_PP-OCRv5_rec_mobile.onnx"),
    textDetector: path.join(dataDir, "ocr", "ch_PP-OCRv5_det_mobile.onnx"),
  };
}
