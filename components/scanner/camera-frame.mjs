// Look for a steady, detailed camera frame during a short burst. The preview
// can move while the previous request is in flight, especially on a phone.
const PROBE_WIDTH = 72;
const PROBE_HEIGHT = 96;
const SAMPLE_INTERVAL_MS = 70;
const CANDIDATE_WINDOW_MS = 180;
const MAX_FRAME_AGE_MS = 380;

function sample(video, source, context) {
  context.drawImage(video, ...source, 0, 0, PROBE_WIDTH, PROBE_HEIGHT);
  const rgba = context.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT).data;
  const luma = new Uint8Array(PROBE_WIDTH * PROBE_HEIGHT);
  for (let p = 0; p < luma.length; p++) {
    const i = p * 4;
    luma[p] = (rgba[i] * 54 + rgba[i + 1] * 183 + rgba[i + 2] * 19) >> 8;
  }
  return luma;
}

export function frameQuality(now, previous) {
  let motion = 0,
    detail = 0;
  let count = 0;
  // Measure the card in the middle rather than hands and furniture at the edges.
  for (let y = 12; y < PROBE_HEIGHT - 12; y++) {
    for (let x = 10; x < PROBE_WIDTH - 10; x++) {
      const i = y * PROBE_WIDTH + x;
      motion += Math.abs(now[i] - previous[i]);
      detail += Math.abs(
        4 * now[i] -
          now[i + 1] -
          now[i - 1] -
          now[i + PROBE_WIDTH] -
          now[i - PROBE_WIDTH],
      );
      count++;
    }
  }
  return { motion: motion / count, sharpness: detail / count };
}

// A short pause after a confirmed print frees the recognizer when the next
// card enters. Check every patch so a changed number or language can wake it.
function sameView(now, previous) {
  let total = 0;
  for (let y = 0; y < PROBE_HEIGHT; y += 8) {
    for (let x = 0; x < PROBE_WIDTH; x += 8) {
      let patch = 0;
      for (let row = y; row < y + 8; row++) {
        const pos = row * PROBE_WIDTH + x;
        for (let col = 0; col < 8; col++)
          patch += Math.abs(now[pos + col] - previous[pos + col]);
      }
      if (patch > 64 * 8) return false;
      total += patch;
    }
  }
  return total <= now.length * 2;
}

export function frameNumber(video) {
  return (
    video.getVideoPlaybackQuality?.().totalVideoFrames ||
    video.webkitDecodedFrameCount ||
    video.currentTime
  );
}

export function createFrameSampler() {
  const probe = document.createElement("canvas");
  probe.width = PROBE_WIDTH;
  probe.height = PROBE_HEIGHT;
  const context = probe.getContext("2d", { willReadFrequently: true });
  const canvas = document.createElement("canvas");
  const capture = canvas.getContext("2d");
  let lastCaptured = null;

  function sizeCapture(rect) {
    const [, , width, height] = rect;
    const scale = Math.min(1, 1920 / Math.max(width, height));
    const w = Math.round(width * scale),
      h = Math.round(height * scale);
    if (!w || !h) return null;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return [w, h];
  }

  async function encode(frame, pixels, confirmed) {
    if (frame === lastCaptured) return null;
    lastCaptured = frame;
    if (
      confirmed &&
      performance.now() < confirmed.until &&
      sameView(pixels, confirmed.pixels)
    )
      return null;
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.92),
    );
    if (!blob) throw new Error("Камера не передала кадр.");
    return { blob, pixels };
  }

  async function readFrame(video, source, current, confirmed) {
    if (!current() || !video.videoWidth || !video.videoHeight) return null;
    const nativeWidth = video.videoWidth,
      nativeHeight = video.videoHeight;
    const rect = source();
    const size = sizeCapture(rect);
    if (!size) return null;
    let previous = sample(video, rect, context);
    let frame = frameNumber(video);
    let best = null,
      bestPixels,
      bestScore = -Infinity;
    for (let n = 0; n < 3; n++) {
      await new Promise((resolve) => setTimeout(resolve, SAMPLE_INTERVAL_MS));
      if (
        !current() ||
        video.readyState < 2 ||
        video.videoWidth !== nativeWidth ||
        video.videoHeight !== nativeHeight
      )
        return null;
      const nextFrame = frameNumber(video);
      if (nextFrame === frame) continue;
      frame = nextFrame;
      const next = sample(video, rect, context);
      const { motion, sharpness } = frameQuality(next, previous);
      previous = next;
      // A stalled video may return the same camera frame on two reads. It
      // cannot corroborate printed text from an earlier request.
      if (frame === lastCaptured) continue;
      const score = sharpness - 1.5 * motion;
      if (best === null || score >= bestScore) {
        capture.drawImage(video, ...rect, 0, 0, ...size);
        best = frame;
        bestPixels = next;
        bestScore = score;
      }
      if (motion < 5) break;
    }
    if (!current()) return null;
    if (best === null) {
      // Slow cameras may deliver one fresh frame during the gap between reads.
      if (frame === lastCaptured) return null;
      capture.drawImage(video, ...rect, 0, 0, ...size);
      best = frame;
      bestPixels = previous;
    }
    return encode(best, bestPixels, confirmed);
  }

  readFrame.prefetch = (video, source, current) => {
    const rect = source();
    const nativeWidth = video.videoWidth,
      nativeHeight = video.videoHeight;
    let active = true;
    let frame = frameNumber(video);
    let previous = sample(video, rect, context);
    let candidate = null;
    const aligned = () =>
      video.readyState >= 2 &&
      video.videoWidth === nativeWidth &&
      video.videoHeight === nativeHeight &&
      source().every((value, index) => value === rect[index]);
    const stop = () => {
      active = false;
      clearInterval(timer);
      candidate = null;
    };
    const timer = setInterval(() => {
      if (!current() || !aligned()) {
        stop();
        return;
      }
      const next = frameNumber(video);
      if (next === frame) return;
      frame = next;
      const pixels = sample(video, rect, context);
      const { motion, sharpness } = frameQuality(pixels, previous);
      previous = pixels;
      if (frame === lastCaptured) return;
      const now = performance.now();
      const score = sharpness - 1.5 * motion;
      if (
        candidate &&
        now - candidate.at < CANDIDATE_WINDOW_MS &&
        score <= candidate.score
      )
        return;
      const size = sizeCapture(rect);
      if (!size) return;
      capture.drawImage(video, ...rect, 0, 0, ...size);
      candidate = { frame, pixels, score, at: now };
    }, SAMPLE_INTERVAL_MS);
    return {
      stop,
      finish() {
        const selected = candidate;
        const fresh = (shot) =>
          current() &&
          aligned() &&
          performance.now() - shot.at <= MAX_FRAME_AGE_MS;
        const usable = active && selected && fresh(selected);
        stop();
        // Encode only the selected frame. No frame or JPEG queue is kept during inference.
        if (!usable) return null;
        return async (confirmed) => {
          if (!fresh(selected)) return null;
          const shot = await encode(selected.frame, selected.pixels, confirmed);
          return fresh(selected) ? shot : null;
        };
      },
    };
  };
  return readFrame;
}
