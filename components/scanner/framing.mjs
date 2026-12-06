import { visibleFrame } from "./camera.mjs";

export const scannerViewport = "(max-width: 800px), (max-height: 560px) and (pointer: coarse)";
const key = "kartoteka.scanner.framing";
const choices = ["auto", "contain", "cover"];

export function getFraming() {
  try {
    const saved = globalThis.localStorage?.getItem(key);
    if (choices.includes(saved)) return saved;
  } catch {
    // A private browsing session can still use the in-memory setting.
  }
  return "auto";
}

export function saveFraming(value) {
  if (!choices.includes(value)) return false;
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Keeping the selection during this session is sufficient.
  }
  return true;
}

export function previewFit(video, handheld, preference) {
  if (preference === "contain" || preference === "cover") return preference;
  if (!handheld) return "contain";
  const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
  if (!videoWidth || !videoHeight || !clientWidth || !clientHeight) return "cover";
  const ratio = (videoWidth / videoHeight) * (clientHeight / clientWidth);
  // Filling a portrait screen from a landscape webcam can discard most of the card.
  return Math.min(ratio, 1 / ratio) < 0.5 ? "contain" : "cover";
}

export function captureWindow(video, handheld) {
  const fit = video.style?.objectFit || previewFit(video, handheld, "auto");
  return visibleFrame(video, fit === "cover");
}
