export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === null || val === undefined || val === false) continue;
    if (key === "class") node.className = val;
    else if (key.startsWith("on") && typeof val === "function")
      node.addEventListener(key.slice(2), val);
    else node.setAttribute(key, val === true ? "" : String(val));
  }
  for (const item of children.flat(Infinity))
    if (item != null && item !== false) node.append(item);
  return node;
}
export async function api(path, options = {}) {
  const opts = { ...options, headers: { ...options.headers } };
  if (opts.body && !(opts.body instanceof Blob)) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(path, opts);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const error = new Error(data.error || "Сервер недоступен. Проверь подключение.");
    error.status = resp.status;
    throw error;
  }
  return data;
}
export const post = (path, body = {}) => api(path, { method: "POST", body });
export function action(label, func, kind = "button") {
  return el(
    "button",
    {
      class: kind,
      onclick: async (e) => {
        const button = e.currentTarget;
        button.disabled = true;
        try {
          await func(e);
        } catch (error) {
          notify(error.message);
        } finally {
          button.disabled = false;
        }
      },
    },
    label,
  );
}
let noticeTimer;
export function notify(text) {
  const notice = document.querySelector("#notice");
  notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.textContent = "";
  }, 6500);
}
export function showDialog(title, ...nodes) {
  const dialog = document.querySelector("#modal");
  document.querySelector("#modal-title").textContent = title;
  document.querySelector("#modal-content").replaceChildren(...nodes);
  if (!dialog.open) dialog.showModal();
  return dialog;
}
export function cardImage(card, cls = "card-image") {
  const div = el("div", { class: cls });
  if (!card?.printing_id) return div;
  const img = el("img", {
    alt: card.name || "",
    loading: "lazy",
    src:
      "/api/catalog/image?printing_id=" + encodeURIComponent(card.printing_id),
  });
  img.addEventListener(
    "error",
    () => {
      img.remove();
      div.prepend(el("span", { class:"no-image" }, "Нет изображения"));
      div.classList.add("missing-image");
    },
    { once: true },
  );
  div.append(img);
  return div;
}
export function sectionTitle(label, title, end) {
  return el(
    "div",
    { class: "section-title" },
    el("div", {}, el("small", { class: "kicker" }, label), el("h1", {}, title)),
    end,
  );
}
export const langName = (code) =>
  ({
    en: "Английский",
    ja: "Японский",
    "zh-Hans": "Китайский (упр.)",
    "zh-hans": "Китайский (упр.)",
  })[code] ||
  code ||
  "Язык не уточнён";
export function printingButton(card, onPick) {
  const button = action("", () => onPick(card), "result-button latest");
  const cover = cardImage(card);
  cover.setAttribute("aria-hidden", "true");
  button.append(cover, el("span", { class:"print-description" },
    el("strong", {}, card.name),
    el("small", {}, [langName(card.language), card.set_name, card.number].filter(Boolean).join(" · "))));
  return button;
}
export function searchBox(onPick) {
  const input = el("input", {
    type: "search",
    placeholder: "Имя, номер или выпуск",
    "aria-label": "Поиск по каталогу",
  });
  const list = el("div", { class: "search-results", "aria-live": "polite" });
  let ticket = 0,
    timer;
  input.addEventListener("input", () => {
    const current = ++ticket;
    clearTimeout(timer);
    if (!input.value.trim()) {
      list.replaceChildren();
      return;
    }
    timer = setTimeout(async () => {
      try {
        const cards = await api(
          "/api/catalog?q=" + encodeURIComponent(input.value.trim()),
        );
        if (current !== ticket) return;
        list.replaceChildren(...cards.map(card => printingButton(card, onPick)));
        if (!cards.length)
          list.textContent = "Совпадений нет. Попробуй номер карты.";
      } catch (error) {
        if (current === ticket) list.textContent = error.message;
      }
    }, 220);
  });
  return el("div", { class: "search-box" }, input, list);
}
