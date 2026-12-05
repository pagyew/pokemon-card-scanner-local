import {
  api,
  post,
  el,
  action,
  cardImage,
  langName,
  searchBox,
  showDialog,
  notify,
} from "./common.js";
import { printingChoices } from "./collection.js";

const reasons = {
  no_card: "Помести одну карту в рамку",
  card_cut_off: "Покажи все четыре угла карты",
  multiple_cards: "Оставь в кадре одну карту",
  visual_mismatch: "Совпадение слабое. Измени угол карты.",
  no_confident_match: "Арт пока не узнан. Попробуй убрать блик.",
};
const copiesURL = "/api/copies";
const scanIdentity = (card, artOnly) => ({
  artwork: card.painting_id || card.printing_id,
  printing: artOnly ? null : card.printing_id,
});
const sameScan = (previous, next) =>
  previous && previous.artwork === next.artwork &&
  (!previous.printing || !next.printing || previous.printing === next.printing);

export function renderScanner(main, status, owned) {
  if (!document.getElementById("scan-styles"))
    document.head.append(el("link", {
      id: "scan-styles",
      rel: "stylesheet",
      href: new URL("./scan.css", import.meta.url),
    }));
  const media = navigator.mediaDevices;
  const immersive = matchMedia("(max-width: 800px), (max-height: 560px) and (pointer: coarse)");
  let stream = null,
    active = true,
    busy = false,
    frameTimer,
    cameraEpoch = 0,
    openingCamera = false,
    chosenCamera = "";
  let lastCopy = owned[0],
    holding = null,
    previousEvidence = null,
    blanks = 0,
    pending = null,
    review = false,
    reviewedData = null,
    reviewSaving = false,
    decisionEpoch = 0,
    duplicatePrompt = null,
    openEditions = null,
    lastBits = null;
  const video = el("video", {
    autoplay: true,
    playsinline: true,
    muted: true,
    hidden: true,
  });
  const sample = el(
    "div",
    { class: "sample-art", "aria-hidden": "true" },
    el("div", { class: "camera-symbol" }, "＋"),
  );
  if (status.catalog) {
    const art = el("img", {
      src: "/api/catalog/image?printing_id=english%2Fbase-set%2F58",
      alt: "",
    });
    art.addEventListener("load", () => {
      sample.replaceChildren(art);
    }, {
      once: true,
    });
  }
  const lamp = el("span", { class: "frame-top" }, "Камера выключена");
  const prompt = el("span", { role: "status" }, "Помести одну карту в рамку");
  const last = el("div", { class: "panel panel-header scan-latest" });
  const choices = el("div", {
    class: "panel scan-review",
    hidden: true,
    "aria-live": "polite",
  });
  const duplicatePanel = el("section", {
    class: "panel stack scan-review",
    hidden: true,
    "aria-live": "polite",
  });
  const history = el("div", { class: "panel panel-header" });
  const lang = el(
    "select",
    { "aria-label": "Язык сканирования" },
    ...[
      ["", "Все три языка"],
      ["en", "Английский"],
      ["ja", "Японский"],
      ["zh-Hans", "Китайский (упр.)"],
    ].map(([value, label]) => el("option", { value }, label)),
  );
  const duplicateSelect = el(
    "select",
    {},
    el("option", { value: "all" }, "Добавлять каждый экземпляр"),
    el("option", { value: "ask" }, "Спрашивать перед добавлением"),
    el("option", { value: "skip" }, "Пропускать повторы"),
  );
  duplicateSelect.value = status.duplicate_policy || "all";
  duplicateSelect.addEventListener("change", async () => {
    const previous = status.duplicate_policy || "all";
    const chosen = duplicateSelect.value;
    duplicateSelect.disabled = true;
    try {
      await post("/api/preferences", { duplicate_policy: chosen });
      status.duplicate_policy = chosen;
    } catch (error) {
      duplicateSelect.value = previous;
      notify(error.message);
    } finally {
      duplicateSelect.disabled = false;
    }
  });
  const quickAdd = action("+1", () => {
    const current = copyForQuickAdd();
    if (current) return addOne(current);
  }, "scan-quick-add ghost");
  quickAdd.hidden = true;
  const frame = el(
    "div",
    { class: "scan-frame" },
    video,
    el("div", { class: "viewfinder" }),
    sample,
  );
  const hud = el(
    "div",
    { class: "scan-hud" },
    el("div", { class: "scan-messages" },
      lamp, el("div", { class: "frame-bottom" }, prompt)),
    quickAdd,
  );
  function copyForQuickAdd() {
    if (!stream || review || duplicatePrompt || !lastCopy ||
        !holding?.fromCamera || openEditions === lastCopy.id) return null;
    const current = scanIdentity(lastCopy.card, !lastCopy.printing_id);
    if (current.artwork !== holding.artwork ||
        (current.printing && current.printing !== holding.printing)) return null;
    return lastCopy;
  }
  function updateQuickAdd() {
    const current = copyForQuickAdd();
    quickAdd.hidden = !current;
    hud.classList.toggle("has-quick-add", Boolean(current));
    if (current) {
      const { name, number } = current.card;
      quickAdd.setAttribute(
        "aria-label",
        `Добавить ещё один экземпляр: ${name} · ${current.printing_id ? number : "иллюстрация"}`,
      );
    }
  }
  function addOne(current) {
    return add(current.card, !current.printing_id, {
      allowDuplicate: true,
      duplicateOf: current.id,
    });
  }
  function releaseCamera() {
    ++cameraEpoch;
    clearTimeout(frameTimer);
    const previous = stream;
    stream = null;
    video.srcObject = null;
    previous?.getTracks().forEach((track) => track.stop());
  }
  function stop() {
    releaseCamera();
    openingCamera = false;
    camera.disabled = false;
    deviceSelect.disabled = false;
    main.classList.remove("scan-camera-open");
    setSettings(false);
    sections.open = false;
    video.hidden = true;
    sample.hidden = false;
    lamp.textContent = "Камера выключена";
    camera.textContent = "Включить камеру";
    updateQuickAdd();
  }
  function showLatest() {
    last.classList.toggle("scan-no-latest", !lastCopy);
    last.replaceChildren(el("h2", {}, "Последняя карта"));
    updateQuickAdd();
    if (!lastCopy) {
      last.append(
        el(
          "p",
          { class: "muted" },
          "Здесь появится карта, которую ты добавишь.",
        ),
      );
      return;
    }
    const current = lastCopy,
      card = current.card;
    const copiesOfCard = owned.filter((copy) => current.printing_id
      ? copy.printing_id === current.printing_id
      : !copy.printing_id &&
        scanIdentity(copy.card, true).artwork === scanIdentity(card, true).artwork).length;
    last.append(
      el(
        "div",
        { class: "latest" },
        cardImage(card),
        el(
          "div",
          {},
          el("strong", {}, card.name),
          el(
            "small",
            {},
            current.printing_id
              ? langName(current.language) + " · " + card.number
              : "Иллюстрация · выпуск уточняется",
          ),
          el(
            "small",
            { class: "mini" },
            current.printing_id
              ? `${copiesOfCard} экз. этого издания`
              : `${copiesOfCard} экз. без уточнённого издания`,
          ),
        ),
      ),
    );
    if (current.address)
      last.append(el("p", { class: "mini" }, current.address));
    const editions = el("div", { class: "stack" });
    const showEditions = () => {
      openEditions = current.id;
      updateQuickAdd();
      editions.replaceChildren(
        el("h3", {}, "Выбери издание"),
        printingChoices({
          painting: card.painting_id,
          language: lang.value,
          skip: current.printing_id,
          onPick: async (chosen) => {
            const updated = await post("/api/copies/edit", {
              id: current.id,
              printing_id: chosen.printing_id,
            });
            if (!active) return;
            owned = owned.map((copy) => copy.id === current.id ? updated : copy);
            if (lastCopy?.id === current.id) {
              openEditions = null;
              lastCopy = updated;
              showLatest();
            }
            showHistory();
            notify("Издание уточнено.");
          },
        }),
      );
    };
    last.append(
      el(
        "div",
        { class: "btns" },
        card.painting_id && current.printing_id
          ? action(
            openEditions === current.id ? "Скрыть издания" : "Уточнить издание",
            () => {
              openEditions = openEditions === current.id ? null : current.id;
              showLatest();
            },
            "ghost",
          )
          : null,
        action(
          "Ещё одна · +1",
          () => addOne(current),
          "ghost",
        ),
        action(
          "Отменить",
          async () => {
            await post("/api/copies/remove", { id: current.id });
            owned = owned.filter((c) => c.id !== current.id);
            lastCopy = owned[0];
            showLatest();
            showHistory();
            notify("Экземпляр удалён.");
          },
          "ghost",
        ),
      ),
    );
    if (card.painting_id) {
      last.append(editions);
      if (!current.printing_id || openEditions === current.id) showEditions();
    }
  }
  function showHistory() {
    const count = new Set(owned.map((c) => c.painting_id)).size;
    history.replaceChildren(
      el("h2", {}, "В коллекции"),
      el(
        "div",
        { class: "counts" },
        el(
          "div",
          {},
          el("b", {}, String(owned.length)),
          " ",
          el("span", {}, "экз."),
        ),
        el(
          "div",
          {},
          el("b", {}, String(count)),
          " ",
          el("span", {}, "иллюстр."),
        ),
      ),
      el("a", { href: "#collection" }, "Открыть коллекцию →"),
    );
  }
  function duplicateMessage(result) {
    const what = result.match === "art" ? "этой иллюстрации" : "этого издания";
    return `Уже есть ${result.duplicate_count} экз. ${what}.`;
  }
  function showDuplicate(card, artOnly, requestId, result) {
    const question = { requestId };
    duplicatePrompt = question;
    updateQuickAdd();
    duplicatePanel.hidden = false;
    function finish(message) {
      if (duplicatePrompt !== question) return;
      duplicatePrompt = null;
      duplicatePanel.hidden = true;
      duplicatePanel.replaceChildren();
      const identity = scanIdentity(card, artOnly);
      if (!sameScan(holding, identity)) holding = identity;
      prompt.textContent = message;
      updateQuickAdd();
    }
    const skip = action("Пропустить", () => {
      finish("Повтор пропущен");
      notify(`Повтор пропущен. ${duplicateMessage(result)}`);
    }, "ghost");
    const confirm = action("Добавить экземпляр", async () => {
      if (duplicatePrompt !== question) return;
      skip.disabled = true;
      try {
        await add(card, artOnly, { requestId, allowDuplicate: true });
        finish("Можно поднести следующую карту");
      } finally {
        skip.disabled = false;
      }
    }, "primary");
    duplicatePanel.replaceChildren(
      el("h2", {}, "Добавить повтор?"),
      el("p", {}, card.name, " · ", duplicateMessage(result)),
      el("div", { class: "btns" }, confirm, skip),
    );
    prompt.textContent = "Реши, добавлять ли повтор";
  }
  async function add(card, artOnly, {
    requestId = crypto.randomUUID(),
    allowDuplicate = false,
    duplicateOf,
    onAdded,
  } = {}) {
    if (duplicatePrompt && duplicatePrompt.requestId !== requestId) {
      notify("Сначала реши, добавлять ли повтор.");
      return;
    }
    const item = await post(copiesURL, {
      printing_id: card.printing_id,
      art_only: artOnly,
      request_id: requestId,
      check_duplicates: true,
      ...(allowDuplicate ? { allow_duplicate: true } : {}),
      ...(duplicateOf ? { duplicate_of: duplicateOf } : {}),
    });
    if (!item || !active) return;
    if (item.disposition === "confirm_duplicate") {
      showDuplicate(card, artOnly, requestId, item);
      return item.disposition;
    }
    if (item.disposition === "skipped") {
      prompt.textContent = "Повтор пропущен";
      notify(`Повтор пропущен. ${duplicateMessage(item)}`);
      return item.disposition;
    }
    if (!owned.some((c) => c.id === item.id)) owned = [item, ...owned];
    lastCopy = item;
    onAdded?.(item);
    showLatest();
    showHistory();
    notify(
      artOnly
        ? "Иллюстрация добавлена. Выпуск можно уточнить позже."
        : "Карта добавлена.",
    );
    return "added";
  }
  function dismissCandidates() {
    reviewedData = null;
    choices.hidden = true;
    choices.replaceChildren();
    ++decisionEpoch;
    updateQuickAdd();
  }
  function candidates(data) {
    reviewedData = data;
    updateQuickAdd();
    choices.hidden = false;
    const dismiss = dismissCandidates;
    const best = data.candidates[0];
    const plausible = data.candidates.filter((card) =>
      card === best ||
      typeof card.similarity !== "number" ||
      typeof best.similarity !== "number" ||
      best.similarity - card.similarity < 0.06
    );
    const painting = best.painting_id;
    const sameArt = painting && plausible.every((card) => card.painting_id === painting);
    async function choose(card, artOnly) {
      if (reviewSaving || reviewedData !== data) return;
      reviewSaving = true;
      ++decisionEpoch;
      const selected = { ...scanIdentity(card, artOnly), fromCamera: true };
      try {
        const outcome = await add(card, artOnly, { onAdded: copy => { selected.copyId = copy.id; } });
        holding = selected;
        dismiss();
        if (outcome === "added") prompt.textContent = "Можно поднести следующую карту";
      } finally {
        reviewSaving = false;
      }
    }
    if (sameArt) {
      choices.replaceChildren(
        el("h2", {}, "Выбери издание"),
        printingChoices({
          painting,
          language: lang.value,
          leads: data.candidates,
          onPick: (card) => choose(card, false),
        }),
        el(
          "div",
          { class: "btns" },
          action("Сохранить только иллюстрацию", () => choose(best, true), "ghost"),
          action("Переснять", retake, "ghost"),
        ),
      );
      return;
    }
    const matchingLanguage = (card) =>
      !lang.value || card.language?.toLowerCase() === lang.value.toLowerCase();
    const distinctArts = new Map();
    for (const card of data.candidates.filter(matchingLanguage)) {
      const key = card.painting_id || card.printing_id;
      if (!distinctArts.has(key)) distinctArts.set(key, card);
    }
    if (!distinctArts.size) {
      dismiss();
      prompt.textContent = "Покажи карту выбранного языка";
      return;
    }
    choices.replaceChildren(
      el("h2", {}, "Какая это иллюстрация?"),
      el("p", { class: "muted" }, "Издание можно выбрать после иллюстрации."),
      ...[...distinctArts.values()].slice(0, 3).map((c) => {
        const b = action(
          "",
          () => choose(c, Boolean(c.painting_id)),
          "result-button latest",
        );
        b.append(
          cardImage(c),
          el(
            "span",
            {},
            el("strong", {}, c.name),
            c.painting_id ? null : el(
              "small",
              {},
              langName(c.language) + " · " + c.set_name + " " + c.number,
            ),
          ),
        );
        return b;
      }),
      el(
        "div",
        { class: "btns" },
        action("Переснять", retake, "ghost"),
        action(
          "Поиск",
          () => {
            dismiss();
            manual();
          },
          "ghost",
        ),
      ),
    );
    function retake() {
      dismiss();
      prompt.textContent = "Покажи карту ещё раз";
    }
  }
  lang.value = status.scan_language || "";
  lang.addEventListener("change", () => {
    post("/api/preferences", { scan_language: lang.value }).catch((error) => notify(error.message));
    showLatest();
    if (reviewedData) candidates(reviewedData);
  });
  function manual() {
    if (duplicatePrompt) {
      notify("Сначала реши, добавлять ли повтор.");
      return;
    }
    ++decisionEpoch;
    review = true;
    reviewedData = null;
    updateQuickAdd();
    choices.hidden = true;
    const dialog = showDialog(
      "Добавить из каталога",
      searchBox(async (c) => {
        await add(c, false);
        holding = scanIdentity(c, false);
        document.querySelector("#modal").close();
      }),
    );
    dialog.addEventListener("close", () => {
      review = false;
      updateQuickAdd();
    }, { once: true });
  }
  const deviceSelect = el("select", {});
  const deviceField = el("label", { class: "scan-setting", hidden: true },
    el("span", {}, "Камера"), deviceSelect);
  const settings = el("div", { id: "scan-settings", class: "scan-settings" },
    deviceField,
    el("label", { class: "scan-setting" }, el("span", {}, "Язык сканирования"), lang),
    el("label", { class: "scan-setting" }, el("span", {}, "Повторные карты"), duplicateSelect),
  );
  const settingsToggle = action("Настройки", () => {
    setSettings(settingsToggle.getAttribute("aria-expanded") !== "true");
    if (settingsToggle.getAttribute("aria-expanded") === "true") sections.open = false;
  }, "scan-settings-toggle ghost");
  settingsToggle.setAttribute("title", "Настройки сканера");
  settingsToggle.setAttribute("aria-label", "Настройки");
  settingsToggle.setAttribute("aria-controls", "scan-settings");
  settingsToggle.setAttribute("aria-expanded", "false");
  const sectionLinks = el("div", { class: "scan-section-links" },
    el("a", { href: "#collection" }, "Коллекция"),
    status.features?.pokedex ? el("a", { href: "#pokedex" }, "Покедекс") : null,
    status.features?.binder ? el("a", { href: "#binder" }, "Альбомы") : null,
  );
  const sections = el("details", { class: "scan-sections" },
    el("summary", { "aria-label": "Разделы", title: "Разделы" },
      el("span", { class: "scan-sections-label" }, "Разделы")), sectionLinks);
  sections.addEventListener("toggle", () => {
    if (sections.open) setSettings(false);
  });
  function setSettings(open) {
    settingsToggle.setAttribute("aria-expanded", String(open));
    settings.classList.toggle("scan-settings-open", open);
  }
  function overlayOpen() {
    return immersive.matches && (sections.open || settings.classList.contains("scan-settings-open"));
  }
  function dismissCameraOverlay(event) {
    if (event.key !== "Escape" || (!stream && !openingCamera) ||
        document.querySelector("dialog[open]")) return;
    if (sections.open) {
      sections.open = false;
      sections.querySelector("summary").focus();
    } else if (settings.classList.contains("scan-settings-open")) {
      setSettings(false);
      settingsToggle.focus();
    } else {
      turnOff();
      camera.focus();
    }
    event.preventDefault();
  }
  document.addEventListener("keydown", dismissCameraOverlay);
  async function refreshCameras() {
    if (!media?.enumerateDevices) return;
    const generation = cameraEpoch;
    try {
      const devices = (await media.enumerateDevices()).filter(
        (device) => device.kind === "videoinput" && device.deviceId,
      );
      if (!active || generation !== cameraEpoch) return;
      deviceSelect.replaceChildren(el("option", { value: "" }, "Автовыбор"),
        ...devices.map((device, index) => el(
          "option", { value: device.deviceId }, device.label || `Камера ${index + 1}`,
        )),
      );
      deviceSelect.value = devices.some((device) => device.deviceId === chosenCamera)
        ? chosenCamera : "";
      deviceField.hidden = !devices.length;
    } catch {
      // Some browsers expose getUserMedia but restrict enumeration.
    }
  }
  async function getCamera(deviceId, generation) {
    const size = { width: { ideal: 1600 }, height: { ideal: 1200 } };
    const preferred = deviceId ? { deviceId: { exact: deviceId } } :
      { facingMode: { ideal: "environment" } };
    try {
      return { source: await media.getUserMedia({
        video: { ...size, ...preferred }, audio: false,
      }), fallback: false };
    } catch (error) {
      if (!active || generation !== cameraEpoch ||
          !["OverconstrainedError", "ConstraintNotSatisfiedError", "NotFoundError",
        "DevicesNotFoundError", "TypeError"].includes(error.name)) throw error;
      return { source: await media.getUserMedia({ video: true, audio: false }), fallback: true };
    }
  }
  function turnOff() {
    previousEvidence = null;
    stop();
    prompt.textContent = "Камера остановлена";
  }
  async function openCamera(deviceId, switching = false) {
    if (!media?.getUserMedia) {
      prompt.textContent = "Камере нужен доверенный HTTPS. Открой подключение телефона.";
      return;
    }
    const restoreDeviceFocus = document.activeElement === deviceSelect;
    releaseCamera();
    const generation = cameraEpoch;
    openingCamera = true;
    deviceSelect.disabled = true;
    camera.textContent = switching ? "Остановить" : "Отменить запуск";
    lamp.textContent = "Подключаем камеру";
    try {
      const { source, fallback } = await getCamera(deviceId, generation);
      if (!active || generation !== cameraEpoch) {
        source.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = source;
      const track = source.getVideoTracks()[0];
      chosenCamera = track?.getSettings?.().deviceId || (fallback ? "" : deviceId);
      track?.addEventListener("ended", () => {
        if (stream !== source) return;
        stop();
        prompt.textContent = "Камера отключилась. Подключи её и включи снова.";
        camera.focus();
      }, { once: true });
      video.srcObject = source;
      video.hidden = false;
      await video.play();
      if (!active || generation !== cameraEpoch) return;
      sample.hidden = true;
      main.classList.add("scan-camera-open");
      lamp.textContent = "Камера включена";
      camera.textContent = "Остановить";
      prompt.textContent = "Держи карту неподвижно";
      if (deviceId && fallback)
        notify("Выбрана доступная камера.");
      lastBits = null;
      if (!switching) {
        holding = null;
        blanks = 0;
        pending = null;
      }
      updateQuickAdd();
      void refreshCameras();
      loop(generation);
    } catch (error) {
      if (!active || generation !== cameraEpoch) return;
      stop();
      prompt.textContent = ["NotAllowedError", "PermissionDeniedError", "SecurityError"].includes(error.name)
        ? "Разреши доступ к камере в настройках браузера и попробуй снова."
        : "Камера недоступна. Проверь подключение или найди карту вручную.";
      camera.focus();
    } finally {
      if (generation === cameraEpoch) {
        openingCamera = false;
        deviceSelect.disabled = false;
        if (restoreDeviceFocus && document.activeElement === document.body && deviceSelect.offsetWidth)
          deviceSelect.focus();
      }
    }
  }
  const camera = action("Включить камеру", () => {
    if (stream || openingCamera) turnOff();
    else void openCamera(chosenCamera);
  }, "primary scan-camera-toggle");
  deviceSelect.addEventListener("change", () => {
    chosenCamera = deviceSelect.value;
    if (stream) void openCamera(chosenCamera, true);
  });
  media?.addEventListener?.("devicechange", refreshCameras);
  video.addEventListener("resize", () => { lastBits = null; });
  const canvas = document.createElement("canvas"),
    tiny = document.createElement("canvas");
  tiny.width = 24;
  tiny.height = 24;
  const thumb = tiny.getContext("2d", { willReadFrequently: true });
  function frameSource() {
    const width = video.videoWidth, height = video.videoHeight;
    if (!immersive.matches || !video.clientWidth || !video.clientHeight)
      return [0, 0, width, height];
    const scale = Math.max(video.clientWidth / width, video.clientHeight / height);
    const visibleWidth = video.clientWidth / scale;
    const visibleHeight = video.clientHeight / scale;
    return [(width - visibleWidth) / 2, (height - visibleHeight) / 2, visibleWidth, visibleHeight];
  }
  function stable(source) {
    thumb.drawImage(video, ...source, 0, 0, 24, 24);
    const bits = thumb.getImageData(0, 0, 24, 24).data;
    let delta = 0;
    if (lastBits)
      for (let i = 0; i < bits.length; i += 4)
        delta += Math.abs(bits[i] - lastBits[i]);
    const good = lastBits && delta / 576 < 10;
    lastBits = bits;
    return good;
  }
  async function loop(gen) {
    if (!active || !stream || gen !== cameraEpoch) return;
    try {
      if (!review && !reviewSaving && !duplicatePrompt && !busy && !overlayOpen() &&
          !choices.contains(document.activeElement) && video.readyState >= 2 && stable(frameSource())) {
        busy = true;
        const currentDecision = decisionEpoch;
        const source = frameSource();
        const ratio = Math.min(1, 1600 / Math.max(source[2], source[3]));
        canvas.width = Math.round(source[2] * ratio);
        canvas.height = Math.round(source[3] * ratio);
        canvas
          .getContext("2d")
          .drawImage(video, ...source, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.9),
        );
        if (!blob) throw new Error("Камера не передала кадр.");
        const scanStart = performance.now();
        lamp.textContent = status.model_state === "loading" ? "Прогрев распознавателя" : "Распознавание";
        const data = await api(
          "/api/scan?language=" + encodeURIComponent(lang.value),
          {
            method: "POST",
            body: blob,
            headers: { "Content-Type": "image/jpeg" },
          },
        );
        if (!active || gen !== cameraEpoch || currentDecision !== decisionEpoch ||
            review || reviewSaving || duplicatePrompt || overlayOpen() || choices.contains(document.activeElement)) return;
        const elapsed = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 }).format((performance.now() - scanStart) / 1000);
        status.model_state = "ready";
        let card = data.candidates[0];
        let decision = data.status;
        const evidence = decision === "art" && data.print_evidence
          ? data.candidates.find(candidate => candidate.printing_id === data.print_evidence &&
              candidate.painting_id === card?.painting_id) : null;
        if (evidence && previousEvidence?.id === evidence.printing_id &&
            previousEvidence.art === evidence.painting_id && previousEvidence.camera === gen &&
            previousEvidence.language === lang.value && previousEvidence.epoch === currentDecision) {
          card = evidence;
          decision = "exact";
        }
        previousEvidence = evidence ? { id:evidence.printing_id, art:evidence.painting_id,
          camera:gen, language:lang.value, epoch:currentDecision } : null;
        if (decision === "unknown" || !card) {
          if (data.reason === "no_card") {
            if (++blanks >= 1) {
              holding = null;
              pending = null;
              if (reviewedData) dismissCandidates();
            }
          } else blanks = 0;
          prompt.textContent =
            reasons[data.reason] || "Попробуй снова или найди карту по номеру.";
        } else {
          blanks = 0;
          const identity = {
            ...scanIdentity(card, decision !== "exact"),
            fromCamera: true,
          };
          if (reviewedData && (decision === "exact" || decision === "art")) dismissCandidates();
          if (sameScan(holding, identity)) {
            if (identity.printing && !holding.printing && holding.copyId) {
              const copy = await post("/api/copies/resolve-scan", {id:holding.copyId, printing_id:identity.printing});
              if (copy && active) {
                owned = owned.map(previous => previous.id === copy.id ? copy : previous);
                if (lastCopy?.id === copy.id) {
                  lastCopy = copy;
                  openEditions = null;
                  showLatest();
                }
                showHistory();
              }
            }
            if (identity.printing) holding = { ...identity, copyId:holding.copyId };
          } else if (decision === "exact" || decision === "art") {
            const key = identity.printing || identity.artwork;
            if (!pending || pending.key !== key)
              pending = { key, id: crypto.randomUUID() };
            const outcome = await add(card, decision === "art", {
              requestId: pending.id, onAdded: copy => { identity.copyId = copy.id; },
            });
            holding = identity;
            pending = null;
            if (outcome === "added") prompt.textContent = "Можно поднести следующую карту";
          } else {
            prompt.textContent = "Покажи карту чётче или выбери вариант";
            if (reviewedData?.candidates[0]?.printing_id !== card.printing_id) candidates(data);
          }
        }
        lamp.textContent = `Ответ за ${elapsed} с`;
      }
    } catch (error) {
      if (active && gen === cameraEpoch) {
        prompt.textContent = error.message;
        lamp.textContent = "Пауза";
        stop();
      }
    } finally {
      busy = false;
      updateQuickAdd();
      if (active && stream && gen === cameraEpoch)
        frameTimer = setTimeout(() => loop(gen), 230);
    }
  }
  const search = action("", manual, "ghost scan-search");
  search.setAttribute("aria-label", "Найти вручную");
  search.title = "Найти вручную";
  search.append(
    el("span", { class: "scan-search-full" }, "Найти вручную"),
    el("span", { class: "scan-search-short" }, "Поиск"),
  );
  const controls = el(
    "div",
    { class: "btns scan-controls" },
    camera,
    search,
    settingsToggle,
    sections,
  );
  const toolbar = el("div", { class: "scan-toolbar" }, controls, settings);
  const cameraColumn = el("section", { class: "stack scan-camera-column" },
    toolbar,
    el("div", { class: "scan-stage" }, frame, hud),
  );
  showLatest();
  showHistory();
  main.replaceChildren(
    el("header", { class: "scan-heading" }, el("h1", {}, "Сканер карт")),
    el(
      "div",
      { class: "cols scan-workspace" },
      cameraColumn,
      el("aside", { class: "aside scan-aside" },
        duplicatePanel, choices, last,
        el("div", { class: "stack scan-history" }, history,
          el("a", { href: "#measure", class: "mini" }, "Замерить точность на своих картах →"))),
    ),
  );
  if (!status.scanner)
    cameraColumn.append(
        el(
          "div",
          { class: "panel" },
          el("h2", {}, "Подготовь распознаватель"),
          el(
            "p",
            {},
            "Загрузи модель и каталог на компьютере, затем обнови эту страницу.",
          ),
          el("code", { class: "setup-code" }, "python -m pokelocal.prepare"),
        ),
      );
  return () => {
    active = false;
    document.removeEventListener("keydown", dismissCameraOverlay);
    media?.removeEventListener?.("devicechange", refreshCameras);
    stop();
  };
}
