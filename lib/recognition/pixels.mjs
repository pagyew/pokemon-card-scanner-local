import sharp from "sharp";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PIXELS = 32_000_000;

export class InvalidFrame extends Error {}

export async function decodeImage(input) {
  if (!ArrayBuffer.isView(input) || !input.byteLength || input.byteLength > MAX_BYTES) {
    throw new InvalidFrame("An image up to 16 MiB is required");
  }
  try {
    const image = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" });
    const metadata = await image.metadata();
    if (
      !["jpeg", "png", "webp", "heif", "avif"].includes(metadata.format) ||
      (metadata.format === "heif" && metadata.compression !== "av1")
    ) {
      throw new InvalidFrame("Use a JPEG, PNG, WebP or AVIF image");
    }
    const { data, info } = await image
      .autoOrient()
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new InvalidFrame("The image could not be decoded");
    return { data, width: info.width, height: info.height, channels: 3 };
  } catch (error) {
    if (error instanceof InvalidFrame) throw error;
    throw new InvalidFrame("The image could not be decoded or exceeds 32 megapixels");
  }
}

// Bilinear pixel-centre sampling mirrors QuadDet's input resize. Out-of-image
// pixels in a perspective transform or an OCR strip are black as in PIL.
function sample(source, x, y, destination, offset, edge) {
  const { data, width, height, channels } = source;
  if (!edge && (x < -0.5 || y < -0.5 || x >= width - 0.5 || y >= height - 0.5)) return;
  x = Math.max(0, Math.min(width - 1, x));
  y = Math.max(0, Math.min(height - 1, y));
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const right = Math.min(ix + 1, width - 1),
    bottom = Math.min(iy + 1, height - 1);
  const u = x - ix,
    v = y - iy;
  for (let c = 0; c < channels; c++) {
    const a = data[(iy * width + ix) * channels + c];
    const b = data[(iy * width + right) * channels + c];
    const d = data[(bottom * width + ix) * channels + c];
    const e = data[(bottom * width + right) * channels + c];
    const upper = a + (b - a) * u;
    destination[offset + c] = Math.round(upper + (d + (e - d) * u - upper) * v);
  }
}

export function resize(
  source,
  width,
  height,
  box = [0, 0, source.width, source.height],
  fillEdge = false,
) {
  const [left, top, right, bottom] = box;
  const channels = source.channels;
  const data = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const sy = top + ((y + 0.5) * (bottom - top)) / height - 0.5;
    for (let x = 0; x < width; x++) {
      const sx = left + ((x + 0.5) * (right - left)) / width - 0.5;
      sample(source, sx, sy, data, (y * width + x) * channels, fillEdge);
    }
  }
  return { data, width, height, channels };
}

const grayscaleLevels = Float32Array.from({ length: 256 }, (_, value) => value / 255);

// Keep the integer bilinear resample used for OCR, but write its normalized
// values directly into the model tensor. Positions on an axis repeat for
// every row or column; black outside the card is distinct from strip padding.
export function resizeGrayInto(source, width, height, box, output, offset, stride) {
  const { data, width: sourceWidth, height: sourceHeight } = source;
  const [left, top, right, bottom] = box;
  const x0 = new Int32Array(width);
  const x1 = new Int32Array(width);
  const fraction = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    const sx = left + ((x + 0.5) * (right - left)) / width - 0.5;
    if (sx < -0.5 || sx >= sourceWidth - 0.5) {
      x0[x] = -1;
      continue;
    }
    const bounded = Math.max(0, Math.min(sourceWidth - 1, sx));
    const ix = Math.floor(bounded);
    x0[x] = ix;
    x1[x] = Math.min(ix + 1, sourceWidth - 1);
    fraction[x] = bounded - ix;
  }
  for (let y = 0; y < height; y++) {
    const sy = top + ((y + 0.5) * (bottom - top)) / height - 0.5;
    const start = offset + y * stride;
    if (sy < -0.5 || sy >= sourceHeight - 0.5) {
      output.fill(0, start, start + width);
      continue;
    }
    const bounded = Math.max(0, Math.min(sourceHeight - 1, sy));
    const iy = Math.floor(bounded);
    const v = bounded - iy;
    const upperRow = iy * sourceWidth;
    const lowerRow = Math.min(iy + 1, sourceHeight - 1) * sourceWidth;
    for (let x = 0; x < width; x++) {
      const ix = x0[x];
      if (ix === -1) {
        output[start + x] = 0;
        continue;
      }
      const rx = x1[x];
      const u = fraction[x];
      const a = data[upperRow + ix];
      const b = data[upperRow + rx];
      const d = data[lowerRow + ix];
      const e = data[lowerRow + rx];
      const upper = a + (b - a) * u;
      output[start + x] = grayscaleLevels[Math.round(upper + (d + (e - d) * u - upper) * v)];
    }
  }
}

export function gray(source) {
  const { data, width, height } = source;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const offset = i * 3;
    out[i] = Math.round(0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2]);
  }
  return { data: out, width, height, channels: 1 };
}

export function planar(source, mean = [0, 0, 0], std = [1, 1, 1], bgr = false) {
  const size = source.width * source.height;
  const channels = source.channels;
  const tensor = new Float32Array(size * channels);
  for (let c = 0; c < channels; c++) {
    const channel = bgr ? channels - 1 - c : c;
    const factor = 1 / (255 * std[c]);
    const bias = mean[c] / std[c];
    for (let i = 0; i < size; i++)
      tensor[c * size + i] = source.data[i * channels + channel] * factor - bias;
  }
  return tensor;
}

function perspectiveCoefficients(quad, width, height) {
  const corners = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];
  const equations = corners.flatMap(([x, y], i) => {
    const [u, v] = quad[i];
    return [
      [x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v],
    ];
  });
  for (let i = 0; i < 8; i++) {
    let pivot = i;
    for (let j = i + 1; j < 8; j++)
      if (Math.abs(equations[j][i]) > Math.abs(equations[pivot][i])) pivot = j;
    [equations[i], equations[pivot]] = [equations[pivot], equations[i]];
    const divisor = equations[i][i];
    if (Math.abs(divisor) < 1e-10) return null;
    for (let j = i; j < 9; j++) equations[i][j] /= divisor;
    for (let row = 0; row < 8; row++) {
      if (row === i) continue;
      const coefficient = equations[row][i];
      for (let col = i; col < 9; col++) equations[row][col] -= coefficient * equations[i][col];
    }
  }
  return equations.map((row) => row[8]);
}

export function warp(source, quad, width, height) {
  const p = perspectiveCoefficients(quad, width, height);
  if (!p) return null;
  const [a, b, c, d, e, f, g, h] = p;
  const data = new Uint8Array(width * height * source.channels);
  for (let y = 0; y < height; y++) {
    const cy = y + 0.5;
    const x0 = b * cy + c,
      y0 = e * cy + f,
      z0 = h * cy + 1;
    for (let x = 0; x < width; x++) {
      const cx = x + 0.5;
      const z = g * cx + z0;
      sample(
        source,
        (a * cx + x0) / z - 0.5,
        (d * cx + y0) / z - 0.5,
        data,
        (y * width + x) * source.channels,
        false,
      );
    }
  }
  return { data, width, height, channels: source.channels };
}

export async function matcherPixels(source, size) {
  const { data, info } = await sharp(source.data, { raw: source })
    .resize(size, size, { fit: "cover", position: "centre", kernel: "linear" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: 3 };
}

export function contrast(source) {
  const histogram = new Uint32Array(256);
  for (const value of source.data) histogram[value]++;
  const cutoff = Math.floor(source.data.length * 0.01);
  let low = 0,
    high = 255,
    count = 0;
  while (low < high && count + histogram[low] <= cutoff) count += histogram[low++];
  count = 0;
  while (high > low && count + histogram[high] <= cutoff) count += histogram[high--];
  if (low === high) return source;
  return {
    ...source,
    data: source.data.map((value) =>
      Math.max(0, Math.min(255, Math.round(((value - low) * 255) / (high - low)))),
    ),
  };
}
