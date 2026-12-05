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
  const frame = el(
    "div",
    { class: "scan-frame" },
    video,
    el("div", { class: "viewfinder" }),
    sample,
    lamp,
    el("div", { class: "frame-bottom" }, prompt),
  );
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
  }
  function showLatest() {
    last.replaceChildren(el("h2", {}, "Последняя карта"));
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
        ),
      ),
    );
    if (current.address)
      last.append(el("p", { class: "mini" }, current.address));
    const editions = el("div", { class: "stack" });
    const showEditions = () => {
      openEditions = current.id;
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
          ? action("Уточнить издание", showEditions, "ghost")
          : null,
        action("Ещё одна", () => add(card, !current.printing_id), "ghost"),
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
  async function add(card, artOnly, requestId = crypto.randomUUID()) {
    const item = await post(copiesURL, {
      printing_id: card.printing_id,
      art_only: artOnly,
      request_id: requestId,
    });
    if (!item || !active) return;
    if (!owned.some((c) => c.id === item.id)) owned = [item, ...owned];
    lastCopy = item;
    showLatest();
    showHistory();
    notify(
      artOnly
        ? "Иллюстрация добавлена. Выпуск можно уточнить позже."
        : "Карта добавлена.",
    );
  }
  function candidates(data) {
    review = true;
    reviewedData = data;
    choices.hidden = false;
    const dismiss = () => {
      review = false;
      reviewedData = null;
      choices.hidden = true;
      choices.replaceChildren();
      prompt.textContent = "Покажи карту ещё раз";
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
        await add(card, artOnly);
        holding = card.painting_id || card.printing_id;
        dismiss();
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
          action("Переснять", dismiss, "ghost"),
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
        action("Переснять", dismiss, "ghost"),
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
  }
  lang.value = status.scan_language || "";
  lang.addEventListener("change", () => {
    post("/api/preferences", { scan_language: lang.value }).catch((error) => notify(error.message));
    showLatest();
    if (reviewedData) candidates(reviewedData);
  });
  function manual() {
    review = true;
    reviewedData = null;
    choices.hidden = true;
    const dialog = showDialog(
      "Добавить из каталога",
      searchBox(async (c) => {
        await add(c, false);
        holding = c.painting_id || c.printing_id;
        document.querySelector("#modal").close();
      }),
    );
    dialog.addEventListener("close", () => { review = false; }, { once: true });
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
      if (!review && !busy && video.readyState >= 2 && stable()) {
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
        if (!active || gen !== cameraEpoch || review) return;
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
          const key = card.painting_id || card.printing_id;
          if (holding === key) {
            prompt.textContent = "Можно поднести следующую карту";
          } else if (data.status === "exact" || data.status === "art") {
            if (!pending || pending.key !== key)
              pending = { key, id: crypto.randomUUID() };
            await add(card, data.status === "art", pending.id);
            holding = key;
            pending = null;
            prompt.textContent = "Можно поднести следующую карту";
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
        el("div", {}, frame, controls),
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
