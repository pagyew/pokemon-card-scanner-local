import { link, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import ort from "onnxruntime-node";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const WEIGHTS = "embeddings.npy";

// This graph has one external FP16 TensorProto (at the NPY payload offset),
// Cast(to=FLOAT), and Gemm(transB=1) in ONNX opset 13.
function varint(value) {
  const bytes = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Buffer.from([...bytes, value]);
}

const concat = (fields) => Buffer.concat(fields);
const integer = (field, value) => concat([varint(field * 8), varint(value)]);
const message = (field, value) => {
  const bytes = Buffer.from(value);
  return concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
};

function valueInfo(name, dims) {
  const shape = concat(dims.map((dim) => message(1, integer(1, dim))));
  const type = message(1, concat([integer(1, 1), message(2, shape)]));
  return concat([message(1, name), message(2, type)]);
}

function node(op, inputs, output, attribute, value) {
  const intAttribute = concat([message(1, attribute), integer(3, value), integer(20, 2)]);
  return message(
    1,
    concat([
      ...inputs.map((input) => message(1, input)),
      message(2, output),
      message(4, op),
      message(5, intAttribute),
    ]),
  );
}

function external(key, value) {
  return message(13, concat([message(1, key), message(2, String(value))]));
}

function model({ rowCount, columnCount, offset, data }) {
  const weights = concat([
    integer(1, rowCount),
    integer(1, columnCount),
    integer(2, 10),
    message(8, "W16"),
    external("location", WEIGHTS),
    external("offset", offset),
    external("length", data.byteLength),
    integer(14, 1),
  ]);
  const graph = concat([
    node("Cast", ["W16"], "W", "to", 1),
    node("Gemm", ["X", "W"], "Y", "transB", 1),
    message(2, "CardCorpus fingerprint score"),
    message(5, weights),
    message(11, valueInfo("X", [1, columnCount])),
    message(12, valueInfo("Y", [1, rowCount])),
  ]);
  return concat([integer(1, 8), message(7, graph), message(8, integer(2, 13))]);
}

export function sameRankSource(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

export function useNativeRank() {
  // Start on the measured host class. The JS path remains available on all hosts.
  return (
    process.platform === "darwin" &&
    process.arch === "arm64" &&
    totalmem() >= 24 * GIB &&
    process.env.POKELOCAL_RANK_KERNEL !== "js"
  );
}

export class NativeRankKernel {
  static async load(source, matrix) {
    if (!source || !matrix.half || matrix.data.byteLength > 320 * MIB) return null;
    let directory, session;
    try {
      directory = await mkdtemp(join(tmpdir(), "pokelocal-rank-"));
      const weights = join(directory, WEIGHTS);
      const graph = join(directory, "rank.onnx");
      // ONNX requires the initializer inside the private model directory.
      // A hard link shares the existing file's data blocks without copying bytes.
      await link(source.path, weights);
      if (!sameRankSource(source.stat, await stat(weights, { bigint: true }))) return null;
      await writeFile(graph, model(matrix), { flag: "wx" });
      session = await ort.InferenceSession.create(graph, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
        intraOpNumThreads: Math.min(6, Math.max(1, availableParallelism() - 1)),
        interOpNumThreads: 1,
        logSeverityLevel: 3,
      });
      if (sameRankSource(source.stat, await stat(weights, { bigint: true }))) {
        return new NativeRankKernel(session, matrix.rowCount, matrix.columnCount);
      }
    } catch {
      // The exact JS path is also used when the model or temporary files cannot be opened.
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
    await session?.release().catch(() => {});
    return null;
  }

  constructor(session, rows, columns) {
    this.session = session;
    this.rows = rows;
    this.columns = columns;
  }

  async scores(vector) {
    const input = new ort.Tensor("float32", vector, [1, this.columns]);
    const { Y } = await this.session.run({ X: input });
    if (Y.data.length !== this.rows) throw new Error("Fingerprint score shape disagrees");
    return Y.data;
  }

  close() {
    return this.session.release();
  }
}
