import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { PREVIEW_ASSETS } from "../preview-detector.mjs";

const runtimeFiles = new Map([
  ["ort.wasm.min.mjs", "text/javascript"],
  ["ort-wasm-simd-threaded.mjs", "text/javascript"],
  ["ort-wasm-simd-threaded.wasm", "application/wasm"],
]);
const modelName = "detector-a6d67bdfd6ce774f-v1.onnx";

export async function previewAsset(pathname, dataDir) {
  const name = pathname.slice(PREVIEW_ASSETS.length);
  const model = name === "detector.onnx";
  const type = model ? "application/octet-stream" : runtimeFiles.get(name);
  if (!type) return new Response(null, { status: 404 });
  let file;
  if (model) file = path.join(dataDir, "onnx", modelName);
  else {
    const require = createRequire(path.join(process.cwd(), "package.json"));
    file = path.join(path.dirname(require.resolve("onnxruntime-web/wasm")), name);
  }
  try {
    return new Response(await readFile(file), {
      headers: { "Content-Type": type, "Cache-Control": "private, max-age=31536000, immutable" },
    });
  } catch (error) {
    if (error.code === "ENOENT") return new Response(null, { status: 404 });
    throw error;
  }
}
