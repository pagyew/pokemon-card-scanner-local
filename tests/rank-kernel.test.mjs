import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { numpyMatrix, VisualIndex } from "../lib/recognition/assets.mjs";
import { NativeRankKernel } from "../lib/recognition/rank-kernel.mjs";

function fixture() {
  const magic = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 0, 0]);
  const dict = "{'descr': '<f2', 'fortran_order': False, 'shape': (6, 2), }";
  const header = Buffer.from(dict.padEnd(117, " ") + "\n");
  magic.writeUInt16LE(header.length, 8);
  const half = [
    0x3c00,
    0x0000, // baseline
    0x3c00,
    0x0001, // tiny nonzero contribution
    0x3c00,
    0x8001, // tiny negative contribution
    0x3c00,
    0x0002, // duplicate printing with better second picture
    0x3bff,
    0x0000,
    0x3800,
    0x3800,
  ];
  const payload = Buffer.alloc(half.length * 2);
  half.forEach((value, i) => payload.writeUInt16LE(value, i * 2));
  const bytes = Buffer.concat([magic, header, payload]);
  const records = [
    { printingId: "en:first", language: "en", setId: "set-a" },
    { printingId: "ja:first", language: "ja", setId: "set-b" },
    { printingId: "pt:first", language: "pt", setId: "set-a" },
    { printingId: "en:first", language: "en", setId: "set-a" },
    { printingId: "en:other", language: "en", setId: "set-b" },
    { printingId: "zh:first", language: "zh-Hans", setId: "set-a" },
  ];
  const vector = Float32Array.of(0.9, 0.25);
  return { bytes, vector, part: { matrix: numpyMatrix(bytes), records } };
}

test("external FP16 NPY retains exact order, ties and language scope", async (t) => {
  const { bytes, part, vector } = fixture();
  const dir = await mkdtemp(join(tmpdir(), "pokelocal-native-rank-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "source.npy");
  await writeFile(file, bytes);
  const metadata = await stat(file, { bigint: true });
  const kernel = await NativeRankKernel.load({ path: file, stat: metadata }, part.matrix);
  assert.ok(kernel, "the native model should read a local FP16 offset");
  const actual = new VisualIndex([part], kernel);
  t.after(() => actual.close());
  assert.equal((await stat(file, { bigint: true })).nlink, metadata.nlink);
  const reference = new VisualIndex([part]);
  for (const [limit, language, set, allowed] of [
    [1],
    [3],
    [2, "en"],
    [3, "ja", "set-b"],
    [2, null, null, new Set(["en:other"])],
  ]) {
    const expected = await reference.rank(vector, limit, language, set, allowed);
    assert.deepEqual(await actual.rank(vector, limit, language, set, allowed), expected);
  }
  assert.equal(actual.kernel, kernel);
});

test("an invalid score array falls back exactly and does not retry the failed kernel", async () => {
  const { part, vector } = fixture();
  let called = 0;
  let closed = 0;
  const broken = {
    columns: 2,
    async scores() {
      called++;
      return new Float32Array([NaN]);
    },
    async close() {
      closed++;
    },
  };
  const expected = await new VisualIndex([part]).rank(vector, 3);
  const actual = new VisualIndex([part], broken);
  assert.deepEqual(await actual.rank(vector, 3), expected);
  assert.deepEqual(await actual.rank(vector, 3), expected);
  assert.equal(called, 1);
  assert.equal(closed, 1);
});
