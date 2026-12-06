// The probe recognizes geometry, not a Pokémon card or a printing. It never
// encodes a camera frame, and the caller owns the preview's sampling cadence.
const PROBE_EDGE = 144;
const SLOPES = [-0.45, -0.36, -0.27, -0.18, -0.09, 0, 0.09, 0.18, 0.27, 0.36, 0.45];
const EDGE = 64;
const STABLE_FRAMES = 2;
const EMPTY_FRAMES = 2;

function normals({ luma, width, height }) {
  const horizontal = new Int16Array(luma.length);
  const vertical = new Int16Array(luma.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      horizontal[i] =
        luma[i + 1 - width] +
        2 * luma[i + 1] +
        luma[i + 1 + width] -
        luma[i - 1 - width] -
        2 * luma[i - 1] -
        luma[i - 1 + width];
      vertical[i] =
        luma[i + width - 1] +
        2 * luma[i + width] +
        luma[i + width + 1] -
        luma[i - width - 1] -
        2 * luma[i - width] -
        luma[i - width + 1];
    }
  }
  return { horizontal, vertical };
}

// Line intercept is expressed at the centre of the other axis. Looking for
// each boundary separately also covers a modest perspective tilt.
function lines(major, minor, width, height, portrait) {
  const lineWidth = portrait ? width : height;
  const lineHeight = portrait ? height : width;
  const stride = lineWidth + lineHeight;
  const accum = new Uint16Array(stride * SLOPES.length);
  const origin = lineHeight >> 1;
  for (let n = 0; n < SLOPES.length; n++) {
    const slope = SLOPES[n];
    const start = n * stride + origin;
    for (let across = 2; across < lineHeight - 2; across++) {
      const binOffset = start - Math.round(slope * (across - lineHeight / 2));
      for (let at = 2; at < lineWidth - 2; at++) {
        const i = portrait ? across * width + at : at * width + across;
        const strong = Math.abs(major[i]);
        if (strong < EDGE || Math.abs(minor[i] + slope * major[i]) > strong * 0.7) continue;
        accum[binOffset + at]++;
      }
    }
  }

  return [false, true].map((afterCentre) => {
    const possible = [];
    // The target area is centred on the camera reticle, with room for hands.
    const left = Math.max(2, Math.round(lineWidth * (afterCentre ? 0.56 : 0.02)));
    const right = Math.min(lineWidth - 3, Math.round(lineWidth * (afterCentre ? 0.98 : 0.44)));
    for (let n = 0; n < SLOPES.length; n++) {
      const start = n * stride + origin;
      for (let intercept = left; intercept <= right; intercept++) {
        const k = start + intercept;
        const hits = accum[k];
        if (hits < 8 || hits < accum[k - 1] || hits < accum[k + 1]) continue;
        possible.push({ intercept, slope: SLOPES[n], hits });
      }
    }
    const selected = [];
    for (const line of possible.sort((a, b) => b.hits - a.hits)) {
      if (
        selected.some(
          (other) =>
            Math.abs(line.intercept - other.intercept) < 3 &&
            Math.abs(line.slope - other.slope) < 0.14,
        )
      )
        continue;
      selected.push(line);
      if (selected.length === 5) break;
    }
    return selected;
  });
}

function crossing(v, h, width, height) {
  const x =
    (v.intercept + v.slope * (h.intercept - (h.slope * width) / 2 - height / 2)) /
    (1 - v.slope * h.slope);
  return [x, h.intercept + h.slope * (x - width / 2)];
}

function length(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function gradientAt(i, stride, major, minor) {
  let edge = 0;
  for (let delta = -2; delta <= 2; delta++) {
    const p = i + delta * stride;
    const gradient = Math.abs(major[p]);
    if (gradient >= EDGE && gradient >= 0.9 * Math.abs(minor[p]) && gradient > Math.abs(edge))
      edge = major[p];
  }
  return edge;
}

function edgeCoverage(a, b, major, minor, width, portrait) {
  const counts = [0, 0];
  const halves = [0, 0];
  const steps = 18;
  for (let n = 0; n < steps; n++) {
    const ratio = 0.1 + (0.8 * n) / (steps - 1);
    const x = Math.round(a[0] + (b[0] - a[0]) * ratio);
    const y = Math.round(a[1] + (b[1] - a[1]) * ratio);
    const i = width * y + x;
    const stride = portrait ? 1 : width;
    const edge = gradientAt(i, stride, major, minor);
    if (!edge) continue;
    const sign = Number(edge > 0);
    counts[sign]++;
    halves[sign] |= n < steps / 2 ? 1 : 2;
  }
  return Math.max(...counts.map((count, sign) => (halves[sign] === 3 ? count / steps : 0)));
}

// Lines of a textured table can form a rectangle. Their edges generally
// continue through the corners of that rectangle, unlike a physical outline.
function extended(a, b, major, minor, width, height, portrait) {
  let edges = 0;
  for (const ratio of [-0.18, -0.12, -0.07, 1.07, 1.12, 1.18]) {
    const x = Math.round(a[0] + (b[0] - a[0]) * ratio);
    const y = Math.round(a[1] + (b[1] - a[1]) * ratio);
    if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) continue;
    if (gradientAt(y * width + x, portrait ? 1 : width, major, minor)) edges++;
  }
  return edges >= 4;
}

function detailed(quad, horizontal, vertical, width) {
  let high = 0;
  for (let row = 1; row < 7; row++) {
    for (let col = 1; col < 6; col++) {
      const [a, b, c, d] = quad;
      const u = col / 6,
        v = row / 7;
      const x = Math.round((1 - v) * ((1 - u) * a[0] + u * b[0]) + v * ((1 - u) * d[0] + u * c[0]));
      const y = Math.round((1 - v) * ((1 - u) * a[1] + u * b[1]) + v * ((1 - u) * d[1] + u * c[1]));
      const i = width * y + x;
      let ink = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const p = i + dy * width + dx;
          if (Math.abs(horizontal[p]) + Math.abs(vertical[p]) > 120) ink++;
        }
      }
      if (ink >= 3 && ++high >= 4) return true;
    }
  }
  return false;
}

export function detectCardPresence(frame) {
  const { luma, width, height } = frame;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 32 ||
    height < 32 ||
    Math.max(width, height) > PROBE_EDGE ||
    !(luma instanceof Uint8Array) ||
    luma.length !== width * height
  )
    return null;
  const { horizontal, vertical } = normals(frame);
  const [left, right] = lines(horizontal, vertical, width, height, true);
  const [top, bottom] = lines(vertical, horizontal, width, height, false);
  let best = null;
  for (const l of left)
    for (const r of right)
      for (const t of top)
        for (const b of bottom) {
          const quad = [
            crossing(l, t, width, height),
            crossing(r, t, width, height),
            crossing(r, b, width, height),
            crossing(l, b, width, height),
          ];
          if (quad.some(([x, y]) => x < 2 || x > width - 3 || y < 2 || y > height - 3)) continue;
          const w1 = length(quad[0], quad[1]),
            w2 = length(quad[3], quad[2]);
          const h1 = length(quad[0], quad[3]),
            h2 = length(quad[1], quad[2]);
          const w = (w1 + w2) / 2,
            h = (h1 + h2) / 2;
          if (
            w / h < 0.52 ||
            w / h > 0.88 ||
            w * h < 0.07 * width * height ||
            h1 / h2 < 0.68 ||
            h1 / h2 > 1.48 ||
            w1 / w2 < 0.68 ||
            w1 / w2 > 1.48
          )
            continue;
          if (Math.abs(l.slope + t.slope) > 0.32 || Math.abs(r.slope + b.slope) > 0.32) continue;
          const segments = [
            [quad[0], quad[3], horizontal, vertical, true],
            [quad[1], quad[2], horizontal, vertical, true],
            [quad[0], quad[1], vertical, horizontal, false],
            [quad[3], quad[2], vertical, horizontal, false],
          ];
          let support = 0;
          for (const [a, b, major, minor, portrait] of segments) {
            const coverage = edgeCoverage(a, b, major, minor, width, portrait);
            if (coverage < 0.56) {
              support = 0;
              break;
            }
            support += coverage;
          }
          if (
            !support ||
            segments.filter(([a, b, major, minor, portrait]) =>
              extended(a, b, major, minor, width, height, portrait),
            ).length >= 3 ||
            !detailed(quad, horizontal, vertical, width)
          )
            continue;
          // Prefer a complete outline covering more of the view over a card panel.
          const score = support + (w * h) / (width * height);
          if (!best || score > best.score) best = { quad, score };
        }
  return (
    best && {
      quad: best.quad.map(([x, y]) => [x / width, y / height]),
      score: best.score,
    }
  );
}

function stable(a, b, limit = 0.065) {
  return a.quad.every(([x, y], i) => Math.hypot(x - b.quad[i][0], y - b.quad[i][1]) <= limit);
}

function samePosition(a, b) {
  function bounds({ quad }) {
    return [
      Math.min(...quad.map(([x]) => x)),
      Math.min(...quad.map(([, y]) => y)),
      Math.max(...quad.map(([x]) => x)),
      Math.max(...quad.map(([, y]) => y)),
    ];
  }
  const [ax, ay, ar, ab] = bounds(a),
    [bx, by, br, bb] = bounds(b);
  const overlap =
    Math.max(0, Math.min(ar, br) - Math.max(ax, bx)) *
    Math.max(0, Math.min(ab, bb) - Math.max(ay, by));
  const union = (ar - ax) * (ab - ay) + (br - bx) * (bb - by) - overlap;
  return overlap >= 0.62 * union;
}

// Describe the interior in card coordinates. Removing the local mean also
// removes exposure shifts and most broad shadows from the comparison.
const FINGERPRINT_COLUMNS = 8;
const FINGERPRINT_ROWS = 12;
function fingerprint({ luma, width, height }, { quad }) {
  const [a, b, c, d] = quad;
  const columns = FINGERPRINT_COLUMNS + 2,
    rows = FINGERPRINT_ROWS + 2;
  const samples = new Float32Array(columns * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      let sum = 0;
      for (const dy of [-0.25, 0, 0.25]) {
        const v = 0.1 + (0.8 * (y + 0.5 + dy)) / rows;
        for (const dx of [-0.25, 0, 0.25]) {
          const u = 0.13 + (0.74 * (x + 0.5 + dx)) / columns;
          const col = Math.round(
            width * ((1 - v) * ((1 - u) * a[0] + u * b[0]) + v * ((1 - u) * d[0] + u * c[0])),
          );
          const row = Math.round(
            height * ((1 - v) * ((1 - u) * a[1] + u * b[1]) + v * ((1 - u) * d[1] + u * c[1])),
          );
          sum += luma[row * width + col];
        }
      }
      samples[y * columns + x] = sum / 9;
    }
  }
  const edges = new Float32Array((columns - 2) * (rows - 2));
  let energy = 0;
  for (let y = 1, p = 0; y < rows - 1; y++) {
    for (let x = 1; x < columns - 1; x++, p++) {
      const i = y * columns + x;
      const value =
        samples[i] -
        (samples[i - 1] + samples[i + 1] + samples[i - columns] + samples[i + columns]) / 4;
      edges[p] = value;
      energy += value * value;
    }
  }
  if (energy < edges.length * 20) return null;
  const scale = 1 / Math.sqrt(energy);
  return edges.map((value) => value * scale);
}

function agreement(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function nearbyAgreement(a, b) {
  let best = -1;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      let sum = 0,
        aa = 0,
        bb = 0;
      for (let y = Math.max(0, -dy); y < FINGERPRINT_ROWS - Math.max(0, dy); y++) {
        for (let x = Math.max(0, -dx); x < FINGERPRINT_COLUMNS - Math.max(0, dx); x++) {
          const v = a[y * FINGERPRINT_COLUMNS + x];
          const w = b[(y + dy) * FINGERPRINT_COLUMNS + x + dx];
          sum += v * w;
          aa += v * v;
          bb += w * w;
        }
      }
      if (aa > 0 && bb > 0) best = Math.max(best, sum / Math.sqrt(aa * bb));
    }
  }
  return best;
}

function clearView({ luma, width, height }) {
  if (!(luma instanceof Uint8Array) || luma.length !== width * height || width < 32 || height < 32)
    return false;
  let low = 255,
    high = 0;
  for (let y = 2; y < height - 2; y += 3)
    for (let x = 2; x < width - 2; x += 3) {
      const tone = luma[y * width + x];
      low = Math.min(low, tone);
      high = Math.max(high, tone);
      if (high - low > 32) return false;
    }
  // A featureless, lit surface is a stronger signal than a missing outline.
  // Do not count black frames or a blown-out camera as a visible gap.
  return low >= 20 && high <= 235;
}

export function createCardPresenceGate() {
  let state, contour, seen, absent, lastFrame, previous;
  let epoch = 0;
  let appearance, appearanceContour, replacement;
  let clearFrames, clearFrame, clearSinceEntry, entry;
  function reset() {
    state = "empty";
    contour = null;
    seen = absent = 0;
    lastFrame = undefined;
    appearance = appearanceContour = replacement = null;
    clearFrames = 0;
    clearFrame = null;
    clearSinceEntry = false;
    entry = null;
    previous = { state, epoch, transition: null, card: null, clearFrame, entry };
  }
  reset();
  return {
    reset,
    sample(
      frame,
      frameId,
      {
        card = detectCardPresence(frame),
        clear = !card && clearView(frame),
        waiting,
        learned,
      } = {},
    ) {
      // The completed ML observation may replace a same-frame geometry miss.
      // Reusing a detected frame cannot stabilize a card or clear its epoch.
      if (frameId != null && frameId === lastFrame && !(learned && card && !previous.card))
        return previous.transition ? { ...previous, transition: null } : previous;
      if (waiting && !card && !clear) {
        clearFrames = 0;
        return previous.transition ? { ...previous, transition: null } : previous;
      }
      lastFrame = frameId;
      let transition = null;
      if (card) {
        absent = 0;
        clearFrames = 0;
        const content = fingerprint(frame, card);
        if (state !== "present") {
          seen = contour && stable(contour, card) ? seen + 1 : 1;
          state = seen >= STABLE_FRAMES ? "present" : "settling";
          if (state === "present") {
            entry = epoch > 0 && clearSinceEntry ? "visible_gap" : "contour";
            clearSinceEntry = false;
            epoch++;
            transition = "entered";
            appearance = content;
            appearanceContour = card;
          }
        } else if (
          content &&
          appearance &&
          appearanceContour &&
          samePosition(appearanceContour, card) &&
          contour &&
          stable(contour, card) &&
          nearbyAgreement(appearance, content) < 0.54
        ) {
          if (replacement && agreement(replacement, content) >= 0.86) {
            entry = "texture";
            epoch++;
            transition = "entered";
            appearance = content;
            appearanceContour = card;
            replacement = null;
          } else {
            replacement = content;
          }
        } else {
          replacement = null;
          if (!appearance && content) {
            appearance = content;
            appearanceContour = card;
          }
        }
        contour = card;
      } else {
        seen = 0;
        contour = null;
        replacement = null;
        absent++;
        clearFrames = clear ? clearFrames + 1 : 0;
        if (clearFrames === EMPTY_FRAMES) {
          clearFrame = frameId ?? null;
          clearSinceEntry = true;
        }
        if (state !== "present" || absent >= EMPTY_FRAMES) {
          if (state === "present") transition = "removed";
          state = "empty";
          appearance = appearanceContour = null;
        }
      }
      previous = { state, epoch, transition, card, clearFrame, entry };
      return previous;
    },
  };
}

// A still tabletop needs only a few model observations. A small block of
// changed pixels wakes the worker when the collector brings in another card.
function changedScene(before, after, width, height) {
  if (!before || before.length !== after.length) return true;
  let changed = 0;
  let compared = 0;
  for (let y = 2; y < height - 2; y += 4) {
    for (let x = 2; x < width - 2; x += 4) {
      const i = y * width + x;
      const delta =
        after[i] -
        before[i] +
        after[i + 1] -
        before[i + 1] +
        after[i + width] -
        before[i + width] +
        after[i + width + 1] -
        before[i + width + 1];
      if (Math.abs(delta) > 4 * 18) changed++;
      compared++;
    }
  }
  return changed > compared * 0.045;
}

export function createCardPresenceProbe() {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const gate = createCardPresenceGate();
  let revision = 0;
  let learnedTrack = false;
  let observedScene,
    observations = 0;
  let luma;
  let lastFrame, previous;
  function reset() {
    revision++;
    learnedTrack = false;
    observedScene = undefined;
    observations = 0;
    gate.reset();
    lastFrame = previous = undefined;
  }
  return {
    reset,
    sample(video, sourceRect, frameId, { waiting } = {}) {
      if (!ctx || video.readyState < 2) return null;
      const [, , w, h] = sourceRect;
      if (!(w > 0 && h > 0)) return null;
      const scale = PROBE_EDGE / Math.max(w, h);
      const width = Math.round(w * scale),
        height = Math.round(h * scale);
      if (width < 32 || height < 32) return null;
      if (width !== canvas.width || height !== canvas.height || !luma) {
        canvas.width = width;
        canvas.height = height;
        luma = new Uint8Array(width * height);
        reset();
      }
      if (frameId != null && frameId === lastFrame)
        return previous.transition ? { ...previous, transition: null } : previous;
      ctx.drawImage(video, ...sourceRect, 0, 0, width, height);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      for (let i = 0, p = 0; i < luma.length; i++, p += 4)
        luma[i] = (54 * pixels[p] + 183 * pixels[p + 1] + 19 * pixels[p + 2]) >> 8;
      const frame = { luma, width, height };
      const card = detectCardPresence(frame);
      const clear = !card && clearView(frame);
      if (card || clear) revision++;
      previous = {
        ...gate.sample(frame, frameId, { card, clear, waiting: waiting && learnedTrack }),
        geometry: !!card,
        clear,
      };
      if (clear && previous.state === "empty") {
        learnedTrack = false;
        observedScene = undefined;
        observations = 0;
      }
      lastFrame = frameId;
      return previous;
    },
    prepareLearned() {
      if (changedScene(observedScene, luma, canvas.width, canvas.height)) {
        observedScene = luma.slice();
        observations = 0;
      }
      if (observations >= 3) return null;
      const current = revision;
      const frameId = lastFrame;
      const frame = { luma: luma.slice(), width: canvas.width, height: canvas.height };
      return (card) => {
        if (current !== revision || changedScene(frame.luma, luma, canvas.width, canvas.height))
          return false;
        observations++;
        previous = {
          ...gate.sample(frame, frameId, { card, learned: true }),
          geometry: false,
          clear: false,
        };
        learnedTrack = previous.state !== "empty" && (learnedTrack || !!card);
        return true;
      };
    },
  };
}
