import { resize } from "./pixels.mjs";

const SIDE = 1280;
const STRIDE = 4;
const CANVASES = [
  [960, 1280],
  [1280, 960],
  [1280, 1280],
];

function signedArea(quad) {
  let area = 0;
  for (let i = 0; i < quad.length; i++) {
    const [x, y] = quad[i];
    const [u, v] = quad[(i + 1) % quad.length];
    area += x * v - y * u;
  }
  return area / 2;
}

export const area = (quad) => Math.abs(signedArea(quad));

export function orderQuad(quad) {
  const cx = quad.reduce((acc, point) => acc + point[0], 0) / 4;
  const cy = quad.reduce((acc, point) => acc + point[1], 0) / 4;
  return [...quad].sort(
    (a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx),
  );
}

export const edgeLength = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function coverage(candidate, existing) {
  const total = area(candidate);
  if (!total) return 0;
  let polygon = candidate;
  const winding = Math.sign(signedArea(existing));
  for (let i = 0; i < existing.length && polygon.length; i++) {
    const [x, y] = existing[i];
    const [u, v] = existing[(i + 1) % existing.length];
    const side = (point) => winding * ((u - x) * (point[1] - y) - (v - y) * (point[0] - x));
    const next = [];
    for (let j = 0; j < polygon.length; j++) {
      const a = polygon[j],
        b = polygon[(j + 1) % polygon.length];
      const sa = side(a),
        sb = side(b);
      if (sa >= 0) next.push(a);
      if (sa >= 0 !== sb >= 0) {
        const t = sa / (sa - sb);
        next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    polygon = next;
  }
  return area(polygon) / total;
}

function median(values) {
  const valuesSorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(valuesSorted.length / 2);
  return valuesSorted.length % 2
    ? valuesSorted[middle]
    : (valuesSorted[middle - 1] + valuesSorted[middle]) / 2;
}

export function cutOff(boxes, width, height, confidence) {
  const margin = 0.005 * Math.max(width, height);
  const reachesEdge = ({ quad }) =>
    quad.some(([x, y]) => x < margin || y < margin || x > width - margin || y > height - margin);
  const confident = boxes.filter((box) => box.confidence >= confidence);
  const sample = confident.length ? confident : boxes;
  const clear = sample.filter((box) => !reachesEdge(box));
  const typical = median((clear.length ? clear : sample).map((box) => area(box.quad)));
  for (const box of boxes) box.cutOff = reachesEdge(box) && area(box.quad) < 0.6 * typical;
  return boxes;
}

export function detectorInput(image) {
  const scale = SIDE / Math.max(image.width, image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const [canvasWidth, canvasHeight] = CANVASES.find(([w, h]) => w >= width && h >= height);
  const { data } = resize(image, width, height, undefined, true);
  const plane = canvasWidth * canvasHeight;
  const input = new Float32Array(3 * plane).fill(114 / 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const target = y * canvasWidth + x,
        source = (y * width + x) * 3;
      input[target] = data[source] / 255;
      input[plane + target] = data[source + 1] / 255;
      input[2 * plane + target] = data[source + 2] / 255;
    }
  }
  return {
    input,
    dims: [1, 3, canvasHeight, canvasWidth],
    gainX: width / image.width,
    gainY: height / image.height,
  };
}

function peaks(tensor, minimum) {
  const [, , height, width] = tensor.dims;
  const { data } = tensor;
  const accepted = [];
  const logitMinimum = Math.log(minimum / (1 - minimum));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * width + x,
        value = data[offset];
      if (value <= logitMinimum) continue;
      let isPeak = true;
      for (let i = Math.max(0, y - 1); i <= Math.min(height - 1, y + 1) && isPeak; i++) {
        for (let j = Math.max(0, x - 1); j <= Math.min(width - 1, x + 1); j++) {
          if (data[i * width + j] > value) {
            isPeak = false;
            break;
          }
        }
      }
      if (isPeak) accepted.push({ offset, x, y, score: 1 / (1 + Math.exp(-value)) });
    }
  }
  return accepted.sort((a, b) => b.score - a.score || a.offset - b.offset);
}

export function decodeBoxes(outputs, gainX, gainY, config) {
  const [heat, regression, corner] = outputs;
  const [, , height, width] = heat.dims;
  const plane = width * height;
  const corners =
    corner &&
    peaks(corner, 0.1).map((peak) => [
      (peak.x + 0.5 + corner.data[plane + peak.offset]) * STRIDE,
      (peak.y + 0.5 + corner.data[2 * plane + peak.offset]) * STRIDE,
    ]);
  const found = [];
  for (const peak of peaks(heat, config.rules.rescue_conf ?? config.detector.conf).slice(0, 300)) {
    const reg = (index) => regression.data[index * plane + peak.offset];
    const cx = (peak.x + 0.5 + reg(0)) * STRIDE;
    const cy = (peak.y + 0.5 + reg(1)) * STRIDE;
    const size = Math.exp(Math.max(-4, Math.min(8, reg(2)))) * STRIDE;
    const quad = orderQuad(
      Array.from({ length: 4 }, (_, i) => {
        const x = cx + reg(3 + 2 * i) * size,
          y = cy + reg(4 + 2 * i) * size;
        const snap = corners?.find(([u, v]) => Math.hypot(u - x, v - y) <= 0.08 * size);
        return snap ? [snap[0] / gainX, snap[1] / gainY] : [x / gainX, y / gainY];
      }),
    );
    if (area(quad) < 64 || found.some((box) => coverage(quad, box.quad) >= config.detector.contain))
      continue;
    found.push({ quad, confidence: peak.score });
  }
  return found;
}
