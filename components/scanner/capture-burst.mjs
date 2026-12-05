import { frameQuality } from "./camera-frame.mjs";

const PROBE_WIDTH = 72;
const PROBE_HEIGHT = 96;
const CARD_WIDTH = 48;
const CARD_HEIGHT = 64;
const TILE = 4;
const REGIONS_WEIGHT = (CARD_HEIGHT + 24 * 0.4) * CARD_WIDTH;
const MAX_SAMPLES = 5;
const MOTION_SAMPLE_LIMIT = 3;
const INTERVAL_MS = 65;
const MAX_AGE_MS = 350;
const CENTER = [
  [0.18, 0.12],
  [0.82, 0.12],
  [0.82, 0.88],
  [0.18, 0.88],
];

function validQuad(quad) {
  return (
    Array.isArray(quad) &&
    quad.length === 4 &&
    quad.every((point) => point?.length === 2 && point.every((x) => x >= 0 && x <= 1))
  );
}

// A projection is only used to read the tiny quality probe. The JPEG sent to
// the existing detector is still the untouched frame at its normal crop.
export function inspectCapture(rgba, width, height, quad, previous) {
  const [a, b, c, d] = validQuad(quad) ? quad : CENTER;
  const luma = new Uint8Array(CARD_WIDTH * CARD_HEIGHT);
  const white = new Uint8Array(luma.length);
  const colored = new Uint8Array(luma.length);
  const pixels = new Uint8Array(width * height);
  for (let p = 0; p < pixels.length; p++) {
    const i = p * 4;
    pixels[p] = (54 * rgba[i] + 183 * rgba[i + 1] + 19 * rgba[i + 2]) >> 8;
  }
  for (let y = 0; y < CARD_HEIGHT; y++) {
    const v = 0.04 + (0.92 * y) / (CARD_HEIGHT - 1);
    for (let x = 0; x < CARD_WIDTH; x++) {
      const u = 0.04 + (0.92 * x) / (CARD_WIDTH - 1);
      const px = Math.round(
        ((1 - v) * ((1 - u) * a[0] + u * b[0]) + v * ((1 - u) * d[0] + u * c[0])) * (width - 1),
      );
      const py = Math.round(
        ((1 - v) * ((1 - u) * a[1] + u * b[1]) + v * ((1 - u) * d[1] + u * c[1])) * (height - 1),
      );
      const original = py * width + px;
      const p = y * CARD_WIDTH + x;
      luma[p] = pixels[original];
      const i = original * 4;
      const min = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
      const max = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]);
      white[p] = luma[p] >= 238 && min >= 224 && max - min <= 26;
      colored[p] = !white[p] && max >= 230 && min >= 75 && luma[p] >= 165;
    }
  }

  let glare = 0,
    sharpness = 0,
    motion = 0;
  for (let y = 0; y < CARD_HEIGHT; y += TILE) {
    for (let x = 0; x < CARD_WIDTH; x += TILE) {
      let clipped = 0,
        edges = 0,
        warm = 0;
      const weight = y < 12 || y >= 52 ? 1.4 : 1;
      for (let dy = 0; dy < TILE; dy++) {
        for (let dx = 0; dx < TILE; dx++) {
          const i = (y + dy) * CARD_WIDTH + x + dx;
          clipped += white[i];
          warm += colored[i];
          if (previous) motion += Math.abs(luma[i] - previous[i]);
          if (x + dx < CARD_WIDTH - 1 && y + dy < CARD_HEIGHT - 1) {
            edges += Math.min(42, Math.abs(luma[i] - luma[i + 1]));
            edges += Math.min(42, Math.abs(luma[i] - luma[i + CARD_WIDTH]));
          }
        }
      }
      // A sharp reflection boundary and isolated white pixels should not
      // look like recoverable printing detail. Use bright, mostly flat tiles.
      if (clipped >= 11 && edges < 16 * 12) glare += weight * clipped;
      else {
        sharpness += edges;
        // Colored foil can clip only one channel. Penalize contiguous bright
        // patches gently, since bright printed ink can have the same colors.
        if (warm >= 10) glare += 0.55 * weight * warm;
      }
    }
  }
  const quality = {
    glare: glare / REGIONS_WEIGHT,
    sharpness: sharpness / luma.length,
    motion: previous ? motion / luma.length : null,
  };
  return { quality, pixels, luma };
}

function score({ sharpness, glare, motion }) {
  return sharpness - 0.55 * Math.min(motion ?? 0, 16) - 185 * glare;
}

function frameNumber(video) {
  return (
    video.getVideoPlaybackQuality?.().totalVideoFrames ||
    video.webkitDecodedFrameCount ||
    video.currentTime
  );
}

export function createCaptureBurst({
  createCanvas = () => document.createElement("canvas"),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = () => performance.now(),
} = {}) {
  const probe = createCanvas();
  probe.width = PROBE_WIDTH;
  probe.height = PROBE_HEIGHT;
  const probeContext = probe.getContext("2d", { willReadFrequently: true });
  const capture = createCanvas();
  const captureContext = capture.getContext("2d");
  const motionCapture = createCanvas();
  const motionContext = motionCapture.getContext("2d");
  let busy = false;
  let lastFrame;

  return async function read(video, source, current, { aim, observe, flipX = false } = {}) {
    if (busy || !current() || !video.videoWidth || !video.videoHeight || video.readyState < 2)
      return null;
    const nativeWidth = video.videoWidth;
    const nativeHeight = video.videoHeight;
    const rect = source();
    const [, , width, height] = rect;
    const scale = Math.min(1, 1920 / Math.max(width, height));
    const size = [Math.round(width * scale), Math.round(height * scale)];
    if (!size[0] || !size[1]) return null;
    const epoch = observe?.()?.epoch;
    const aligned = () =>
      current() &&
      video.readyState >= 2 &&
      video.videoWidth === nativeWidth &&
      video.videoHeight === nativeHeight &&
      source().every((value, i) => value === rect[i]);
    const freshObservation = () => {
      const observation = observe?.();
      return {
        changed: epoch != null && (observation?.epoch !== epoch || observation.state === "empty"),
        card: observation?.card,
      };
    };

    busy = true;
    try {
      if (capture.width !== size[0] || capture.height !== size[1]) {
        capture.width = size[0];
        capture.height = size[1];
        motionCapture.width = size[0];
        motionCapture.height = size[1];
      }
      function retain(context) {
        if (flipX) {
          context.save();
          context.translate(size[0], 0);
          context.scale(-1, 1);
        }
        context.drawImage(video, ...rect, 0, 0, ...size);
        if (flipX) context.restore();
      }
      const started = clock();
      let samples = 0,
        peakGlare = 0;
      let previous,
        previousPixels,
        previousFrame,
        best,
        bestScore = -Infinity,
        leastMotion,
        motionScore = -Infinity,
        motionSettled = false,
        glareSettled = false;
      for (let i = 0; i < MAX_SAMPLES; i++) {
        if (i) await wait(INTERVAL_MS);
        if (!aligned()) return null;
        if (clock() - started > MAX_AGE_MS) break;
        const frame = frameNumber(video);
        if (frame === previousFrame) continue;
        previousFrame = frame;
        const observation = freshObservation();
        if (observation.changed) return null;
        if (observe && !observation.card && !validQuad(aim)) continue;
        probeContext.drawImage(video, ...rect, 0, 0, PROBE_WIDTH, PROBE_HEIGHT);
        const rgba = probeContext.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT).data;
        const read = inspectCapture(
          rgba,
          PROBE_WIDTH,
          PROBE_HEIGHT,
          observation.card?.quad ?? aim,
          previous,
        );
        previous = read.luma;
        const motionSample =
          !motionSettled && i <= MOTION_SAMPLE_LIMIT && previousPixels
            ? frameQuality(read.pixels, previousPixels)
            : null;
        previousPixels = read.pixels;
        if (frame === lastFrame) continue;
        samples++;
        peakGlare = Math.max(peakGlare, read.quality.glare);
        const candidate = { frame, pixels: read.pixels, quality: read.quality };
        // Keep the original ranking as an alternative. The first frame supplies
        // its motion baseline, and does not get a zero-motion bonus.
        if (motionSample) {
          const merit = motionSample.sharpness - 1.5 * motionSample.motion;
          if (merit >= motionScore) {
            retain(motionContext);
            leastMotion = candidate;
            motionScore = merit;
          }
          motionSettled = motionSample.motion < 5;
        }
        const merit = score(read.quality);
        if (!glareSettled && merit >= bestScore) {
          retain(captureContext);
          best = candidate;
          bestScore = merit;
        }
        if (
          read.quality.glare <= 0.015 &&
          read.quality.motion != null &&
          read.quality.motion < 6 &&
          read.quality.sharpness >= 9
        )
          glareSettled = true;
        if (glareSettled && (motionSettled || i >= MOTION_SAMPLE_LIMIT)) break;
      }
      if (!best || !aligned() || freshObservation().changed || clock() - started > MAX_AGE_MS)
        return null;
      // Only trade the motion-ranked image for a strictly lower measured glare.
      const useMotion = leastMotion && leastMotion.quality.glare <= best.quality.glare;
      if (useMotion) best = leastMotion;
      const chosen = useMotion ? motionCapture : capture;
      const blob = await new Promise((resolve) => chosen.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) throw new Error("Камера не передала кадр.");
      if (!aligned() || freshObservation().changed) return null;
      lastFrame = best.frame;
      return { blob, pixels: best.pixels, quality: { ...best.quality, samples, peakGlare } };
    } finally {
      captureContext.clearRect(0, 0, ...size);
      motionContext.clearRect(0, 0, ...size);
      probeContext.clearRect(0, 0, PROBE_WIDTH, PROBE_HEIGHT);
      busy = false;
    }
  };
}
