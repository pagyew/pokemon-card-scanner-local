import { PREVIEW_EDGE } from "../../lib/preview-detector.mjs";

const skipped = () => new DOMException("Пропущен кадр предпросмотра", "AbortError");

export function createLearnedProbe() {
  if (typeof Worker === "undefined" || typeof WebAssembly === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const worker = new Worker(
    new URL(/* webpackChunkName: "card-preview-worker" */ "./learned-worker.mjs", import.meta.url),
    { type: "module" },
  );
  let pending = null,
    ready = false,
    failure,
    closed = false;

  function fail(error) {
    failure = error;
    worker.terminate();
    pending?.reject(error);
    pending = null;
  }
  worker.onerror = () => fail(new Error("Не удалось запустить детектор камеры."));
  worker.onmessageerror = () => fail(new Error("Не удалось прочитать ответ детектора."));
  worker.onmessage = ({ data }) => {
    if (data.error) return fail(new Error("Детектор камеры недоступен."));
    if (data.ready) {
      ready = true;
      return;
    }
    const answer = pending;
    pending = null;
    if (answer?.signal?.aborted) answer.reject(skipped());
    else answer?.resolve(data.card);
  };
  worker.postMessage({ init: true });
  return {
    async sample(video, rect, { signal } = {}) {
      if (failure) throw failure;
      if (closed || !ready || pending || signal?.aborted || video.readyState < 2) throw skipped();
      const [, , w, h] = rect;
      const scale = Math.min(1, PREVIEW_EDGE / Math.max(w, h));
      const width = Math.round(w * scale),
        height = Math.round(h * scale);
      if (Math.min(width, height) < 32) throw skipped();
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.drawImage(video, ...rect, 0, 0, width, height);
      const rgba = ctx.getImageData(0, 0, width, height).data;
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, signal };
        try {
          worker.postMessage({ width, height, rgba }, [rgba.buffer]);
        } catch (error) {
          fail(error);
        }
      });
    },
    dispose() {
      closed = true;
      fail(skipped());
      canvas.width = canvas.height = 1;
    },
  };
}
