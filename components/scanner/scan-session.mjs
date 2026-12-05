import { api as requestApi } from "../../lib/client.mjs";
import { createCamera, visibleFrame } from "./camera.mjs";
import { createFrameSampler } from "./camera-frame.mjs";
import { createCopyWriter } from "./copy-write.mjs";

const reasons = {
  no_card: "Помести одну карту в рамку",
  card_cut_off: "Покажи все четыре угла карты",
  multiple_cards: "Оставь в кадре одну карту",
  visual_mismatch: "Измени угол карты, чтобы уточнить совпадение",
  no_confident_match: "Попробуй убрать блик",
};

export const initialScan = {
  phase: "idle",
  devices: [],
  device: "",
  language: "",
  duplicatePolicy: "all",
  status: null,
  owned: [],
  lastCopy: null,
  candidates: null,
  duplicate: null,
  settings: false,
  sections: false,
  manual: false,
  editId: null,
  saving: false,
  policySaving: false,
  retryCount: 0,
  prompt: "Помести одну карту в рамку",
  lamp: "Камера выключена",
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
    frameSampler = createFrameSampler,
    retryWait,
  } = {},
) {
  const handheld = matchMedia("(max-width: 800px), (max-height: 560px) and (pointer: coarse)");
  let view = initialScan;
  let alive = true;
  let timer;
  let request;
  let reader;
  let background;
  let holding;
  let emptyView;
  let evidence;
  let pending;
  let interruptedWrite = false;
  let blanks = 0;
  let decisionEpoch = 0;
  const copyWriter = createCopyWriter(
    (path, body) => api(path, body),
    (retryCount) => {
      if (retryCount) invalidateDecision();
      update({ retryCount, ...(retryCount && view.manual ? { manual: false } : {}) });
    },
    { active: () => alive, wait: retryWait },
  );

  function update(patch = {}) {
    if (!alive) return;
    view = { ...view, ...("message" in patch && { messageIsReceipt: false }), ...patch };
    render(view);
  }

  function cancelFrames() {
    clearTimeout(timer);
    request?.abort();
    request = null;
    background?.stop();
    background = null;
    reader = null;
    emptyView = null;
    evidence = null;
  }

  function invalidateDecision() {
    decisionEpoch++;
    evidence = null;
    background?.stop();
  }

  const camera = cameraFactory(
    video,
    (patch) => {
      if (patch.phase === "opening") {
        cancelFrames();
        update({ ...patch, cameraError: "", lamp: "Подключаем камеру" });
      } else update(patch);
    },
    {
      onOpen(generation, { switching, fallback, preferred }) {
        reader = frameSampler();
        if (
          !switching &&
          !interruptedWrite &&
          !copyWriter.busy &&
          !copyWriter.waiting &&
          !view.duplicate
        ) {
          holding = null;
          blanks = 0;
          pending = null;
        }
        interruptedWrite = false;
        update({
          lamp: "Камера включена",
          prompt: "Держи карту неподвижно",
          ...(preferred && fallback ? { message: "Подключилась доступная камера." } : {}),
        });
        void loop(generation);
      },
      onStop(error) {
        interruptedWrite ||= copyWriter.busy || copyWriter.waiting;
        cancelFrames();
        update({
          settings: false,
          sections: false,
          lamp: "Камера выключена",
          prompt: "Камера остановлена",
          cameraError: error || "",
        });
      },
    },
  );

  function recordCopy(copy) {
    update({ owned: [copy, ...view.owned.filter((item) => item.id !== copy.id)], lastCopy: copy });
  }

  function updateCopy(copy) {
    update({
      owned: view.owned.map((item) => (item.id === copy.id ? copy : item)),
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

  async function add(
    card,
    artOnly,
    { id = crypto.randomUUID(), duplicateOf, force = false, onAdded, onSettled } = {},
  ) {
    if (view.duplicate && view.duplicate.id !== id) {
      update({ message: "Сначала реши, добавлять ли повтор." });
      return;
    }
    return copyWriter.write(
      "/api/copies",
      id,
      {
        printing_id: card.printing_id,
        art_only: artOnly,
        request_id: id,
        check_duplicates: true,
        ...(duplicateOf ? { duplicate_of: duplicateOf } : {}),
        ...(force ? { allow_duplicate: true } : {}),
      },
      (result) => {
        if (result?.disposition === "confirm_duplicate") {
          invalidateDecision();
          update({
            duplicate: { id, card, artOnly, result, onAdded },
            prompt: "Реши, добавлять ли повтор",
          });
        } else if (result?.disposition === "skipped") {
          update({ prompt: "Повтор пропущен", message: duplicateText(result) });
        } else if (result) {
          onAdded?.(result);
          recordCopy(result);
          update({
            message: artOnly ? "Иллюстрация добавлена" : "Карта добавлена",
            messageIsReceipt: true,
          });
        }
        onSettled?.(result && (result.disposition || "added"));
      },
    );
  }

  async function withSave(task, allowPending = false) {
    if (view.saving || (!allowPending && copyWriter.waiting)) return;
    invalidateDecision();
    update({ saving: true, message: "" });
    try {
      return await task();
    } catch (error) {
      update({ message: error.message });
    } finally {
      update({ saving: false });
    }
  }

  async function loop(generation, buffered) {
    if (!alive || !camera.current(generation)) return;
    const available = () =>
      alive &&
      camera.current(generation) &&
      reader &&
      !view.manual &&
      !view.saving &&
      !view.duplicate &&
      !copyWriter.busy &&
      !copyWriter.waiting &&
      !view.editId &&
      !(handheld.matches && (view.settings || view.sections)) &&
      !document.activeElement?.closest?.("[data-scan-review]");
    let retry = 110;
    let controller;
    let prefetch;
    try {
      if (!available() || request || video.readyState < 2) return;
      controller = new AbortController();
      request = controller;
      const decision = decisionEpoch;
      const current = () => available() && decision === decisionEpoch;
      const source = () => visibleFrame(video, handheld.matches);
      const stableView = () => (holding?.printing && holding.view) || emptyView;
      const retained = buffered ? await buffered(stableView()) : null;
      if (!current()) return;
      const shot = retained || (await reader(video, source, current, stableView()));
      if (!shot || !current()) return;
      const started = performance.now();
      update({
        lamp: view.status?.model_state === "loading" ? "Прогрев распознавателя" : "Распознавание",
      });
      const language = view.language;
      prefetch = reader.prefetch(video, source, current);
      background = prefetch;
      const data = await api("/api/scan?language=" + encodeURIComponent(language), shot.blob, {
        signal: controller.signal,
      });
      if (!current()) return;
      const elapsed = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 }).format(
        (performance.now() - started) / 1000,
      );
      if (view.status?.model_state === "loading")
        update({ status: { ...view.status, model_state: "ready" } });
      const closeHint =
        data.capture_hint === "card_too_small" ? "Поднеси карту ближе, чтобы был виден номер" : "";
      let card = data.candidates?.[0];
      let status = data.status;
      const mark =
        status === "art" && data.print_evidence
          ? data.candidates.find(
              (item) =>
                item.printing_id === data.print_evidence && item.painting_id === card?.painting_id,
            )
          : null;
      if (
        mark &&
        evidence?.printing === mark.printing_id &&
        evidence.artwork === mark.painting_id &&
        evidence.camera === generation &&
        evidence.language === language &&
        evidence.decision === decision
      ) {
        card = mark;
        status = "exact";
      }
      evidence = mark
        ? {
            printing: mark.printing_id,
            artwork: mark.painting_id,
            camera: generation,
            language,
            decision,
          }
        : null;
      emptyView = null;
      if (status === "unknown" || !card) {
        if (data.reason === "no_card") {
          if (++blanks >= 2) {
            // A changed patch wakes the sampler immediately. A quiet desk is
            // still submitted periodically in case a low-contrast card slipped in.
            emptyView = { pixels: shot.pixels, until: performance.now() + 900 };
            holding = null;
            pending = null;
            discardCandidates();
          }
        } else blanks = 0;
        update({
          prompt: closeHint || reasons[data.reason] || "Попробуй снова или найди карту по номеру",
        });
      } else {
        blanks = 0;
        const identity = captureState(card, status !== "exact");
        if (status === "exact" || status === "art") {
          if (view.candidates) update({ candidates: null });
          if (sameCapture(holding, identity)) {
            const copyId = holding.copyId;
            if (identity.printing && !holding.printing && copyId) {
              await copyWriter.write(
                "/api/copies/resolve-scan",
                `resolve:${copyId}`,
                { id: copyId, printing_id: identity.printing },
                (copy) => {
                  if (copy?.id) updateCopy(copy);
                  if (holding?.copyId === copyId && copy?.printing_id === identity.printing) {
                    holding = { ...identity, copyId };
                    if (camera.current(generation))
                      update({
                        message: "Издание уточнено",
                        messageIsReceipt: true,
                        prompt: "Можно поднести следующую карту",
                      });
                  }
                },
              );
              if (!current()) return;
            } else if (identity.printing) holding = { ...identity, copyId };
            else if (!holding.printing && copyId)
              update({ prompt: closeHint || "Для уточнения издания покажи номер на карте" });
          } else {
            const key = identity.printing || identity.artwork;
            if (pending?.key !== key) pending = { key, id: crypto.randomUUID() };
            const operation = pending;
            await add(card, status === "art", {
              id: operation.id,
              onAdded: (copy) => {
                identity.copyId = copy.id;
              },
              onSettled: (result) => {
                if (pending === operation) pending = null;
                holding = identity;
                if (result === "added" && camera.current(generation))
                  update({
                    prompt: identity.printing
                      ? "Можно поднести следующую карту"
                      : closeHint || "Для уточнения издания покажи номер на карте",
                  });
              },
            });
            if (!camera.current(generation)) return;
          }
          if (status === "exact" && holding?.printing === identity.printing) {
            holding.view = { pixels: shot.pixels, until: performance.now() + 650 };
          }
        } else {
          update({
            prompt: closeHint || "Покажи карту чётче или выбери вариант",
            ...(view.candidates?.candidates?.[0]?.printing_id !== card.printing_id
              ? { candidates: data }
              : {}),
          });
        }
      }
      update({ lamp: `Ответ за ${elapsed} с` });
    } catch (error) {
      if (!alive || !camera.current(generation) || controller?.signal.aborted) return;
      evidence = null;
      if (error.status === 429) {
        retry = 350;
        update({ lamp: "Сканер занят", prompt: "Подожди ответа на предыдущий кадр" });
      } else {
        camera.stop(error.message);
      }
    } finally {
      if (request === controller) request = null;
      if (background === prefetch) background = null;
      if (alive && camera.current(generation)) {
        const next = retry === 110 ? prefetch?.finish() : null;
        if (!next) prefetch?.stop();
        timer = setTimeout(() => loop(generation, next), next ? 0 : retry);
      } else prefetch?.stop();
    }
  }

  function openManual(value) {
    if (value && (view.duplicate || copyWriter.waiting)) {
      update({
        message: view.duplicate
          ? "Сначала реши, добавлять ли повтор."
          : "Сначала повтори сохранение.",
      });
      return;
    }
    invalidateDecision();
    update({
      manual: value,
      ...(value ? { candidates: null, settings: false, sections: false } : {}),
    });
  }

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
        lastCopy: owned[0] || null,
        language: status.scan_language || "",
        duplicatePolicy: status.duplicate_policy || "all",
      });
    })
    .catch((error) => {
      if (!initialRequest.signal.aborted) update({ message: error.message });
    });

  return {
    toggleCamera: () => (camera.phase === "idle" ? camera.open() : camera.stop()),
    switchCamera: camera.switchTo,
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
      camera.stop();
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
    manualPick: (card) =>
      withSave(async () => {
        if (!view.manual) return;
        await add(card, false, {
          onSettled: () => {
            holding = captureState(card, false);
            openManual(false);
          },
        });
      }),
    retake() {
      invalidateDecision();
      update({ candidates: null, prompt: "Покажи карту ещё раз" });
    },
    chooseCandidate: (data, card, artOnly) =>
      withSave(async () => {
        if (view.candidates !== data) return;
        const identity = captureState(card, artOnly);
        await add(card, artOnly, {
          onAdded: (copy) => {
            identity.copyId = copy.id;
          },
          onSettled: (result) => {
            holding = identity;
            discardCandidates();
            if (result === "added") update({ prompt: "Можно поднести следующую карту" });
          },
        });
      }),
    addOne: (copy) =>
      withSave(() => add(copy.card, !copy.printing_id, { force: true, duplicateOf: copy.id })),
    retryCopy: () => withSave(() => copyWriter.retry(), true),
    resolveDuplicate: (accept) =>
      withSave(async () => {
        const current = view.duplicate;
        if (!current) return;
        const finish = () =>
          update({
            duplicate: null,
            prompt: accept ? "Можно поднести следующую карту" : "Повтор пропущен",
            ...(accept ? {} : { message: duplicateText(current.result) }),
          });
        if (accept) {
          await add(current.card, current.artOnly, {
            id: current.id,
            force: true,
            onAdded: current.onAdded,
            onSettled: finish,
          });
        } else finish();
      }),
    edit(copy) {
      invalidateDecision();
      update({ editId: view.editId === copy.id ? null : copy.id, message: "" });
    },
    editPrinting: (copy, card) =>
      withSave(async () => {
        const updated = await api("/api/copies/edit", {
          id: copy.id,
          printing_id: card.printing_id,
        });
        updateCopy(updated);
        update({ message: "Издание уточнено" });
      }),
    undo: (copy) =>
      withSave(async () => {
        await api("/api/copies/remove", { id: copy.id });
        const owned = view.owned.filter((item) => item.id !== copy.id);
        update({ owned, lastCopy: owned[0] || null, editId: null, message: "Экземпляр удалён" });
      }, true),
    dispose() {
      alive = false;
      initialRequest.abort();
      cancelFrames();
      camera.dispose();
    },
  };
}
