import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { unpackIndexZip, unpackTarGzip } from "./bundles.mjs";
import { Catalog } from "../server/catalog.mjs";

const manifest = JSON.parse(
  await readFile(new URL("./data-node-v1.json", import.meta.url), "utf8"),
);
const release = "https://github.com/pagyew/pokemon-card-scanner-local/releases/download";
const catalogRevision = "28ee9506f4c291c3f219600c0231a0724744f6b3";
const dexRevision = "5787c890a4d0650e4c624bf1d17e5e7286b4500c";
const indexZip = {
  name: "cardcorpus-index-2026-11-27.zip",
  bytes: 367_855_511,
  sha256: "ec766bfde2d4d21448db04054b0d50af4caaff8bd0c2a8e85362a51a721fc9c0",
};
const indexBase =
  "https://huggingface.co/cardcorpus/pokemon-card-scanner/resolve/7023a525f30e7f5c09a7d0f74a0aeabc3a0167be";
const catalogFiles = ["catalog.sqlite3", "dex.json", "printed-text.sqlite3"];

export function resolveDataDirectory(value) {
  const path = value || process.env.POKELOCAL_DATA || join(homedir(), ".local/share/pokelocal");
  return resolve(
    path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path,
  );
}

async function verified(path, spec) {
  try {
    const file = await stat(path);
    if (!file.isFile() || (spec.bytes !== undefined && file.size !== spec.bytes)) return false;
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(path)) digest.update(chunk);
    return digest.digest("hex") === spec.sha256;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function requireVerified(path, spec) {
  if (!(await verified(path, spec))) {
    throw new Error(`SHA-256 or size check failed for ${path}`);
  }
}

async function download(url, destination, spec) {
  await mkdir(dirname(destination), { recursive: true });
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(600_000),
        headers: { "User-Agent": "Pokelocal-Next-Setup/1" },
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
      await pipeline(
        Readable.fromWeb(response.body),
        createWriteStream(destination, { flags: "wx" }),
      );
      await requireVerified(destination, spec);
      return destination;
    } catch (error) {
      await rm(destination, { force: true });
      if (attempt === 2 || String(error.message).startsWith("HTTP 4")) {
        throw new Error(`Could not download ${url}: ${error.message}`, { cause: error });
      }
    }
  }
}

async function stageArchive(spec, source, tag, temporary, offline) {
  if (source) {
    const staged = join(temporary, spec.name);
    await copyFile(source, staged);
    await requireVerified(staged, spec);
    return staged;
  }
  if (offline) throw new Error(`Offline setup needs ${spec.name} or a matching installed asset`);
  return download(`${release}/${tag}/${spec.name}`, join(temporary, spec.name), spec);
}

async function present(path) {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function validLocalMetadata(path, name) {
  if (!(await present(path))) return false;
  try {
    if (name === "dex.json") {
      const dex = JSON.parse(await readFile(path, "utf8"));
      return (
        dex.version === 1 &&
        dex.pokeapi_revision === dexRevision &&
        Array.isArray(dex.species) &&
        dex.species.length >= 1_025
      );
    }
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      if (name === "catalog.sqlite3") {
        return (
          db.prepare("SELECT value FROM metadata WHERE key = 'revision'").get()?.value ===
            catalogRevision && Boolean(db.prepare("SELECT printing_id FROM cards LIMIT 1").get())
        );
      }
      return (
        db.prepare("PRAGMA user_version").get().user_version === 2 &&
        db.prepare("SELECT revision FROM source").get()?.revision === catalogRevision &&
        Boolean(db.prepare("SELECT hp FROM text LIMIT 1").get())
      );
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

async function unpackAndInstallTar(spec, archive, tag, root, missing, offline) {
  const temp = await mkdtemp(join(root, ".setup-tar-"));
  try {
    const filename = await stageArchive(spec, archive, tag, temp, offline);
    const stage = join(temp, "assets");
    await mkdir(stage);
    await unpackTarGzip(filename, stage, spec.files);
    await Promise.all(
      Object.entries(spec.files).map(([name, file]) => requireVerified(join(stage, name), file)),
    );
    for (const [name, path] of Object.entries(missing)) {
      await mkdir(dirname(path), { recursive: true });
      await rename(join(stage, name), path);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function installMetadata(data, options) {
  const missing = {};
  for (const name of catalogFiles) {
    if (!(await validLocalMetadata(join(data, name), name))) missing[name] = join(data, name);
  }
  if (!Object.keys(missing).length) return;
  for (const name of Object.keys(manifest.catalog.files)) {
    if (name.startsWith("licenses/")) missing[name] = join(data, name);
  }
  await unpackAndInstallTar(
    manifest.catalog,
    options.metadataArchive,
    manifest.tag,
    data,
    missing,
    options.offline,
  );
}

async function installRuntime(data, options) {
  const missing = {};
  for (const [name, file] of Object.entries(manifest.runtime.files)) {
    if (name.startsWith("licenses/")) continue;
    if (!(await verified(join(data, name), file))) missing[name] = join(data, name);
  }
  if (!Object.keys(missing).length) return;
  for (const name of Object.keys(manifest.runtime.files)) {
    if (name.startsWith("licenses/")) missing[name] = join(data, name);
  }
  await unpackAndInstallTar(
    manifest.runtime,
    options.runtimeArchive,
    manifest.tag,
    data,
    missing,
    options.offline,
  );
}

async function installIndex(data, options) {
  const base = join(data, "models");
  const missing = [];
  for (const [name, spec] of Object.entries(manifest.index)) {
    if (!(await verified(join(base, name), spec))) missing.push(name);
  }
  if (!missing.length) return;
  if (options.offline && !options.indexArchive) {
    throw new Error(`Offline setup needs ${indexZip.name} or a matching installed index`);
  }
  const temp = await mkdtemp(join(data, ".setup-index-"));
  try {
    const staged = join(temp, "assets");
    if (options.indexArchive || missing.length === Object.keys(manifest.index).length) {
      const source = await stageArchive(
        indexZip,
        options.indexArchive,
        "v0.1.0",
        temp,
        options.offline,
      );
      await unpackIndexZip(source, staged, manifest.index);
    } else {
      for (let offset = 0; offset < missing.length; offset += 3) {
        const batch = missing.slice(offset, offset + 3);
        const results = await Promise.allSettled(
          batch.map((name) =>
            download(`${indexBase}/${name}`, join(staged, name), manifest.index[name]),
          ),
        );
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      }
    }
    for (const name of missing) await requireVerified(join(staged, name), manifest.index[name]);
    for (const name of missing) {
      const destination = join(base, name);
      await mkdir(dirname(destination), { recursive: true });
      await rename(join(staged, name), destination);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function ownedPrintingIds(data) {
  const file = join(data, "collection.sqlite3");
  if (!(await present(file))) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const ids = new Set(
      db
        .prepare(
          `SELECT DISTINCT COALESCE(printing_id, json_extract(card, '$.printing_id')) AS id FROM copies WHERE json_valid(card)`,
        )
        .all()
        .map((row) => row.id),
    );
    const query = db.prepare("SELECT value FROM settings WHERE key=?");
    const dex = JSON.parse(query.get("dex")?.value ?? "{}");
    const binder = JSON.parse(query.get("binder")?.value ?? "{}");
    for (const prefs of [dex, binder?.dex]) {
      for (const id of Object.values(prefs?.preferred_prints || {}))
        if (typeof id === "string") ids.add(id);
    }
    return [...ids];
  } finally {
    db.close();
  }
}

export async function cacheReferences(
  data,
  { cacheOwned, cacheImages = [], cacheLanguages = [], cacheLimit, offline },
) {
  const catalog = new Catalog(data);
  if (!catalog.ready) throw Error("Сначала подготовь каталог командой npm run setup.");
  if (!cacheLanguages.every((lang) => ["en", "ja", "zh-Hans"].includes(lang)))
    throw Error("Языки кэша: en, ja, zh-Hans.");
  if (cacheLimit !== undefined && (!Number.isSafeInteger(cacheLimit) || cacheLimit < 1))
    throw Error("Лимит изображений должен быть положительным целым числом.");
  const ids = new Set(cacheImages);
  if (cacheOwned) for (const id of await ownedPrintingIds(data)) ids.add(id);
  const seen = new Set();
  let requests = [],
    missing = 0,
    cached = 0;
  async function flush() {
    const batch = await Promise.all(
      requests.map(([id, variant]) => catalog.image(id, variant, offline)),
    );
    cached += batch.filter(Boolean).length;
    requests = [];
  }
  async function queue(card) {
    if (!card?.image_id) {
      missing++;
      return;
    }
    const images = [[card.image_id, null], ...(card.variants || []).map((v) => [v.image_id, v.id])];
    for (const [key, variant] of images) {
      if (!key || seen.has(key) || seen.size >= (cacheLimit ?? Infinity)) continue;
      seen.add(key);
      requests.push([card.printing_id, variant]);
      if (requests.length === 5) await flush();
    }
  }
  try {
    for (const id of ids) await queue(catalog.get(id));
    // Iterate the catalog in small pages so downloading a language never retains its records.
    for (const language of cacheLanguages) {
      let after = "";
      const stmt = catalog.db.prepare(
        "SELECT printing_id,record FROM cards WHERE language=? AND printing_id>? ORDER BY printing_id LIMIT 100",
      );
      while (seen.size < (cacheLimit ?? Infinity)) {
        const batch = stmt.all(language, after);
        if (!batch.length) break;
        for (const row of batch) {
          await queue(JSON.parse(row.record));
          if (seen.size >= (cacheLimit ?? Infinity)) break;
        }
        after = batch.at(-1).printing_id;
      }
    }
    await flush();
  } finally {
    catalog.connection?.close();
  }
  return { cached, total: seen.size + missing };
}

const spriteSheet = {
  bytes: 392512,
  sha256: "81c713b8f4d94f7f577c546974e3d562d90b38c98b38b1b63b2a953b9acfca2a",
};
async function installSprites(data, offline) {
  const name = "pokemonicons-81c713b8.png";
  const target = join(data, name);
  if (await verified(target, spriteSheet)) return;
  if (offline)
    throw new Error("Для офлайн-установки скопируй " + name + " из подготовленной папки данных.");
  const temp = await mkdtemp(join(data, ".setup-sprites-"));
  try {
    const file = join(temp, name);
    await download(
      "https://play.pokemonshowdown.com/sprites/pokemonicons-sheet.png",
      file,
      spriteSheet,
    );
    await rename(file, target);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
export async function setup(options, log = console.log) {
  const data = resolveDataDirectory(options.dataDir);
  await mkdir(data, { recursive: true });
  if (!options.imagesOnly) {
    await installSprites(data, options.offline);
    await installMetadata(data, options);
    log("Каталог карт, Pokédex и индекс печатного текста готовы.");
    await installRuntime(data, options);
    log("Модели распознавания и OCR готовы.");
    await installIndex(data, options);
    log("Визуальный индекс готов.");
  }
  if (options.cacheOwned || options.cacheImages?.length || options.cacheLanguages?.length) {
    const images = await cacheReferences(data, options);
    log(`В локальном кэше ${images.cached} из ${images.total} изображений коллекции.`);
    if (images.cached < images.total) {
      throw new Error(`Изображения для ${images.total - images.cached} позиций недоступны`);
    }
  }
  if (
    options.imagesOnly &&
    !options.cacheOwned &&
    !options.cacheImages?.length &&
    !options.cacheLanguages?.length
  )
    throw Error("Выбери --cache-owned, --cache-image или --cache-language.");
  return data;
}
