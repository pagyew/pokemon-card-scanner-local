/** Deterministically package previously prepared metadata and pinned ONNX exports. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { packTarGzip } from "./bundles.mjs";

const { values } = parseArgs({
  options: Object.fromEntries(
    [
      "metadata-dir",
      "printed-text",
      "cardcorpus-license",
      "pokeapi-license",
      "models-dir",
      "onnx-dir",
      "ocr-dir",
      "ocr-license",
      "output-dir",
    ].map((name) => [name, { type: "string" }]),
  ),
});
for (const name of [
  "metadata-dir",
  "printed-text",
  "cardcorpus-license",
  "pokeapi-license",
  "models-dir",
  "onnx-dir",
  "ocr-dir",
  "ocr-license",
  "output-dir",
]) {
  if (!values[name]) throw new Error(`Required option: --${name}`);
}
const output = resolve(values["output-dir"]);
await mkdir(output, { recursive: true });

const models = resolve(values["models-dir"]);
const metadata = resolve(values["metadata-dir"]);
const ocr = resolve(values["ocr-dir"]);
const onnx = resolve(values["onnx-dir"]);
const onnxFiles = [
  "corner-reader-585ebe3b2cc3e70e-v1.onnx",
  "detector-a6d67bdfd6ce774f-v1.onnx",
  "matcher-16835719c1e117ec-v1.onnx",
  "number-reader-3a8315e82295ef61-v1.onnx",
  "picker-d62b1be736666a5a-v1.onnx",
];
const auxiliary = [
  "SHA256SUMS",
  "LICENSE.md",
  "LICENSES/Apache-2.0.txt",
  "LICENSES/DINOv3-License.md",
  "NOTICE",
  "README.md",
  "pipeline.json",
  "models/corner-reader.json",
  "models/heads.safetensors",
  "models/language-classifier.onnx",
  "models/number-reader.json",
];
const metadataNotice = join(output, "DATA-NOTICE.txt");
await writeFile(
  metadataNotice,
  `PokéLocal 2026-12-05 prepared metadata

catalog.sqlite3: normalized catalog records for English, Japanese and Simplified Chinese.
printed-text.sqlite3: normalized move and ability names, card titles, HP and artwork identifiers.
dex.json: names, types, forms, evolution and catalog mappings for the collection Pokédex.

CardCorpus Authors (2026), CC BY 4.0, processed from
https://github.com/cardcorpus/pokemon-card-dataset/tree/28ee9506f4c291c3f219600c0231a0724744f6b3
See CardCorpus-LICENSE.txt. No card images or card rules-text paragraphs are included.

PokéAPI contributors, BSD 3-Clause, from
https://github.com/PokeAPI/pokeapi/tree/5787c890a4d0650e4c624bf1d17e5e7286b4500c
See PokeAPI-LICENSE.txt.

Pokémon and character names are trademarks of their respective rights holders.
These licenses do not grant rights in third-party Pokémon artwork or printed card text.
`,
);
const modelNotice = join(output, "MODEL-NOTICE.txt");
await writeFile(
  modelNotice,
  `PokéLocal prepared local inference assets

CardCorpus Authors (2026). Source weights and settings:
https://huggingface.co/cardcorpus/pokemon-card-scanner/tree/7023a525f30e7f5c09a7d0f74a0aeabc3a0167be
ONNX graphs were produced by the CardCorpus scanner's export path at
https://github.com/cardcorpus/pokemon-card-scanner/tree/f5363cb51363078b3e58a568ddededacec24a820
Exported to ONNX format, source model weights and purpose unchanged.

Built with DINOv3. The matcher ONNX is subject to the DINOv3 License
included under models/LICENSES/DINOv3-License.md.
The other CardCorpus graphs and auxiliary files are Apache 2.0,
as detailed in models/LICENSE.md and models/NOTICE.

PaddleOCR PP-OCRv5 mobile OCR models converted to ONNX by RapidAI,
ModelScope v3.10.0, Apache 2.0. See RapidOCR-MODEL-LICENSES.md.
`,
);

const catalog = {
  "catalog.sqlite3": join(metadata, "catalog.sqlite3"),
  "dex.json": join(metadata, "dex.json"),
  "printed-text.sqlite3": resolve(values["printed-text"]),
  "licenses/data/NOTICE.txt": metadataNotice,
  "licenses/data/CardCorpus-LICENSE.txt": resolve(values["cardcorpus-license"]),
  "licenses/data/PokeAPI-LICENSE.txt": resolve(values["pokeapi-license"]),
};
const runtime = {
  ...Object.fromEntries(auxiliary.map((name) => [`models/${name}`, join(models, name)])),
  ...Object.fromEntries(onnxFiles.map((name) => [`onnx/${name}`, join(onnx, name)])),
  "ocr/ch_PP-OCRv5_det_mobile.onnx": join(ocr, "ch_PP-OCRv5_det_mobile.onnx"),
  "ocr/ch_PP-OCRv5_rec_mobile.onnx": join(ocr, "ch_PP-OCRv5_rec_mobile.onnx"),
  "licenses/onnx/NOTICE.txt": modelNotice,
  "licenses/onnx/RapidOCR-MODEL-LICENSES.md": resolve(values["ocr-license"]),
};
const indexNames = [
  "cards.jsonl.gz",
  "dupe-groups.json",
  "embeddings.npy",
  "picker-embeddings.npy",
  "picker-rows.json",
  "release.json",
  "rows.json",
  "verifier-pictures.json",
];
async function descriptor(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes: (await stat(path)).size, sha256: hash.digest("hex") };
}
async function describeFiles(sources) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(sources).map(async ([name, path]) => [name, await descriptor(path)]),
    ),
  );
}
async function bundle(name, sources) {
  const path = join(output, name);
  await packTarGzip(path, sources);
  return { name, ...(await descriptor(path)), files: await describeFiles(sources) };
}

const upstream = Object.fromEntries(
  (await readFile(join(models, "SHA256SUMS"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => [line.slice(66), line.slice(0, 64)]),
);
const index = await describeFiles(
  Object.fromEntries(indexNames.map((name) => [`index/${name}`, join(models, "index", name)])),
);
for (const [file, { sha256 }] of Object.entries(index)) {
  if (sha256 !== upstream[file]) throw new Error(`Unexpected upstream index file: ${file}`);
}
const [catalogAsset, runtimeAsset] = await Promise.all([
  bundle("pokelocal-node-catalog-v1.tar.gz", catalog),
  bundle("pokelocal-node-onnx-v1.tar.gz", runtime),
]);
const manifest = { tag: "data-node-v1", catalog: catalogAsset, runtime: runtimeAsset, index };
await writeFile(join(output, "data-node-v1.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(JSON.stringify({ catalog: catalogAsset, runtime: runtimeAsset }, null, 2));
