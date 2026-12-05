import { api, post, el, sectionTitle, notify } from "./common.js";
import { renderScanner } from "./scan.js";
import { renderCollection } from "./collection.js";

let dispose = () => {},
  generation = 0;
document.querySelector(".skip").addEventListener("click", (event) => {
  event.preventDefault();
  document.querySelector("main").focus();
});
document
  .querySelector("#modal .close")
  .addEventListener("click", () => document.querySelector("#modal").close());
async function connect(main, status) {
  if (!status.desktop) {
    main.replaceChildren(
      sectionTitle("Домашняя сеть", "Телефон подключён"),
      el("a", { href: "#scan" }, "Открыть сканер →"),
    );
    return;
  }
  const { url } = await api("/api/connect");
  main.replaceChildren(
    sectionTitle("Домашняя сеть", "Подключить телефон"),
    el(
      "section",
      { class: "stack help-grid" },
      el(
        "div",
        { class: "panel" },
        el("h2", {}, "1. Установи сертификат"),
        el(
          "p",
          {},
          "Передай этот публичный сертификат на телефон через AirDrop или USB. Он подтверждает адрес твоего компьютера.",
        ),
        el(
          "a",
          { href: "/connect/ca.crt", download: "pokelocal-ca.crt" },
          "Скачать сертификат компьютера",
        ),
        el(
          "details",
          {},
          el("summary", {}, "Как включить доверие на телефоне"),
          el(
            "p",
            {},
            "iPhone: открой файл, установи загруженный профиль в Настройках, затем включи его в «Основные → Об этом устройстве → Доверие сертификатам».",
          ),
          el(
            "p",
            {},
            "Android: в настройках безопасности выбери установку сертификата CA, укажи скачанный файл и подтверди установку. Названия пунктов зависят от устройства.",
          ),
        ),
      ),
      el(
        "div",
        { class: "panel" },
        el("h2", {}, "2. Считай QR-код"),
        el(
          "p",
          {},
          "Подключи телефон к тому же Wi-Fi. Открой ссылку с помощью камеры телефона и разреши камеру в сканере.",
        ),
        el("img", {
          src: "/connect/qr.svg",
          alt: "QR-код для сопряжения телефона с этой коллекцией",
          width: 216,
          height: 216,
        }),
        el("p", {}, el("a", { href: url }, "Открыть ссылку подключения")),
      ),
    ),
  );
}
async function route() {
  const mine = ++generation;
  dispose();
  dispose = () => {};
  const main = el("main", { id: "main", class: "wrap", tabindex: "-1" });
  document.querySelector("main").replaceWith(main);
  document.querySelector("#modal").close();
  let tab = location.hash.slice(1) || "scan";
  try {
    if (tab.startsWith("pair=")) {
      await post("/api/pair", { token: new URLSearchParams(tab).get("pair") });
      history.replaceState(null, "", "#scan");
      tab = "scan";
    }
    const status = await api("/api/status");
    if (mine !== generation) return;
    main.dataset.section = tab;
    document.querySelector(".pair-nav").hidden = !status.desktop;
    for (const a of document.querySelectorAll("[data-feature]"))
      a.hidden = !status.features[a.dataset.feature];
    for (const a of document.querySelectorAll("nav a,.pair-nav")) {
      if (a.hash === "#" + tab) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    if (tab === "collection") await renderCollection(main);
    else if (tab === "connect") await connect(main, status);
    else if (tab === "measure") {
      const { renderMeasure } = await import("./measure.js");
      if (mine === generation) dispose = renderMeasure(main);
    }
    else if (tab === "pokedex" && status.features.pokedex)
      await (await import("./pokedex.js")).renderPokedex(main);
    else if (tab === "binder" && status.features.binder)
      await (await import("./binder.js")).renderBinder(main);
    else {
      const copies = await api("/api/copies");
      if (mine !== generation) return;
      dispose = renderScanner(main, status, copies);
    }
    if (mine === generation)
      document.title =
        (main.querySelector("h1")?.textContent || "Сканер") + " · Картотека";
  } catch (e) {
    if (mine === generation)
      main.replaceChildren(
        sectionTitle("Картотека", "Не удалось открыть раздел"),
        el("p", {}, e.message),
        el("p", {}, el("a", { href: "#scan" }, "Вернуться к сканеру")),
      );
  }
}
window.addEventListener("hashchange", route);
window.addEventListener("pagehide", () => dispose());
route();
