import assert from "node:assert/strict";
import test from "node:test";
import { captureWindow, previewFit } from "../components/scanner/framing.mjs";

test("a landscape camera remains entirely visible and scannable in a tall viewport", () => {
  const video = { videoWidth: 1280, videoHeight: 720, clientWidth: 390, clientHeight: 844 };
  assert.equal(previewFit(video, true, "auto"), "contain");
  assert.deepEqual(captureWindow(video, true), [0, 0, 1280, 720]);
  // The actual painted fit also governs manual shutter capture.
  video.style = { objectFit: previewFit(video, true, "cover") };
  const [left, , width] = captureWindow(video, true);
  assert.equal(Math.round(left), 474);
  assert.equal(Math.round(width), 333);
});

test("a camera with matching orientation fills a mobile screen and respects explicit framing", () => {
  const video = { videoWidth: 1080, videoHeight: 1920, clientWidth: 390, clientHeight: 844 };
  assert.equal(previewFit(video, true, "auto"), "cover");
  assert.equal(previewFit(video, false, "auto"), "contain");
  video.style = { objectFit: previewFit(video, true, "contain") };
  assert.deepEqual(captureWindow(video, true), [0, 0, 1080, 1920]);
  Object.assign(video, { clientWidth: 844, clientHeight: 390 });
  assert.equal(previewFit(video, true, "auto"), "contain");
});
