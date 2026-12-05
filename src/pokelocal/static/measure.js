import { action, api, cardImage, el, langName, searchBox, showDialog } from "./common.js";

const langs = ["en", "ja", "zh-Hans"];
const statusLabels = {
  exact: "Точный выпуск",
  art: "Иллюстрация",
  ambiguous: "Нужно уточнить",
  unknown: "Совпадение не найдено",
  error: "Ошибка распознавания",
};
const sessionRows = [];

function identity(card) {
  const match = {};
  if (card?.printing_id) match.printing_id = card.printing_id;
  if (card?.painting_id) match.painting_id = card.painting_id;
  return match;
}

function timing(rows) {
  const samples = rows
    .filter(({ observed }) => observed.warm && observed.status !== "error")
    .map(({ observed }) => observed.latency_ms)
    .sort((a, b) => a - b);
  const count = samples.length;
  if (!count) return null;
  const median = (samples[Math.floor((count - 1) / 2)] + samples[Math.floor(count / 2)]) / 2;
  return { median, p95: samples[Math.ceil(0.95 * count) - 1], count };
}

function check(label) {
  const input = el("input", { type: "checkbox" });
  return { input, node: el("label", { class: "check" }, input, label) };
}

async function cameraFrame(video, canvas) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error("Секунду, камера ещё запускается.");
  }
  const ratio = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * ratio);
  canvas.height = Math.round(video.videoHeight * ratio);
  try {
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Камера не передала кадр."));
      }, "image/jpeg", 0.9);
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function downloadRows(rows) {
  const text = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const url = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
  const link = el("a", { href: url, download: "pokelocal-observations.jsonl" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function renderMeasure(main) {
  let active = true;
  let stream = null;
  let startCamera = false;
  let request = null;
  let pending = null;
  let measuredFrames = 0;
  const video = el("video", { autoplay: true, playsinline: true, muted: true, hidden: true });
  const canvas = document.createElement("canvas");
  const lamp = el("span", { class: "frame-top" }, "Камера выключена");
  const message = el("p", { class: "muted", role: "status" });
  const tally = el("div", { "aria-live": "polite" });
  const review = el("section", { class: "panel stack", hidden: true });
  const language = el(
    "select",
    { "aria-label": "Язык физической карты" },
    el("option", { value: "" }, "Язык карты"),
    langs.map((code) => el("option", { value: code }, langName(code))),
  );
  const glare = check("Блик");
  const sleeve = check("Протектор");
  const warm = check("После прогрева");

  function setControls() {
    camera.disabled = startCamera;
    take.disabled = !stream || Boolean(request || pending);
    camera.textContent = stream ? "Выключить камеру" : "Включить камеру";
    lamp.textContent = request ? "Распознавание" : stream ? "Камера включена" : "Камера выключена";
  }

  function stopCamera() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    setControls();
  }

  function refreshTally() {
    let accepted = 0;
    let correctPrint = 0;
    let correctArt = 0;
    let falseAccept = 0;
    let errors = 0;
    for (const { observed, expected } of sessionRows) {
      if (observed.status === "error") errors += 1;
      if (observed.status !== "exact" && observed.status !== "art") continue;
      accepted += 1;
      if (!expected) {
        falseAccept += 1;
      } else if (observed.status === "exact" && expected.printing_id) {
        if (observed.printing_id === expected.printing_id) correctPrint += 1;
        else falseAccept += 1;
      } else if (expected.painting_id && observed.painting_id) {
        if (observed.painting_id !== expected.painting_id) falseAccept += 1;
        else if (observed.status === "art") correctArt += 1;
      }
    }
    const count = sessionRows.length;
    const cards = sessionRows.filter(row => row.expected).length;
    const autoCards = sessionRows.filter(row => row.expected && ["exact", "art"].includes(row.observed.status)).length;
    const asPercent = (n, d) => d ? new Intl.NumberFormat("ru", {style: "percent", maximumFractionDigits: 1}).format(n / d) : "—";
    const time = timing(sessionRows);
    const stats = [
      el("p", {}, "Карты, добавленные автоматически ", el("strong", {}, `${autoCards} из ${cards} · ${asPercent(autoCards,cards)}`)),
      el("p", {}, "Подтверждённая точность автодобавлений ", el("strong", {},
        `${correctPrint + correctArt} из ${accepted} · ${asPercent(correctPrint + correctArt, accepted)}`)),
      el("p", {}, "Верные выпуски ", el("strong", {}, String(correctPrint)),
        " · верные иллюстрации ", el("strong", {}, String(correctArt))),
      el("p", {}, "Ошибочные автоответы ", el("strong", {}, String(falseAccept))),
      errors ? el("p", {}, "Ошибки запроса ", el("strong", {}, String(errors))) : null,
      time ? el(
        "p", { class: "mini" },
        `После прогрева, n=${time.count}: медиана ${Math.round(time.median)} мс · p95 ${Math.round(time.p95)} мс`,
      ) : null,
    ];
    tally.replaceChildren(...stats.filter(Boolean));
    save.disabled = !count;
    undo.disabled = !count;
  }

  function dismiss() {
    pending = null;
    review.hidden = true;
    review.replaceChildren();
    setControls();
  }

  function record(expected, languageCode) {
    if (!active || !pending) return false;
    if (expected && !langs.includes(languageCode)) {
      message.textContent = "Выбери фактический язык карты.";
      language.focus();
      return false;
    }
    const subsets = [expected ? languageCode : "unknown"];
    if (glare.input.checked) subsets.push("glare");
    if (sleeve.input.checked) subsets.push("sleeve");
    sessionRows.push({ expected, subsets, observed: { ...pending.observed, warm: warm.input.checked } });
    dismiss();
    refreshTally();
    message.textContent = "Замер записан. Можно снять следующий кадр.";
    return true;
  }

  function chooseCorrectCard() {
    const current = pending;
    const dialog = showDialog("Фактическая карта", searchBox((card) => {
      if (!active || current !== pending) return;
      if (!langs.includes(card.language)) {
        dialog.close();
        message.textContent = "Для карты на другом языке выбери «Нет поддерживаемой карты».";
        return;
      }
      record(identity(card), card.language);
      dialog.close();
    }));
    dialog.querySelector("input")?.focus();
  }

  function displayResult(current) {
    const { card, observed } = current;
    review.hidden = false;
    const content = [
      el("h2", {}, statusLabels[observed.status]),
      card ? el(
        "div", { class: "latest" }, cardImage(card),
        el("div", {}, el("strong", {}, card.name), el("small", {}, `${langName(card.language)} · ${card.set_name} ${card.number}`)),
      ) : null,
      el("p", { class: "mini" }, `${Math.round(observed.latency_ms)} мс от кадра до ответа`),
      el("div", { class: "btns" },
        card?.printing_id ? action("Выпуск верен", () => {
          if (language.value && language.value !== card.language) {
            message.textContent = "Язык отличается. Выбери фактическую карту через поиск.";
            return;
          }
          record(identity(card), language.value || card.language);
        }, "primary") : null,
        card?.painting_id ? action("Подтвердить только арт", () => {
          record({ painting_id: card.painting_id }, language.value);
        }, "ghost") : null,
        action("Указать верную карту", chooseCorrectCard, "ghost"),
        action("Нет поддерживаемой карты", () => record(null), "ghost"),
        action("Пропустить замер", () => {
          dismiss();
          message.textContent = "Этот кадр пропущен.";
        }, "ghost"),
      ),
    ];
    review.replaceChildren(...content.filter(Boolean));
  }

  async function toggleCamera() {
    if (stream) {
      stopCamera();
      return;
    }
    if (startCamera) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      message.textContent = "Камере нужен доверенный HTTPS. Открой подключение телефона.";
      return;
    }
    startCamera = true;
    setControls();
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1600 }, height: { ideal: 1200 } },
        audio: false,
      });
      if (!active) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = media;
      video.srcObject = media;
      video.hidden = false;
      await video.play();
      if (active) message.textContent = "Помести одну карту в рамку и сними кадр.";
    } catch (error) {
      if (active) {
        stopCamera();
        message.textContent = error.name === "NotAllowedError"
          ? "Разреши камеру в настройках браузера и попробуй снова."
          : "Камера недоступна.";
      }
    } finally {
      startCamera = false;
      if (active) setControls();
    }
  }

  async function capture() {
    if (!stream || request || pending) return;
    const controller = new AbortController();
    request = controller;
    setControls();
    const started = performance.now();
    let captured = false;
    try {
      const jpeg = await cameraFrame(video, canvas);
      if (!active) return;
      captured = true;
      const result = await api("/api/scan", {
        method: "POST",
        body: jpeg,
        headers: { "Content-Type": "image/jpeg" },
        signal: controller.signal,
      });
      if (!active) return;
      const card = result.candidates?.[0];
      let status = Object.hasOwn(statusLabels, result.status) ? result.status : "error";
      if ((status === "exact" && !card?.printing_id) || (status === "art" && !card?.painting_id)) {
        status = "error";
      }
      pending = {
        card,
        observed: { status, ...identity(card), latency_ms: performance.now() - started },
      };
      warm.input.checked = measuredFrames > 0;
      measuredFrames += 1;
      message.textContent = "Отметь фактический результат.";
      displayResult(pending);
    } catch (error) {
      if (!active) return;
      message.textContent = error.message;
      if (captured) {
        pending = { observed: { status: "error", latency_ms: performance.now() - started } };
        warm.input.checked = false;
        displayResult(pending);
      }
    } finally {
      request = null;
      if (active) setControls();
    }
  }

  const camera = el("button", { class: "ghost", onclick: toggleCamera }, "Включить камеру");
  const take = el("button", { class: "primary", onclick: capture, disabled: true }, "Снять один кадр");
  const save = el("button", { class: "primary", onclick: () => downloadRows(sessionRows) }, "Скачать JSONL");
  const undo = el("button", {
    class: "ghost",
    onclick: () => {
      sessionRows.pop();
      refreshTally();
      message.textContent = "Последний замер удалён.";
    },
  }, "Отменить последний");

  main.replaceChildren(
    el("div", { class: "section-title" }, el("h1", {}, "Замер распознавания")),
    el("div", { class: "cols" },
      el("section", { class: "stack" },
        el("div", {},
          el("div", { class: "scan-frame" }, video, el("div", { class: "viewfinder", "aria-hidden": "true" }), lamp),
          el("div", { class: "btns scan-controls" }, take, camera),
        ),
        el("div", { class: "panel" },
          el("div", { class: "btns" }, language, glare.node, sleeve.node, warm.node),
          message,
        ),
        review,
      ),
      el("aside", { class: "aside" },
        el("section", { class: "panel panel-header" }, el("h2", {}, "Сессия"), tally,
          el("div", { class: "btns" }, save, undo),
          el("p", { class: "muted" }, "В файле только разметка и задержки. Скачай его перед перезагрузкой страницы."),
        ),
      ),
    ),
  );
  refreshTally();
  return () => {
    active = false;
    request?.abort();
    stopCamera();
    canvas.width = 0;
    canvas.height = 0;
  };
}
