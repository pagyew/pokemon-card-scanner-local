import { api as requestApi, copyWriteOptions } from "../../lib/client.mjs";
import { createCamera } from "./camera.mjs";
import { captureWindow, getFraming, saveFraming, scannerViewport } from "./framing.mjs";
import { frameNumber } from "./camera-frame.mjs";
import { createCaptureBurst } from "./capture-burst.mjs";
import { getCameraFlip, setCameraFlip } from "./orientation.mjs";
import { createCardPresenceProbe } from "./card-presence.mjs";
import { createLearnedProbe } from "./learned-probe.mjs";
import { startJournal } from "./scan-journal.mjs";
import { createCopyWriter } from "./copy-write.mjs";

export const unknownReasons = {
  no_card: "На снимке не удалось найти карту",
  card_cut_off: "На снимке видна часть карты",
  multiple_cards: "На снимке несколько карт",
};
const SETTLING_INTERVAL_MS = 1000 / 16;
const VIDEO_FRAME_JITTER_MS = 8;
const readyPrompt = "Готов к следующей карте";
const reviewPrompt = "Результат готов · жду твоего выбора";
const LEARNED_INTERVAL_MS = 380;

const sameRect = (a, b) => a.every((value, i) => value === b[i]);
const validLearned = (card) =>
  card === null ||
  (Number.isFinite(card?.score) &&
    card.quad?.length === 4 &&
    card.quad.every(
      (point) => point?.length === 2 && point.every((x) => Number.isFinite(x) && x >= 0 && x <= 1),
    ));

export const initialScan = {
  phase: "idle",
  devices: [],
  device: "",
  language: "",
  duplicatePolicy: "all",
  status: null,
  owned: [],
  batchCopies: [],
  batchOpen: false,
  lastCopy: null,
  candidates: null,
  duplicate: null,
  settings: false,
  sections: false,
  manual: false,
  manualNotice: null,
  manualDuplicate: null,
  editId: null,
  saving: false,
  policySaving: false,
  retryCount: 0,
  prompt: "Помести одну карту в рамку",
  receiptOpen: false,
  recognizing: false,
  flipX: false,
  framing: "auto",
  confirmedId: null,
  cameraError: "",
  message: "",
};

const captureState = (card, artOnly) => ({
  artwork: card.painting_id || card.printing_id,
  printing: artOnly ? null : card.printing_id,
});
const sameCapture = (a, b) =>
  a && a.artwork === b.artwork && (!a.printing || !b.printing || a.printing === b.printing);

export function createScanSession(
  video,
  render,
  {
    api = requestApi,
    cameraFactory = createCamera,
    frameSampler = createCaptureBurst,
    presenceFactory = createCardPresenceProbe,
    learnedFactory = createLearnedProbe,
    journalFactory = startJournal,
    retryWait,
  } = {},
) {
  const handheld = matchMedia(scannerViewport);
  let view = {
    ...initialScan,
    flipX: getCameraFlip(""),
    framing: getFraming(),
  };
  let alive = true;
  let timer;
  let videoFrameCallback;
  let nextSettlingSample = 0;
  let lastObservedFrame;
  let request;
  let reader;
  let presence;
  let presentation;
  let lastClearFrame;
  // A local identity survives a failed journal request and camera switches.
  let batch;
  let observation;
  let preview;
  let shutter = false;
  let sampledRect;
  let learned,
    learnedJob,
    learnedFrame,
    nextLearnedAt = 0;
  const receipts = new Map();
  let liveGeneration;
  function watch() {
    const rect = captureWindow(video, handheld.matches);
    if (sampledRect && !sameRect(rect, sampledRect)) {
      learnedJob?.abort();
      presence.reset?.();
      presentation = null;
      pending = null;
    }
    sampledRect = rect;
    lastObservedFrame = frameNumber(video);
    const seen = presence.sample(video, rect, lastObservedFrame, { waiting: !!learned });
    if (seen?.geometry || seen?.clear) learnedJob?.abort();
    return seen;
  }

  function learn(generation, seen) {
    if (seen.geometry || seen.clear || learnedJob || !presence.prepareLearned || learned === null)
      return;
    const time = performance.now();
    const frame = lastObservedFrame;
    if (time < nextLearnedAt || frame === learnedFrame) return;
    const rect = sampledRect;
    const apply = presence.prepareLearned();
    if (!apply) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () =>
      !signal.aborted &&
      !request &&
      !shutter &&
      available(generation) &&
      sameRect(rect, captureWindow(video, handheld.matches));
    learnedJob = controller;
    learnedFrame = frame;
    nextLearnedAt = time + LEARNED_INTERVAL_MS;
    void (async () => {
      try {
        learned ??= learnedFactory();
        if (!learned) return;
        const card = await learned.sample(video, rect, { signal });
        if (!current() || !validLearned(card) || !apply(card)) return;
        if (card) schedule(0);
      } catch (error) {
        if (!signal.aborted && error?.name !== "AbortError") {
          learned?.dispose();
          learned = null;
        }
      } finally {
        if (learnedJob === controller) learnedJob = null;
      }
    })();
  }
  function feedback(kind, ref, card) {
    if (ref?.journal)
      void ref.journal.event(
        kind,
        ref.event,
        card && {
          printing_id: card.printing_id,
          painting_id: card.card?.painting_id || card.painting_id,
        },
      );
  }
  async function writePath(path, ref) {
    return ref?.journal ? ref.journal.path(path, ref.event) : path;
  }
  let holding;
  let pending;
  let interruptedWrite = false;
  let decisionEpoch = 0;
  const copyWriter = createCopyWriter(
    (path, body) => api(path, body, copyWriteOptions()),
    (retryCount) => {
      if (retryCount) invalidateDecision();
      update({ retryCount });
    },
    { active: () => alive, wait: retryWait },
  );

  function update(patch = {}) {
    if (!alive) return;
    view = { ...view, ...("message" in patch && { messageIsReceipt: false }), ...patch };
    if (learnedJob && !available(liveGeneration)) learnedJob.abort();
    render(view);
    schedule();
  }

  function cancelFrames() {
    cancelSchedule();
    nextSettlingSample = 0;
    lastObservedFrame = undefined;
    request?.abort();
    request = null;
    learnedJob?.abort();
    learned?.dispose();
    learned = learnedFrame = undefined;
    nextLearnedAt = 0;
    shutter = false;
    presence = null;
    presentation = null;
    sampledRect = undefined;
    lastClearFrame = undefined;
    reader = null;
  }

  function invalidateDecision() {
    decisionEpoch++;
    learnedJob?.abort();
    if (view.recognizing) update({ recognizing: false, prompt: readyPrompt });
  }

  const camera = cameraFactory(
    video,
    (patch) => {
      if (patch.device !== undefined && patch.device !== view.device)
        patch.flipX = getCameraFlip(patch.device);
      if (patch.phase === "opening") {
        liveGeneration = undefined;
        cancelFrames();
        update({ ...patch, cameraError: "", prompt: "Подключаем камеру" });
      } else update(patch);
    },
    {
      onOpen(generation, { switching, fallback, preferred }) {
        liveGeneration = generation;
        reader = frameSampler();
        presence = presenceFactory();
        if (!switching || !batch) {
          preview = {
            empty: 0,
            settling: 0,
            presentations: 0,
            capture: { attempts: 0, manual: 0, discarded: 0, submitted: 0 },
          };
          batch = { journal: journalFactory(api, "stack"), token: Symbol() };
        }
        if (
          !switching &&
          !interruptedWrite &&
          !copyWriter.busy &&
          !copyWriter.waiting &&
          !reviewing()
        ) {
          holding = null;
          pending = null;
          update({ lastCopy: null, confirmedId: null });
        }
        interruptedWrite = false;
        update({
          prompt: reviewing() ? reviewPrompt : "Готов к сканированию",
          recognizing: false,
          message: "",
          ...(preferred && fallback ? { message: "Подключилась доступная камера." } : {}),
        });
        schedule(0);
      },
      onStop(error) {
        liveGeneration = undefined;
        interruptedWrite ||= copyWriter.busy || copyWriter.waiting;
        cancelFrames();
        void batch?.journal?.end(preview);
        update({
          settings: false,
          sections: false,
          recognizing: false,
          prompt: "Камера остановлена",
          cameraError: error || "",
        });
      },
    },
  );

  function recordCopy(copy, ref, reviewed = false) {
    if (ref) receipts.set(copy.id, ref);
    const belongsToBatch =
      batch && ref?.token === batch.token && !view.batchCopies.some((item) => item.id === copy.id);
    update({
      owned: [copy, ...view.owned.filter((item) => item.id !== copy.id)],
      batchCopies: belongsToBatch ? [...view.batchCopies, copy] : view.batchCopies,
      lastCopy: copy,
      receiptOpen: !reviewed,
      confirmedId: reviewed ? copy.id : null,
      prompt: reviewed ? readyPrompt : reviewPrompt,
    });
  }

  function updateCopy(copy) {
    update({
      owned: view.owned.map((item) => (item.id === copy.id ? copy : item)),
      batchCopies: view.batchCopies.map((item) => (item.id === copy.id ? copy : item)),
      ...(view.lastCopy?.id === copy.id ? { lastCopy: copy, editId: null } : {}),
    });
  }

  function discardCandidates() {
    if (view.candidates) {
      invalidateDecision();
      update({ candidates: null });
    }
  }

  function duplicateText(result) {
    return `Уже есть ${result.duplicate_count} экз. ${result.match === "art" ? "этой иллюстрации" : "этого издания"}.`;
  }

  async function writeCopy(card, artOnly, { id, duplicateOf, force, ref }, receive) {
    return copyWriter.write(
      await writePath("/api/copies", ref),
      id,
      {
        printing_id: card.printing_id,
        art_only: artOnly,
        request_id: id,
        check_duplicates: true,
        ...(duplicateOf ? { duplicate_of: duplicateOf } : {}),
        ...(force ? { allow_duplicate: true } : {}),
      },
      receive,
    );
  }

  async function add(
    card,
    artOnly,
    { id = crypto.randomUUID(), duplicateOf, force = false, onAdded, onSettled, ref = null } = {},
  ) {
    if (view.duplicate && view.duplicate.id !== id) {
      update({ message: "Сначала реши, добавлять ли повтор." });
      return;
    }
    return writeCopy(card, artOnly, { id, duplicateOf, force, ref }, (result) => {
      if (result?.disposition === "confirm_duplicate") {
        invalidateDecision();
        update({
          duplicate: { id, card, artOnly, result, onAdded, ref },
          prompt: "Реши, добавлять ли повтор",
        });
      } else if (result?.disposition === "skipped") {
        update({ prompt: "Повтор пропущен", message: duplicateText(result) });
      } else if (result) {
        onAdded?.(result);
        recordCopy(result, ref);
        update({
          message: artOnly ? "Иллюстрация добавлена" : "Карта добавлена",
          messageIsReceipt: true,
        });
      }
      onSettled?.(result && (result.disposition || "added"));
    });
  }

  async function withSave(task, allowPending = false, onError) {
    if (view.saving || (!allowPending && copyWriter.waiting)) return;
    invalidateDecision();
    update({ saving: true, message: "" });
    try {
      return await task();
    } catch (error) {
      if (onError) onError(error);
      else update({ message: error.message });
    } finally {
      update({ saving: false });
    }
  }

  function reviewing() {
    return Boolean(view.receiptOpen || view.candidates || view.duplicate);
  }

  function available(generation) {
    return (
      alive &&
      generation !== undefined &&
      camera.current(generation) &&
      reader &&
      !reviewing() &&
      !view.manual &&
      !view.saving &&
      !view.editId &&
      !view.retryCount &&
      !copyWriter.busy &&
      !copyWriter.waiting &&
      !(handheld.matches && (view.settings || view.sections))
    );
  }

  function cancelSchedule() {
    clearTimeout(timer);
    if (videoFrameCallback != null) {
      video.cancelVideoFrameCallback(videoFrameCallback);
      videoFrameCallback = undefined;
    }
  }

  function schedule(delay = 110, settling = false) {
    cancelSchedule();
    const generation = liveGeneration;
    if (generation === undefined || request || !available(generation)) return;
    if (
      settling &&
      typeof video.requestVideoFrameCallback === "function" &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      const sample = (now) => {
        videoFrameCallback = undefined;
        if (request || !available(generation)) return;
        if (
          now + VIDEO_FRAME_JITTER_MS < nextSettlingSample ||
          frameNumber(video) === lastObservedFrame
        ) {
          videoFrameCallback = video.requestVideoFrameCallback(sample);
          return;
        }
        // Keep the average cadence bounded without losing 15 fps frames
        // when their presentation times jitter by a few milliseconds.
        nextSettlingSample = Math.max(
          nextSettlingSample + SETTLING_INTERVAL_MS,
          now + SETTLING_INTERVAL_MS - VIDEO_FRAME_JITTER_MS,
        );
        void loop(generation);
      };
      videoFrameCallback = video.requestVideoFrameCallback(sample);
      return;
    }
    nextSettlingSample = 0;
    timer = setTimeout(() => loop(generation), delay);
  }

  async function loop(generation) {
    if (!available(generation) || request) return;
    let controller;
    let retry = 110;
    let settling = false;
    try {
      if (video.readyState < 2) return;
      const seen = watch();
      if (!seen) return;
      const manualFrame = shutter;
      if (
        !manualFrame &&
        (!seen.card ||
          seen.state !== "present" ||
          (presentation?.epoch === seen.epoch && !presentation.remaining))
      )
        learn(generation, seen);
      // Losing the outline rearms capture, but only a visibly clear gap releases the last copy.
      if (seen.clearFrame != null && seen.clearFrame !== lastClearFrame) {
        lastClearFrame = seen.clearFrame;
        holding = null;
      }
      if (seen.state === "empty" && !manualFrame) {
        preview.empty++;
        if (presentation) {
          presentation = null;
          pending = null;
          update({ prompt: readyPrompt, recognizing: false });
        }
        return;
      }
      if ((!seen.card || seen.state !== "present") && !manualFrame) {
        preview.settling++;
        settling = seen.state === "settling";
        return;
      }
      if (presentation?.epoch !== seen.epoch) {
        if (presentation) {
          pending = null;
        }
        presentation = { epoch: seen.epoch, remaining: 1, busy: 0 };
        if (seen.card && seen.state === "present") preview.presentations++;
      }
      if (!presentation.remaining && !manualFrame) return;
      controller = new AbortController();
      request = controller;
      learnedJob?.abort();
      const decision = decisionEpoch;
      const current = () =>
        available(generation) && decision === decisionEpoch && !controller.signal.aborted;
      const source = () => captureWindow(video, handheld.matches);
      const capture = preview.capture;
      capture.attempts++;
      if (manualFrame) capture.manual++;
      const shot = await reader(video, source, current, {
        aim: seen.card?.quad,
        observe: manualFrame ? undefined : watch,
        flipX: view.flipX,
      });
      if (!current()) return;
      if (!shot) {
        capture.discarded++;
        return;
      }
      update({ recognizing: true, prompt: "Распознаю карту…", message: "" });
      shutter = false;
      presentation.remaining = 0;
      const language = view.language;
      const owner = batch;
      const params = new URLSearchParams({ language });
      const entry = manualFrame
        ? "manual"
        : seen.epoch === 1 && seen.entry === "contour"
          ? "first"
          : seen.entry;
      if (entry) params.set("entry", entry);
      if (shot.quality?.samples) {
        params.set("samples", String(shot.quality.samples));
        params.set("glare", String(Math.round(Math.min(1, shot.quality.glare) * 1000)));
        params.set("peak_glare", String(Math.round(Math.min(1, shot.quality.peakGlare) * 1000)));
      }
      const url = await writePath("/api/scan?" + params, owner);
      if (!current()) return;
      capture.submitted++;
      const data = await api(url, shot.blob, { signal: controller.signal });
      if (!current()) return;
      const ref = { ...owner, event: data.scan_event_id };
      observation = ref;
      if (view.status?.model_state === "loading")
        update({ status: { ...view.status, model_state: "ready" } });
      const card = data.candidates?.[0];
      if (!card || data.status === "unknown" || data.status === "ambiguous") {
        update({
          candidates: { ...data, language },
          recognizing: false,
          prompt: reviewPrompt,
        });
        return;
      }
      if (data.status !== "art" && data.status !== "exact")
        throw Error("Сканер вернул неизвестный результат.");
      const artOnly = data.status === "art";
      const identity = captureState(card, artOnly);
      if (sameCapture(holding, identity)) {
        const copy = view.lastCopy;
        if (
          copy &&
          copy.id === holding.copyId &&
          (manualFrame || (seen.epoch > 1 && !holding.repeatAsked)) &&
          view.duplicatePolicy !== "skip"
        ) {
          holding.repeatAsked = true;
          const duplicates = view.owned.filter((item) =>
            copy.printing_id
              ? item.printing_id === copy.printing_id
              : !item.printing_id && item.painting_id === copy.painting_id,
          );
          update({
            duplicate: {
              id: crypto.randomUUID(),
              card: copy.card,
              artOnly: !copy.printing_id,
              duplicateOf: copy.id,
              ref,
              result: {
                duplicate_count: duplicates.length,
                match: copy.printing_id ? "printing" : "art",
              },
            },
            prompt: "Реши, добавлять ли повтор",
          });
        } else update({ prompt: readyPrompt });
        return;
      }
      const key = identity.printing || identity.artwork;
      if (pending?.key !== key) pending = { key, id: crypto.randomUUID() };
      const operation = pending;
      await add(card, artOnly, {
        id: operation.id,
        ref,
        onAdded: (copy) => {
          identity.copyId = copy.id;
        },
        onSettled: () => {
          if (pending === operation) pending = null;
          holding = identity;
        },
      });
    } catch (error) {
      if (!alive || !camera.current(generation) || controller?.signal.aborted) return;
      if (error.status === 429 && presentation && ++presentation.busy <= 2) {
        presentation.remaining = 1;
        retry = 400 * presentation.busy;
      } else {
        observation = { ...batch, event: error.scan_event_id };
        update({
          candidates: {
            status: "error",
            candidates: [],
            reason: "unavailable",
          },
          prompt: reviewPrompt,
          message: "",
        });
      }
    } finally {
      if (request === controller) {
        request = null;
        if (view.recognizing && retry === 110)
          update({
            recognizing: false,
            ...(view.prompt === "Распознаю карту…" ? { prompt: readyPrompt } : {}),
          });
      }
      if (camera.current(generation)) schedule(retry, settling);
    }
  }

  function acceptCopy(copy) {
    update({
      candidates: null,
      confirmedId: copy.id,
      receiptOpen: false,
      prompt: readyPrompt,
      message: "",
    });
  }

  function openManual(value) {
    if (value === view.manual || view.saving) return;
    if (value && (view.duplicate || copyWriter.waiting)) {
      update({
        message: view.duplicate
          ? "Сначала реши, добавлять ли повтор."
          : "Сначала повтори сохранение.",
      });
      return;
    }
    if (value && (view.recognizing || copyWriter.busy || view.receiptOpen)) return;
    invalidateDecision();
    if (value) {
      request?.abort();
      shutter = false;
    }
    update({
      manual: value,
      manualNotice: null,
      manualDuplicate: null,
      ...(value ? { settings: false, sections: false } : {}),
    });
  }

  function manualError(error) {
    const text = error.message || "Не удалось сохранить изменение.";
    update({ manualNotice: { kind: "error", text } });
  }

  function addManual(operation, force = false) {
    const { id, card, ref } = operation;
    const onAdded = () => {
      if (ref?.event != null) feedback("choose_printing", ref, card);
    };
    return writeCopy(card, false, { ...operation, force }, (result) => {
      if (result?.disposition === "confirm_duplicate") {
        if (view.manual) update({ manualDuplicate: { ...operation, text: duplicateText(result) } });
        else
          update({
            duplicate: { id, card, artOnly: false, result, onAdded, ref },
            prompt: "Реши, добавлять ли повтор",
          });
      } else if (result?.disposition === "skipped") {
        update({
          ...(view.manual
            ? { manualNotice: { kind: "skipped", card, text: duplicateText(result) } }
            : { message: duplicateText(result) }),
          prompt: "Повтор пропущен",
        });
      } else if (result?.id && result.printing_id === card.printing_id) {
        onAdded();
        holding = { ...captureState(card, false), copyId: result.id, repeatAsked: true };
        discardCandidates();
        recordCopy(result, ref, view.manual);
        if (view.manual)
          update({
            manualDuplicate: null,
            manualNotice: { kind: "added", card: result.card, copy: result },
          });
      } else {
        update({ manualDuplicate: null });
        throw Error("Экземпляр уже был удалён.");
      }
    });
  }

  function removeCopy(copy, kind, { onRemoved, onError } = {}) {
    return withSave(
      async () => {
        const result = await api(
          await writePath("/api/copies/remove", receipts.get(copy.id)),
          { id: copy.id },
          copyWriteOptions(),
        );
        if (onRemoved && typeof result?.removed !== "boolean")
          throw Error("Ответ об удалении не получен.");
        feedback(kind, receipts.get(copy.id), copy);
        receipts.delete(copy.id);
        const owned = view.owned.filter((item) => item.id !== copy.id);
        const sibling =
          kind === "minus" &&
          owned.find((item) =>
            copy.printing_id
              ? item.printing_id === copy.printing_id
              : !item.printing_id && item.painting_id === copy.painting_id,
          );
        update({
          owned,
          batchCopies: view.batchCopies.filter((item) => item.id !== copy.id),
          lastCopy: sibling || null,
          editId: null,
          receiptOpen: Boolean(sibling),
          confirmedId: null,
          message: "",
          prompt: readyPrompt,
        });
        onRemoved?.();
      },
      true,
      onError,
    );
  }

  const pageExit = () => {
    if (camera.phase !== "idle") camera.stop();
  };
  globalThis.addEventListener?.("pagehide", pageExit);
  const initialRequest = new AbortController();
  Promise.all([
    api("/api/status", undefined, { signal: initialRequest.signal }),
    api("/api/copies", undefined, { signal: initialRequest.signal }),
  ])
    .then(([status, result]) => {
      const owned = Array.isArray(result) ? result : result.copies;
      update({
        status,
        owned,

        language: status.scan_language || "",
        duplicatePolicy: status.duplicate_policy || "all",
      });
    })
    .catch((error) => {
      if (!initialRequest.signal.aborted) update({ message: error.message });
    });

  function finish() {
    camera.stop();
    update({ batchOpen: Boolean(batch) });
  }

  return {
    toggleCamera() {
      if (camera.phase !== "idle") return finish();
      batch = null;
      update({ batchCopies: [], batchOpen: false });
      return camera.open();
    },
    closeBatch: () => update({ batchOpen: false }),
    switchCamera: camera.switchTo,
    setFraming(value) {
      if (value === view.framing || !saveFraming(value)) return;
      invalidateDecision();
      presentation = null;
      presence?.reset?.();
      update({ framing: value });
    },
    setFlip(value) {
      invalidateDecision();
      setCameraFlip(view.device, value);
      update({ flipX: value });
    },
    captureFrame() {
      if (camera.phase !== "live" || request || reviewing() || view.saving || view.manual) return;
      shutter = true;
      if (videoFrameCallback != null) schedule();
    },
    settings() {
      if (handheld.matches && !view.settings) invalidateDecision();
      update({ settings: !view.settings, sections: false });
    },
    sections() {
      if (handheld.matches && !view.sections) invalidateDecision();
      update({ sections: !view.sections, settings: false });
    },
    closeOverlay() {
      if (view.manual) return null;
      if (view.sections || view.settings) {
        const closed = view.sections ? "sections" : "settings";
        update({ sections: false, settings: false });
        return closed;
      }
      if (camera.phase === "idle") return null;
      finish();
      return "camera";
    },
    setLanguage(value) {
      invalidateDecision();
      update({ language: value });
      api("/api/preferences", { scan_language: value }).catch((error) =>
        update({ message: error.message }),
      );
    },
    async setDuplicatePolicy(value) {
      if (view.policySaving) return;
      const previous = view.duplicatePolicy;
      update({ duplicatePolicy: value, policySaving: true });
      try {
        await api("/api/preferences", { duplicate_policy: value });
      } catch (error) {
        update({ duplicatePolicy: previous, message: error.message });
      } finally {
        update({ policySaving: false });
      }
    },
    openManual,
    manualPick(card) {
      if (!view.manual || view.manualDuplicate) return;
      return withSave(
        () => {
          update({ manualNotice: null });
          return addManual({
            id: crypto.randomUUID(),
            card,
            ref: view.candidates ? observation : liveGeneration != null ? batch : null,
          });
        },
        false,
        manualError,
      );
    },
    resolveManualDuplicate(accept) {
      const current = view.manualDuplicate;
      if (!view.manual || !current || view.saving || copyWriter.waiting) return;
      if (accept)
        return withSave(
          () => {
            update({ manualNotice: null });
            return addManual(current, true);
          },
          false,
          manualError,
        );
      update({ manualDuplicate: null, manualNotice: null });
    },
    undoManual() {
      const { manualNotice } = view;
      if (!view.manual || view.retryCount || manualNotice?.kind !== "added") return;
      const { copy, card } = manualNotice;
      return removeCopy(copy, "undo", {
        onRemoved: () => {
          if (holding?.copyId === copy.id) holding.copyId = null;
          update({ manualNotice: { kind: "undone", card } });
        },
        onError: (error) => update({ manualNotice: { ...manualNotice, error: error.message } }),
      });
    },
    skipResult() {
      feedback("skip", observation);
      discardCandidates();
      update({ prompt: readyPrompt, message: "" });
    },
    retake() {
      invalidateDecision();
      feedback("skip", observation);
      if (presentation) {
        presentation.remaining = 1;
        presentation.busy = 0;
      }
      shutter = true;
      update({
        candidates: null,
        prompt: "Готов к повторному снимку",
        message: "",
      });
    },
    chooseCandidate: (data, card, artOnly) =>
      withSave(async () => {
        if (view.candidates !== data) return;
        if (data.reason === "multiple_cards") {
          if (
            !card.painting_id ||
            !data.candidates.some(
              (item) =>
                item.printing_id === card.printing_id && item.painting_id === card.painting_id,
            )
          )
            return;
          artOnly = true;
        }
        const identity = captureState(card, artOnly);
        const ref = observation;
        await add(card, artOnly, {
          ref,
          onAdded: (copy) => {
            identity.copyId = copy.id;
            if (artOnly) feedback("choose_art", ref, { painting_id: card.painting_id });
            else feedback("choose_printing", ref, card);
          },
          onSettled: (result) => {
            holding = identity;
            discardCandidates();
            if (result === "added") acceptCopy(view.lastCopy);
          },
        });
      }),
    confirm(copy) {
      if (view.saving || view.lastCopy?.id !== copy.id || view.confirmedId === copy.id) return;
      invalidateDecision();
      if (presentation) presentation.remaining = 0;
      feedback("confirm", receipts.get(copy.id), copy);
      update({
        receiptOpen: false,
        confirmedId: copy.id,
        prompt: readyPrompt,
        message: "",
      });
    },
    addOne: (copy) =>
      withSave(() => {
        const source = receipts.get(copy.id);
        const ref = liveGeneration != null && source?.token !== batch?.token ? batch : source;
        return add(copy.card, !copy.printing_id, {
          force: true,
          duplicateOf: copy.id,
          ref,
          onAdded: () => feedback("plus", ref, copy),
        });
      }),
    retryCopy: () =>
      withSave(() => copyWriter.retry(), true, view.manual ? manualError : undefined),
    resolveDuplicate: (accept) =>
      withSave(async () => {
        const current = view.duplicate;
        if (!current) return;
        const finish = () => {
          if (accept && view.lastCopy) acceptCopy(view.lastCopy);
          update({
            duplicate: null,
            prompt: accept ? readyPrompt : "Повтор пропущен",
            ...(accept ? {} : { message: duplicateText(current.result) }),
          });
        };
        if (accept) {
          await add(current.card, current.artOnly, {
            id: current.id,
            duplicateOf: current.duplicateOf,
            force: true,
            onAdded: current.onAdded,
            ref: current.ref,
            onSettled: finish,
          });
        } else {
          feedback("skip", current.ref);
          finish();
        }
      }),
    edit(copy) {
      invalidateDecision();
      update({ editId: view.editId === copy.id ? null : copy.id, message: "" });
    },
    editPrinting: (copy, card) =>
      withSave(async () => {
        const updated = await api(await writePath("/api/copies/edit", receipts.get(copy.id)), {
          id: copy.id,
          printing_id: card.printing_id,
        });
        feedback("choose_printing", receipts.get(copy.id), card);
        updateCopy(updated);
        if (holding?.copyId === copy.id)
          holding = { ...captureState(card, false), copyId: copy.id };
        if (presentation) presentation.remaining = 0;
        update({
          receiptOpen: false,
          confirmedId: copy.id,
          prompt: readyPrompt,
          message: "",
        });
      }),
    subtract: (copy) => removeCopy(copy, "minus"),
    undo: (copy) => removeCopy(copy, "undo"),
    dispose() {
      globalThis.removeEventListener?.("pagehide", pageExit);
      alive = false;
      if (camera.phase !== "idle") void batch?.journal?.end(preview);
      initialRequest.abort();
      cancelFrames();
      camera.dispose();
    },
  };
}
