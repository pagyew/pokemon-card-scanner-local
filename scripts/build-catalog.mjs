import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readSourceFiles } from "../lib/preparation/bundles.mjs";
import { buildCatalogTables, catalogLanguages } from "../lib/preparation/catalog-source.mjs";
import { linkDex, nationalDex } from "../lib/preparation/dex-source.mjs";
import { parseCsv } from "../lib/preparation/source-csv.mjs";

const switches = ["sources", "cardcorpus-archive", "pokeapi-data", "pokeapi-license", "output-dir"];
const { values } = parseArgs({
  options: {
    ...Object.fromEntries(switches.map((name) => [name, { type: "string" }])),
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "node scripts/build-catalog.mjs --output-dir NEW_DIR [--sources DATA/sources] [--cardcorpus-archive FILE] [--pokeapi-data DIR] [--pokeapi-license FILE]",
  );
  process.exit(0);
}
if (!values["output-dir"]) throw new Error("Required option: --output-dir NEW_DIR");

const manifest = JSON.parse(
  await readFile(new URL("../lib/preparation/catalog-sources.json", import.meta.url), "utf8"),
);
const sourceDirectory = resolve(values.sources || "data/sources");
const archive = resolve(values["cardcorpus-archive"] || join(sourceDirectory, "cardcorpus.tar.gz"));
const pokeapi = resolve(
  values["pokeapi-data"] || join(sourceDirectory, "pokeapi", manifest.pokeapi.revision),
);
const output = resolve(values["output-dir"]);

async function describe(file) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  return { bytes: (await stat(file)).size, sha256: hash.digest("hex") };
}

async function verify(file, wanted) {
  const actual = await describe(file);
  if (actual.bytes !== wanted.bytes || actual.sha256 !== wanted.sha256)
    throw new Error(`Source checksum mismatch: ${file}`);
}

async function requireNewOutput() {
  const physical = await lstat(output).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (physical) throw new Error(`Output directory already exists: ${output}`);
}

await requireNewOutput();
await verify(archive, manifest.cardcorpus);
if (values["pokeapi-license"])
  await verify(resolve(values["pokeapi-license"]), manifest.pokeapi.license_file);
const tables = {};
for (const [name, descriptor] of Object.entries(manifest.pokeapi.files)) {
  const source = join(pokeapi, name);
  await verify(source, descriptor);
  tables[name.slice(0, -4)] = parseCsv(await readFile(source, "utf8"));
}

const prefix = `pokemon-card-dataset-${manifest.cardcorpus.revision}/`;
const include = /^(?:LICENSE|NOTICE|v1\/(?:pokemon\.json|(?:sets|text)\/[^/]+\/[^/]+\.json))$/u;
async function* cardFiles() {
  for await (const [name, bytes] of readSourceFiles(
    archive,
    (name) => name.startsWith(prefix) && include.test(name.slice(prefix.length)),
  )) {
    yield [name.slice(prefix.length), bytes];
  }
}

await mkdir(dirname(output), { recursive: true });
const staging = await mkdtemp(join(dirname(output), ".pokelocal-catalog-"));
try {
  const species = nationalDex(tables);
  const source = await buildCatalogTables(staging, manifest.cardcorpus.revision, cardFiles());
  await writeFile(
    join(staging, "printed-names.json"),
    JSON.stringify(source.supplementalNames, null, 2) + "\n",
  );
  await writeFile(
    join(staging, "set-release-dates.json"),
    JSON.stringify(source.setReleaseDates, null, 2) + "\n",
  );
  const mappings = linkDex(species, source.corpusSpecies, source.dexCards);
  await writeFile(
    join(staging, "dex.json"),
    JSON.stringify({
      version: 1,
      pokeapi_revision: manifest.pokeapi.revision,
      catalog_mapped: true,
      catalog_languages: [...catalogLanguages].sort(),
      species,
      ...mappings,
    }),
  );
  const licenseDirectory = join(staging, "licenses", "data");
  await mkdir(licenseDirectory, { recursive: true });
  await writeFile(join(licenseDirectory, "CardCorpus-LICENSE.txt"), source.license);
  await writeFile(join(licenseDirectory, "CardCorpus-NOTICE.txt"), source.notice);
  if (values["pokeapi-license"])
    await writeFile(
      join(licenseDirectory, "PokeAPI-LICENSE.txt"),
      await readFile(resolve(values["pokeapi-license"])),
    );
  const files = Object.fromEntries(
    await Promise.all(
      ["catalog.sqlite3", "dex.json", "printed-text.sqlite3"].map(async (name) => [
        name,
        await describe(join(staging, name)),
      ]),
    ),
  );
  const report = {
    schema: 1,
    sources: { cardcorpus: manifest.cardcorpus, pokeapi: manifest.pokeapi },
    files,
    counts: {
      cards: source.dexCards.length,
      species: species.length,
      art: source.artCount,
      text: source.textCount,
      ...mappings,
    },
  };
  await writeFile(join(staging, "catalog-build.json"), JSON.stringify(report, null, 2) + "\n");
  await requireNewOutput();
  await rename(staging, output);
  console.log(JSON.stringify({ output, ...report.counts }, null, 2));
} finally {
  await rm(staging, { recursive: true, force: true });
}
