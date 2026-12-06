import { chromium } from "@playwright/test";
import { setTimeout as wait } from "node:timers/promises";
import { visibleFrame } from "../components/scanner/camera.mjs";

export function cameraViewport(device, orientation = "portrait") {
  if (device === "desktop") return { width: 1360, height: 900 };
  return orientation === "landscape" ? { width: 844, height: 390 } : { width: 390, height: 844 };
}

function observeFrames() {
  const observation = (window.cameraBenchmark = {
    first: null,
    edges: [],
    requests: [],
    phases: [],
  });
  const canvasFrames = new WeakMap();
  const encodedFrames = new WeakMap();
  const videoFrames = new WeakMap();

  function traceDrawing(prototype) {
    const drawImage = prototype.drawImage;
    prototype.drawImage = function (source, ...args) {
      const result = drawImage.call(this, source, ...args);
      if (Math.min(this.canvas.width, this.canvas.height) >= 160) {
        const frame = videoFrames.get(source) ?? canvasFrames.get(source);
        if (frame) canvasFrames.set(this.canvas, frame);
      }
      return result;
    };
  }
  traceDrawing(CanvasRenderingContext2D.prototype);
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    traceDrawing(OffscreenCanvasRenderingContext2D.prototype);
    const convert = OffscreenCanvas.prototype.convertToBlob;
    OffscreenCanvas.prototype.convertToBlob = function (...args) {
      const frame = canvasFrames.get(this);
      return convert.apply(this, args).then((blob) => {
        if (frame) encodedFrames.set(blob, frame);
        return blob;
      });
    };
  }
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
    const frame = canvasFrames.get(this);
    return toBlob.call(
      this,
      (blob) => {
        if (blob && frame) encodedFrames.set(blob, frame);
        callback(blob);
      },
      ...args,
    );
  };

  const fetch = window.fetch;
  // FormData wraps a Blob in a new File. Keep the two original timestamps
  // without reading or retaining the camera images.
  const formFrames = new WeakMap();
  for (const method of ["append", "set"]) {
    const original = FormData.prototype[method];
    FormData.prototype[method] = function (name, value, ...rest) {
      const result = original.call(this, name, value, ...rest);
      if (name === "frame" || name === "alternate") {
        const frames = formFrames.get(this) ?? {};
        frames[name] = encodedFrames.get(value) ?? null;
        formFrames.set(this, frames);
      }
      return result;
    };
  }
  window.fetch = function (input, init) {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.pathname === "/api/scan") {
      const body = init?.body;
      const frames = formFrames.get(body);
      observation.requests.push({
        epoch: performance.timeOrigin + performance.now(),
        frame: frames?.frame ?? encodedFrames.get(body) ?? null,
        alternate: frames?.alternate ?? null,
        paired: body instanceof FormData,
      });
    }
    return fetch.call(this, input, init);
  };

  const observer = new MutationObserver(() => {
    const video = document.querySelector(".scan-frame video");
    if (!video) return;
    observer.disconnect();
    const probe = document.createElement("canvas");
    probe.width = 8;
    probe.height = 12;
    const context = probe.getContext("2d", { willReadFrequently: true });
    let wasBlack;
    function frame(_, metadata) {
      const sample = {
        mediaTime: metadata.mediaTime,
        epoch: performance.timeOrigin + metadata.presentationTime,
      };
      videoFrames.set(video, sample);
      let phase = "preview";
      if (document.querySelector("[data-scan-review], .scanner-latest.has-receipt"))
        phase = "review";
      else if (document.querySelector("[data-scan-status] .scanner-loading")) phase = "recognizing";
      observation.phases.push([metadata.mediaTime, phase]);
      context.drawImage(video, 0, 0, probe.width, probe.height);
      const black = context
        .getImageData(0, 0, probe.width, probe.height)
        .data.every((value, index) => index % 4 === 3 || value < 9);
      if (!observation.first) {
        observation.first = {
          ...sample,
          black,
          native: /\[native code\]/u.test(String(navigator.mediaDevices.getUserMedia)),
          viewport: [innerWidth, innerHeight],
          camera_size: [video.videoWidth, video.videoHeight],
        };
      }
      if (black !== wasBlack) observation.edges.push({ ...sample, black });
      wasBlack = black;
      video.requestVideoFrameCallback(frame);
    }
    video.requestVideoFrameCallback(frame);
  });
  observer.observe(document, { childList: true, subtree: true });
}

function trackRequests(page, origin) {
  const network = new Map();
  const responses = [];
  const scans = [];
  const writes = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== "POST") return;
    const isScan = url.pathname === "/api/scan";
    if (
      !isScan &&
      ![
        "/api/copies",
        "/api/copies/edit",
        "/api/copies/resolve-scan",
        "/api/copies/remove",
      ].includes(url.pathname)
    )
      return;
    const entry = {
      isScan,
      status: "no_response",
      scanId: Number(url.searchParams.get("scan_event_id")) || null,
      language: url.searchParams.get("language"),
      epoch: request.timing().startTime > 0 ? request.timing().startTime : Date.now(),
    };
    (isScan ? scans : writes).push(entry);
    network.set(request, entry);
  });
  page.on("requestfailed", (request) => {
    const entry = network.get(request);
    if (entry) entry.status = "network_error";
  });
  page.on("response", (response) => {
    const entry = network.get(response.request());
    if (!entry) return;
    entry.httpStatus = response.status();
    responses.push(
      response
        .json()
        .then((body) => {
          entry.finishedAt = Date.now();
          entry.httpMs = Math.round(entry.finishedAt - entry.epoch);
          if (entry.isScan) {
            entry.id = body.scan_event_id;
            entry.status = body.status ?? (response.ok() ? "missing_status" : "http_error");
            entry.reason = body.reason ?? null;
            entry.framesUsed = body.frames_used ?? (response.ok() ? 1 : null);
            entry.printingId = body.candidates?.[0]?.printing_id ?? null;
            entry.paintingId = body.candidates?.[0]?.painting_id ?? null;
          } else {
            entry.copyId = body?.id;
            entry.status = body?.disposition ?? (response.ok() ? "ok" : "http_error");
          }
        })
        .catch(() => {
          entry.status = "response_error";
        }),
    );
  });
  return { scans, writes, responses };
}

export async function replayCamera({
  desktop,
  phone,
  device,
  orientation,
  fixture,
  duration,
  sourceStart,
  advance,
  signal,
}) {
  const origin = device === "phone" ? phone : desktop;
  const mobile = device === "phone";
  const viewport = cameraViewport(device, orientation);
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--use-file-for-fake-video-capture=" + fixture,
    ],
  });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({
      viewport,
      hasTouch: mobile,
      isMobile: mobile,
      ignoreHTTPSErrors: mobile,
      serviceWorkers: "block",
    });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    await context.addInitScript(observeFrames);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    page.on("pageerror", () => pageErrors.push(true));
    const { scans, writes, responses } = trackRequests(page, origin);
    if (mobile) {
      const response = await page.request.get(desktop + "/api/connect");
      if (!response.ok()) throw Error("The isolated phone pairing could not be created.");
      const pair = new URL((await response.json()).url);
      if (pair.origin !== phone || !pair.hash) throw Error("Unexpected phone pairing address.");
      await page.goto(pair.href);
    } else await page.goto(desktop + "/scan");

    const button = page.getByRole("button", { name: "Включить камеру", exact: true });
    await button.click();
    await page.waitForFunction(() => window.cameraBenchmark?.first);
    const first = await page.evaluate(() => window.cameraBenchmark.first);
    if (
      !first.native ||
      !first.black ||
      first.viewport.join() !== [viewport.width, viewport.height].join()
    )
      throw Error("Unexpected camera or viewport. The run did not start on the virtual marker.");

    const preview = await page.locator(".scan-frame video").evaluate((video) => ({
      clientWidth: video.clientWidth,
      clientHeight: video.clientHeight,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      fit: getComputedStyle(video).objectFit,
    }));
    const visibleSource = visibleFrame(preview, preview.fit === "cover").map(
      (number) => Math.round(number * 10) / 10,
    );

    const decisions = [];
    const stopAt = first.epoch + (duration - 0.75) * 1000;
    while (Date.now() < stopAt) {
      if (advance === "visible") {
        const action = page
          .getByRole("button", { name: /^(Карта верна|Рисунок верен|Пропустить)$/u })
          .first();
        if ((await action.isVisible()) && (await action.isEnabled())) {
          const label = (await action.getAttribute("aria-label")) || (await action.textContent());
          const clickedAt = Date.now();
          await action.click({ timeout: 1500 });
          decisions.push({
            label: label.trim(),
            elapsed_ms: Math.round(clickedAt - first.epoch),
            at: clickedAt,
          });
        }
      }
      await wait(100, undefined, { signal });
    }
    const closedSession = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return url.origin === origin && /^\/api\/scan-sessions\/[^/]+\/end$/u.test(url.pathname);
      },
      { timeout: 6000 },
    );
    const [closed] = await Promise.all([
      closedSession,
      page.getByRole("button", { name: "Остановить", exact: true }).click({ timeout: 2500 }),
    ]);
    if (!closed.ok()) throw Error("The browser could not close the scan journal.");
    await closed.finished();
    await Promise.all(responses);
    const { edges, requests, phases } = await page.evaluate(() => window.cameraBenchmark);
    const grey = edges[1];
    if (
      !grey ||
      grey.black ||
      !edges[2]?.black ||
      Math.abs(edges[2].mediaTime - grey.mediaTime - 0.8) > 0.15
    )
      throw Error("Could not align time to the virtual camera marker.");
    if (
      pageErrors.length ||
      scans.some((scan) => scan.language) ||
      requests.length !== scans.length
    )
      throw Error("Camera or request observation diverged from the test protocol.");

    for (const [index, scan] of scans.entries()) {
      if (Math.abs(requests[index].epoch - scan.epoch) > 300)
        throw Error("The browser and network disagreed on a scan request timestamp.");
      const { frame, alternate, paired } = requests[index];
      if (paired && (!frame || !alternate))
        throw Error("Could not trace both images in a paired camera request.");
      const originalTime = (sample) =>
        sample
          ? Math.round((sourceStart + sample.mediaTime - grey.mediaTime - 1.6) * 1000) / 1000
          : null;
      scan.frameEpoch = frame?.epoch ?? null;
      scan.original_s = originalTime(frame);
      scan.alternate_s = originalTime(alternate);
    }
    return {
      scans,
      writes,
      phaseSamples: phases.map(([time, phase]) => [
        sourceStart + time - grey.mediaTime - 1.6,
        phase,
      ]),
      firstClick: decisions[0]?.at,
      browser_version: browser.version(),
      camera_size: first.camera_size,
      viewport: first.viewport,
      preview: {
        box_css_px: [preview.clientWidth, preview.clientHeight],
        object_fit: preview.fit,
        visible_source_xywh_px: visibleSource,
      },
      decisions: decisions.map(({ label, elapsed_ms }) => ({ label, elapsed_ms })),
    };
  } finally {
    await browser.close();
  }
}
