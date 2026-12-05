import {
  api,
  post,
  el,
  action,
  cardImage,
  sectionTitle,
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
  let stream = null,
    active = true,
    busy = false,
    frameTimer,
    cameraEpoch = 0;
  let lastCopy = owned[0],
    holding = null,
    blanks = 0,
    pending = null,
    review = false,
    reviewedData = null,
    reviewSaving = false,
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
      if (!stream) lamp.textContent = "Пример карты · камера выключена";
    }, {
      once: true,
    });
  }
  const lamp = el("span", { class: "frame-top" }, "Камера выключена");
  const prompt = el("span", {}, "Помести одну карту в рамку");
  const last = el("div", { class: "panel panel-header" });
  const choices = el("div", {
    class: "panel",
    hidden: true,
    "aria-live": "polite",
  });
  const duplicatePanel = el("section", {
    class: "panel stack",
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
    lamp,
    el("div", { class: "frame-bottom" }, prompt),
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
    frame.classList.toggle("has-quick-add", Boolean(current));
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
  function stop() {
    ++cameraEpoch;
    clearTimeout(frameTimer);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    sample.hidden = false;
    lamp.textContent = "Камера выключена";
    camera.textContent = "Включить камеру";
    updateQuickAdd();
  }
  function showLatest() {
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
    showLatest();
    showHistory();
    notify(
      artOnly
        ? "Иллюстрация добавлена. Выпуск можно уточнить позже."
        : "Карта добавлена.",
    );
    return "added";
  }
  function candidates(data) {
    review = true;
    reviewedData = data;
    updateQuickAdd();
    choices.hidden = false;
    const dismiss = () => {
      review = false;
      reviewedData = null;
      choices.hidden = true;
      choices.replaceChildren();
      updateQuickAdd();
    };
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
      try {
        const outcome = await add(card, artOnly);
        holding = { ...scanIdentity(card, artOnly), fromCamera: true };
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
  const camera = action(
    "Включить камеру",
    async () => {
      if (stream) {
        stop();
        prompt.textContent = "Камера остановлена";
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        prompt.textContent =
          "Камере нужен доверенный HTTPS. Открой подключение телефона.";
        return;
      }
      try {
        const generation = ++cameraEpoch;
        const media = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1600 },
            height: { ideal: 1200 },
          },
          audio: false,
        });
        if (!active || generation !== cameraEpoch) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        video.srcObject = media;
        video.hidden = false;
        await video.play();
        sample.hidden = true;
        lamp.textContent = "Камера включена";
        camera.textContent = "Остановить";
        prompt.textContent = "Держи карту неподвижно";
        lastBits = null;
        holding = null;
        blanks = 0;
        pending = null;
        updateQuickAdd();
        loop(generation);
      } catch (error) {
        stop();
        prompt.textContent =
          error.name === "NotAllowedError"
            ? "Разреши камеру в настройках браузера и нажми ещё раз."
            : "Камера недоступна. Подключи её или воспользуйся поиском.";
      }
    },
    "primary",
  );
  const canvas = document.createElement("canvas"),
    tiny = document.createElement("canvas");
  tiny.width = 24;
  tiny.height = 24;
  const thumb = tiny.getContext("2d", { willReadFrequently: true });
  function stable() {
    thumb.drawImage(video, 0, 0, 24, 24);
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
      if (!review && !duplicatePrompt && !busy && video.readyState >= 2 && stable()) {
        busy = true;
        const ratio = Math.min(
          1,
          1600 / Math.max(video.videoWidth, video.videoHeight),
        );
        canvas.width = Math.round(video.videoWidth * ratio);
        canvas.height = Math.round(video.videoHeight * ratio);
        canvas
          .getContext("2d")
          .drawImage(video, 0, 0, canvas.width, canvas.height);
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
        if (!active || gen !== cameraEpoch || review || duplicatePrompt) return;
        const elapsed = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 }).format((performance.now() - scanStart) / 1000);
        status.model_state = "ready";
        const card = data.candidates[0];
        if (data.status === "unknown" || !card) {
          if (data.reason === "no_card") {
            if (++blanks >= 1) {
              holding = null;
              pending = null;
            }
          } else blanks = 0;
          prompt.textContent =
            reasons[data.reason] || "Попробуй снова или найди карту по номеру.";
        } else {
          blanks = 0;
          const identity = {
            ...scanIdentity(card, data.status !== "exact"),
            fromCamera: true,
          };
          if (sameScan(holding, identity)) {
            if (identity.printing || !holding.printing) holding = identity;
          } else if (data.status === "exact" || data.status === "art") {
            const key = identity.printing || identity.artwork;
            if (!pending || pending.key !== key)
              pending = { key, id: crypto.randomUUID() };
            const outcome = await add(card, data.status === "art", { requestId: pending.id });
            holding = identity;
            pending = null;
            if (outcome === "added") prompt.textContent = "Можно поднести следующую карту";
          } else {
            prompt.textContent = "Уточни карту ниже";
            candidates(data);
          }
        }
        lamp.textContent = `Ответ за ${elapsed} с`;
      }
    } catch (error) {
      if (active) {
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
  const controls = el(
    "div",
    { class: "btns scan-controls" },
    camera,
    lang,
    action("Найти вручную", manual, "ghost"),
  );
  showLatest();
  showHistory();
  main.replaceChildren(
    sectionTitle("Pokémon Trading Card Game", "Сканер карт"),
    el(
      "div",
      { class: "cols" },
      el(
        "section",
        { class: "stack" },
        el(
          "div",
          {},
          frame,
          controls,
          el(
            "label",
            { class: "scan-duplicates" },
            el("span", {}, "Повторные карты"),
            duplicateSelect,
          ),
        ),
        duplicatePanel,
        choices,
      ),
      el("aside", { class: "aside" }, last, history,
        el("a", { href: "#measure", class: "mini" }, "Замерить точность на своих картах →")),
    ),
  );
  if (!status.scanner)
    main
      .querySelector(".stack")
      .append(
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
    stop();
  };
}
