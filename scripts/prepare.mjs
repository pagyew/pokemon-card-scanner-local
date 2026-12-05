import { parseArgs } from "node:util";
import { setup } from "../lib/preparation/setup.mjs";

// Local models may be downloaded, so always verify the upstream HTTPS certificate.
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";

try {
  const { values } = parseArgs({
    options: {
      "data-dir": { type: "string" },
      "metadata-archive": { type: "string" },
      "runtime-archive": { type: "string" },
      "index-archive": { type: "string" },
      "images-only": { type: "boolean" },
      "cache-image": { type: "string", multiple: true },
      "cache-language": { type: "string", multiple: true },
      "cache-limit": { type: "string" },
      "cache-owned": { type: "boolean" },
      offline: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`npm run setup -- [options]
--data-dir DIR          Data folder (POKELOCAL_DATA or ~/.local/share/pokelocal)
--metadata-archive FILE Use a local metadata release archive
--runtime-archive FILE  Use a local ONNX release archive
--index-archive FILE    Use a local CardCorpus index ZIP
--cache-owned           Cache owned cards, favorite prints and their finishes
--images-only           Use the prepared catalog to warm images only
--cache-image ID        Include this printing (repeatable)
--cache-language LANG   Include all images for en, ja or zh-Hans (repeatable)
--cache-limit N         Stop after N distinct image references
--offline               Forbid downloads; reuse local archives and verified installed data`);
  } else {
    const data = await setup({
      dataDir: values["data-dir"],
      offline: values.offline,
      metadataArchive: values["metadata-archive"],
      runtimeArchive: values["runtime-archive"],
      indexArchive: values["index-archive"],
      imagesOnly: values["images-only"],
      cacheOwned: values["cache-owned"],
      cacheImages: values["cache-image"],
      cacheLanguages: values["cache-language"],
      cacheLimit: values["cache-limit"] === undefined ? undefined : Number(values["cache-limit"]),
    });
    console.log(`Данные готовы в ${data}`);
  }
} catch (error) {
  console.error(`Подготовка данных не завершена. ${error.message}`);
  process.exitCode = 1;
}
