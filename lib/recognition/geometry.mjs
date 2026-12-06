import { resize } from "./pixels.mjs";

const SIDE = 1280;
const CANVASES = [
  [960, 1280],
  [1280, 960],
  [1280, 1280],
];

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

export { area, coverage, cutOff, decodeBoxes, edgeLength, orderQuad } from "./quadrilaterals.mjs";
