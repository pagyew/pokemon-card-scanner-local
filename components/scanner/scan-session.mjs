import { api as requestApi } from "../../lib/client.mjs";
import { createCamera, visibleFrame } from "./camera.mjs";
import { createFrameSampler } from "./camera-frame.mjs";
import { createCardPresenceProbe } from "./card-presence.mjs";
import { startJournal } from "./scan-journal.mjs";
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
  receiptOpen: false,
  confirmedId: null,
  journalError: false,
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
    presenceFactory = createCardPresenceProbe,
    journalFactory = startJournal,
    retryWait,
  } = {},
) {
  const handheld = matchMedia("(max-width: 800px), (max-height: 560px) and (pointer: coarse)");
  let view = initialScan;
  let alive = true;
  let timer;
  let request;
  let reader;
  let presence;
  let presentation;
  let journal;
  let observation;
  let preview;
  let shutter = false;
  const receipts = new Map();
  const readyPrompt = "Готов к следующей карте";
  function watch() {
    return presence.sample(
      video,
      visibleFrame(video, handheld.matches),
      video.getVideoPlaybackQuality?.().totalVideoFrames || video.currentTime,
    );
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
  let evidence;
  let pending;
  let interruptedWrite = false;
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
    shutter = false;
    presence = null;
    presentation = null;
    reader = null;
    evidence = null;
  }

  function invalidateDecision() {
    decisionEpoch++;
    evidence = null;
    if (view.prompt === "Распознаю карту") update({ prompt: readyPrompt });
  }

  const camera = cameraFactory(
    video,
    (patch) => {
      if (patch.phase === "opening") {
        cancelFrames();
        update({ ...patch, cameraError: "", prompt: "Подключаем камеру" });
      } else update(patch);
    },
    {
      onOpen(generation, { switching, fallback, preferred }) {
        reader = frameSampler();
        presence = presenceFactory();
        if (!switching || !journal) {
          void journal?.end(preview);
          preview = { empty: 0, settling: 0, presentations: 0 };
          journal = journalFactory(api, "stack", () => update({ journalError: true }));
        }
        if (
          !switching &&
          !interruptedWrite &&
          !copyWriter.busy &&
          !copyWriter.waiting &&
          !view.duplicate
        ) {
          holding = null;
          pending = null;
        }
        interruptedWrite = false;
        update({
          prompt: "Готов к сканированию",
          receiptOpen: false,
          journalError: false,
          message: "",
          ...(preferred && fallback ? { message: "Подключилась доступная камера." } : {}),
        });
        void loop(generation);
      },
      onStop(error) {
        interruptedWrite ||= copyWriter.busy || copyWriter.waiting;
        cancelFrames();
        const finished = journal?.end(preview);
        if (finished)
          void finished.then((result) => {
            if (result?.session && camera.phase === "idle")
              update({ completedSession: result.session.id });
          });
        journal = null;
        update({
          settings: false,
          sections: false,
          prompt: "Камера остановлена",
          cameraError: error || "",
        });
      },
    },
  );

  function recordCopy(copy, ref) {
    if (ref) receipts.set(copy.id, ref);
    update({
      owned: [copy, ...view.owned.filter((item) => item.id !== copy.id)],
      lastCopy: copy,
      receiptOpen: true,
      confirmedId: null,
    });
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
    { id = crypto.randomUUID(), duplicateOf, force = false, onAdded, onSettled, ref = null } = {},
  ) {
    if (view.duplicate && view.duplicate.id !== id) {
      update({ message: "Сначала реши, добавлять ли повтор." });
      return;
    }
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
      (result) => {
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

  async function loop(generation) {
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
    try {
      if (!available() || request || video.readyState < 2) return;
      const seen = watch();
      if (!seen) return;
      const manualFrame = shutter;
      if (seen.state === "empty" && !manualFrame) {
        preview.empty++;
        if (presentation) {
          presentation = null;
          holding = null;
          pending = null;
          evidence = null;
          discardCandidates();
          update({ prompt: readyPrompt });
        }
        return;
      }
      if ((!seen.card || seen.state !== "present") && !manualFrame) {
        preview.settling++;
        return;
      }
      if (presentation?.epoch !== seen.epoch) {
        if (presentation) {
          if (!holding?.printing) holding = null;
          pending = null;
          evidence = null;
          discardCandidates();
        }
        presentation = { epoch: seen.epoch, remaining: 1, busy: 0 };
        if (seen.card && seen.state === "present") preview.presentations++;
      }
      if (!presentation.remaining && !manualFrame) return;
      controller = new AbortController();
      request = controller;
      const decision = decisionEpoch;
      const current = () => available() && decision === decisionEpoch;
      const source = () => visibleFrame(video, handheld.matches);
      const shot = await reader(video, source, current);
      if (!shot || !current()) return;
      const latest = watch();
      if (
        !manualFrame &&
        (!latest?.card || latest.epoch !== seen.epoch || latest.state !== "present")
      )
        return;
      shutter = false;
      presentation.remaining = Math.max(0, presentation.remaining - 1);
      if (view.prompt !== "Распознаю карту") update({ prompt: "Распознаю карту", message: "" });
      const language = view.language;
      const owner = journal;
      const url = await writePath("/api/scan?language=" + encodeURIComponent(language), {
        journal: owner,
      });
      if (!current()) return;
      const data = await api(url, shot.blob, { signal: controller.signal });
      if (!current()) return;
      observation = { journal: owner, event: data.scan_event_id };
      const ref = observation;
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
      // Only a second independent read with concrete printed evidence can
      // promote artwork to an edition. A held card otherwise remains quiet.
      if (status === "art" && mark && !presentation.corroborated) {
        presentation.corroborated = true;
        presentation.remaining = 1;
      }
      if (status === "unknown" || !card) {
        discardCandidates();
        update({
          prompt: closeHint || reasons[data.reason] || "Попробуй снова или найди карту по номеру",
        });
      } else {
        const identity = captureState(card, status !== "exact");
        if (status === "exact" || status === "art") {
          if (view.candidates) update({ candidates: null });
          if (sameCapture(holding, identity)) {
            const copyId = holding.copyId;
            if (identity.printing && !holding.printing && copyId) {
              await copyWriter.write(
                await writePath("/api/copies/resolve-scan", ref),
                `resolve:${copyId}`,
                { id: copyId, printing_id: identity.printing },
                (copy) => {
                  if (copy?.id) {
                    receipts.set(copy.id, ref);
                    updateCopy(copy);
                  }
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
            } else if (identity.printing) {
              holding = { ...identity, copyId };
              update({ prompt: readyPrompt });
            } else if (!holding.printing && copyId) update({ prompt: readyPrompt });
          } else {
            const key = identity.printing || identity.artwork;
            if (pending?.key !== key) pending = { key, id: crypto.randomUUID() };
            const operation = pending;
            await add(card, status === "art", {
              id: operation.id,
              ref,
              onAdded: (copy) => {
                identity.copyId = copy.id;
              },
              onSettled: (result) => {
                if (pending === operation) pending = null;
                holding = identity;
                if (result === "added" && camera.current(generation))
                  update({
                    prompt: identity.printing ? readyPrompt : readyPrompt,
                  });
              },
            });
            if (!camera.current(generation)) return;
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
    } catch (error) {
      if (!alive || !camera.current(generation) || controller?.signal.aborted) return;
      evidence = null;
      if (error.status === 429) {
        if (presentation && ++presentation.busy <= 2) {
          presentation.remaining = 1;
          retry = 400 * presentation.busy;
        } else update({ prompt: "Не удалось получить ответ. Можно переснять карту." });
      } else {
        camera.stop(error.message);
      }
    } finally {
      if (request === controller) request = null;
      if (alive && camera.current(generation)) timer = setTimeout(() => loop(generation), retry);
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

  function removeCopy(copy, kind) {
    return withSave(async () => {
      await api(await writePath("/api/copies/remove", receipts.get(copy.id)), { id: copy.id });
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
        lastCopy: sibling || owned[0] || null,
        editId: null,
        receiptOpen: Boolean(sibling),
        confirmedId: null,
        message: "",
        prompt: readyPrompt,
      });
    }, true);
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
    captureFrame() {
      if (camera.phase !== "live" || request || view.duplicate || view.saving) return;
      discardCandidates();
      shutter = true;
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
          ref: journal ? { journal } : null,
          onSettled: () => {
            holding = captureState(card, false);
            openManual(false);
          },
        });
      }),
    retake() {
      invalidateDecision();
      feedback("skip", observation);
      if (presentation) {
        presentation.remaining = 1;
        presentation.busy = 0;
      }
      update({ candidates: null, prompt: "Покажи карту ещё раз" });
    },
    chooseCandidate: (data, card, artOnly) =>
      withSave(async () => {
        if (view.candidates !== data) return;
        const identity = captureState(card, artOnly);
        const ref = observation;
        await add(card, artOnly, {
          ref,
          onAdded: (copy) => {
            identity.copyId = copy.id;
            if (!artOnly) feedback("choose_printing", ref, card);
          },
          onSettled: (result) => {
            holding = identity;
            discardCandidates();
            if (result === "added") update({ prompt: "Можно поднести следующую карту" });
          },
        });
      }),
    confirm(copy) {
      if (view.saving || view.lastCopy?.id !== copy.id || view.confirmedId === copy.id) return;
      invalidateDecision();
      if (presentation) presentation.remaining = 0;
      feedback("confirm", receipts.get(copy.id), copy);
      update({ receiptOpen: false, confirmedId: copy.id, prompt: readyPrompt, message: "" });
    },
    addOne: (copy) =>
      withSave(() => {
        const ref = receipts.get(copy.id);
        return add(copy.card, !copy.printing_id, {
          force: true,
          duplicateOf: copy.id,
          ref,
          onAdded: () => feedback("plus", ref, copy),
        });
      }),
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
        update({ receiptOpen: false, confirmedId: copy.id, prompt: readyPrompt, message: "" });
      }),
    subtract: (copy) => removeCopy(copy, "minus"),
    undo: (copy) => removeCopy(copy, "undo"),
    dispose() {
      globalThis.removeEventListener?.("pagehide", pageExit);
      alive = false;
      void journal?.end(preview);
      initialRequest.abort();
      cancelFrames();
      camera.dispose();
    },
  };
}
