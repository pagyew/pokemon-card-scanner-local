async page => {
  const origin = __ORIGIN__;
  const desktop = __DESKTOP__;
  const timeline = __TIMELINE__;
  const writes = [], scans = [], pageErrors = [], imageRequests = [];
  const processResponse = [];
  const byRequest = new Map();

  page.on("pageerror", error => pageErrors.push(String(error)));
  page.on("request", req => {
    if (!req.url().startsWith(origin + "/")) return;
    const [pathname, search] = req.url().slice(origin.length).split("?");
    if (pathname === "/api/catalog/image") {
      imageRequests.push({ at: Date.now(), url: pathname + (search ? "?" + search : "") });
    }
    const kind = ({
      "/api/scan": "scan",
      "/api/copies": "write",
      "/api/copies/edit": "update",
      "/api/copies/resolve-scan": "update",
      "/api/copies/remove": "remove",
    })[pathname];
    if (!kind || req.method() !== "POST") return;
    const event = { kind, at: Date.now(), language: search?.match(/(?:^|&)language=([^&]*)/)?.[1] ?? null };
    if (kind !== "scan") event.request = req.postDataJSON();
    byRequest.set(req, event);
    (kind === "scan" ? scans : writes).push(event);
  });
  page.on("response", response => {
    const event = byRequest.get(response.request());
    if (!event) return;
    event.respondedAt = Date.now();
    event.httpStatus = response.status();
    processResponse.push(response.json().then(data => {
      if (event.kind === "scan") {
        event.status = data.status;
        event.reason = data.reason;
        event.best = data.candidates?.[0]?.printing_id;
      } else {
        event.copy = data && {
          id: data.id, created: data.created, printing_id: data.printing_id,
          painting_id: data.painting_id, disposition: data.disposition,
        };
      }
    }).catch(error => { event.responseError = String(error); }));
  });

  await page.context().addInitScript(() => {
    const cameraFrames = window.holdoutCamera = {
      capture: null, edges: [], total: 0, requestCaptures: [],
    };
    const drawings = new WeakMap(), blobs = new WeakMap();
    function observeDraw(context, source) {
      if (context.canvas.width < 160 || context.canvas.height < 160) return;
      if (source instanceof HTMLVideoElement) {
        drawings.set(context.canvas, { epoch: performance.timeOrigin + performance.now(),
          streamTime: source.currentTime });
      } else {
        const previous = drawings.get(source);
        if (previous) drawings.set(context.canvas, previous);
      }
    }
    function hookDraw(prototype) {
      const original = prototype.drawImage;
      prototype.drawImage = function(source, ...args) {
        const result = original.call(this, source, ...args);
        observeDraw(this, source);
        return result;
      };
    }
    hookDraw(CanvasRenderingContext2D.prototype);
    if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
      hookDraw(OffscreenCanvasRenderingContext2D.prototype);
      const original = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function(...args) {
        const captured = drawings.get(this);
        return original.apply(this, args).then(blob => {
          if (captured) blobs.set(blob, captured);
          return blob;
        });
      };
    }
    const originalToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
      const captured = drawings.get(this);
      return originalToBlob.call(this, blob => {
        if (blob && captured) blobs.set(blob, captured);
        return callback(blob);
      }, ...args);
    };
    const originalFetch = window.fetch;
    window.fetch = function(input, init) {
      const url = typeof input === "string" ? input : input.url;
      if (url?.includes("/api/scan?")) {
        cameraFrames.requestCaptures.push({
          requestEpoch: performance.timeOrigin + performance.now(),
          source: blobs.get(init?.body) ?? null,
        });
      }
      return originalFetch.call(this, input, init);
    };
    const observer = new MutationObserver(() => watch());
    observer.observe(document, { subtree: true, childList: true });
    function watch() {
      const video = document.querySelector(".scan-frame video");
      if (!video) return;
      observer.disconnect();
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 12;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      let previous = null;
      const capture = (_, meta) => {
        if (video.videoWidth) {
          ctx.drawImage(video, 0, 0, 8, 12);
          const pixels = ctx.getImageData(0, 0, 8, 12).data;
          const black = pixels.every((v, i) => (i % 4 === 3) || v < 9);
          const state = { black, epoch: performance.timeOrigin + meta.presentationTime,
                          streamTime: meta.mediaTime, frame: meta.presentedFrames };
          if (!cameraFrames.capture) {
            cameraFrames.capture = { ...state, width: video.videoWidth, height: video.videoHeight,
              userAgent: navigator.userAgent, viewport: [innerWidth, innerHeight],
              nativeGetUserMedia: /\[native code\]/.test(String(navigator.mediaDevices.getUserMedia)),
              camera: video.srcObject.getVideoTracks()[0].label };
          }
          if (previous !== black) cameraFrames.edges.push(state);
          previous = black;
          cameraFrames.total += 1;
        }
        video.requestVideoFrameCallback(capture);
      };
      video.requestVideoFrameCallback(capture);
    }
  });

  const pair = await (await page.request.get(desktop + "/api/connect")).json();
  await page.goto(origin + "/#" + pair.url.split("#")[1]);
  const button = page.getByRole("button", { name: "Включить камеру", exact: true });
  await button.waitFor({ timeout: 5000 });
  const clickAt = Date.now();
  await button.click();
  await page.waitForFunction(() => window.holdoutCamera.capture,
    undefined, { timeout: 6500 });
  const start = await page.evaluate(() => window.holdoutCamera.capture);
  if (!start.nativeGetUserMedia || !start.black || start.viewport.join(",") !== "390,844")
    throw new Error("Uncontrolled camera/viewport: " + JSON.stringify(start));
  const stopAt = start.epoch + timeline.duration * 1000 - 750;
  await page.waitForTimeout(Math.max(0, stopAt - Date.now()));
  await page.getByRole("button", { name: "Остановить", exact: true }).click({ timeout: 2500 });
  await Promise.all(processResponse);
  const frames = await page.evaluate(() => window.holdoutCamera);
  const hud = await page.evaluate(() => document.querySelector(".scan-hud,[role=status]")?.textContent ?? "");
  function relative(edge) { edge.epoch = Math.round(edge.epoch - clickAt); }
  relative(frames.capture);
  for (const edge of frames.edges) relative(edge);
  for (const capture of frames.requestCaptures) {
    capture.requestEpoch -= clickAt;
    if (capture.source) relative(capture.source);
  }
  for (const event of [...writes, ...scans, ...imageRequests]) {
    event.at -= clickAt;
    if (event.respondedAt != null) event.respondedAt -= clickAt;
    if (event.copy?.created != null) delete event.copy.created;
  }
  return { origin, stopAt: Math.round(stopAt - clickAt), frames, writes, scans, imageRequests, pageErrors, hud };
}
