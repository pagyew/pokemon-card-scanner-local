import { PREVIEW_ASSETS } from "../../lib/preview-detector.mjs";
import { area, decodeBoxes, edgeLength } from "../../lib/recognition/quadrilaterals.mjs";

let ort, session;
const detector = { detector: { conf: 0.2, contain: 0.75 }, rules: {} };

async function initialize() {
  const base = new URL(PREVIEW_ASSETS, self.location.origin).href;
  ort = await import(/* webpackIgnore: true */ base + "ort.wasm.min.mjs");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = base;
  session = await ort.InferenceSession.create(base + "detector.onnx", {
    executionProviders: ["wasm"],
  });
}

// Work only with complete portraits in the visible viewfinder. Multiple
// plausible front cards stay unresolved until the person singles one out.
function contour(boxes, width, height) {
  const eligible = boxes.filter(({ quad, confidence }) => {
    if (
      confidence < detector.detector.conf ||
      quad.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < width * 0.02 ||
          y < height * 0.02 ||
          x > width * 0.98 ||
          y > height * 0.98,
      )
    )
      return false;
    const [a, b, c, d] = quad;
    const ratio = (edgeLength(a, b) + edgeLength(d, c)) / (edgeLength(a, d) + edgeLength(b, c));
    if (ratio < 0.5 || ratio > 0.93 || area(quad) < width * height * 0.04) return false;
    const cx = quad.reduce((sum, p) => sum + p[0], 0) / (4 * width);
    const cy = quad.reduce((sum, p) => sum + p[1], 0) / (4 * height);
    return cx > 0.16 && cx < 0.84 && cy > 0.12 && cy < 0.88;
  });
  if (eligible.length !== 1) return null;
  const { quad, confidence } = eligible[0];
  return { quad: quad.map(([x, y]) => [x / width, y / height]), score: confidence };
}

async function observe({ width, height, rgba }) {
  const w = Math.ceil(width / 32) * 32,
    h = Math.ceil(height / 32) * 32;
  const plane = w * h;
  const data = new Float32Array(3 * plane).fill(114 / 255);
  for (let y = 0, src = 0; y < height; y++) {
    for (let x = 0, dst = y * w; x < width; x++, src += 4, dst++) {
      data[dst] = rgba[src] / 255;
      data[dst + plane] = rgba[src + 1] / 255;
      data[dst + 2 * plane] = rgba[src + 2] / 255;
    }
  }
  const input = new ort.Tensor("float32", data, [1, 3, h, w]);
  let output;
  try {
    output = await session.run({ x: input });
    return contour(
      decodeBoxes([output.out0, output.out1, output.out2], 1, 1, detector),
      width,
      height,
    );
  } finally {
    input.dispose();
    if (output) for (const tensor of Object.values(output)) tensor.dispose();
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.init) {
      await initialize();
      self.postMessage({ ready: true });
    } else self.postMessage({ card: await observe(data) });
  } catch (error) {
    console.error("Preview detector", error.message);
    self.postMessage({ error: true });
  }
};
