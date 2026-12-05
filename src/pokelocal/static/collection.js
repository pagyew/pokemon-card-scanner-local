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

export async function renderCollection(main) {
  let [copies, prefs] = await Promise.all([
    api("/api/copies"),
    api("/api/preferences"),
  ]);
  const filter = el("input", {
    type: "search",
    placeholder: "Имя, художник или выпуск",
    "aria-label": "Фильтр коллекции",
  });
  let split = !!prefs.split_languages;
  const check = el("input", { type: "checkbox" });
  check.checked = split;
  const grid = el("div", { class: "cards" }),
    counts = el("div", { class: "counts" }),
    region = el("div", {});
  async function refresh() {
    copies = await api("/api/copies");
    draw();
  }
  const add = () =>
    showDialog(
      "Найти карту",
      searchBox(async (c) => {
        await post("/api/copies", {
          printing_id: c.printing_id,
          request_id: crypto.randomUUID(),
        });
        document.querySelector("#modal").close();
        await refresh();
      }),
    );
  function inspect(items) {
    const stack = el("div", { class: "stack" }),
      current = items[0];
    const dialog = showDialog(current.card.name, stack);
    for (const c of items) {
      const fix = () => {
        showDialog(
          "Уточнить издание",
          searchBox(async (card) => {
            await post("/api/copies/edit", {
              id: c.id,
              printing_id: card.printing_id,
            });
            dialog.close();
            await refresh();
          }),
        );
      };
      const regroup = () => {
        const groups = new Map(
          copies
            .filter((i) => i.painting_id !== c.painting_id)
            .map((i) => [i.painting_id, i]),
        );
        const input = el("input", {
            type: "search",
            placeholder: "Название другой стопки",
            "aria-label": "Название другой стопки",
          }),
          results = el("div", { class: "search-results" });
        async function change(group) {
          await post("/api/copies/edit", { id: c.id, painting_id: group });
          dialog.close();
          await refresh();
        }
        function fill() {
          const q = input.value.trim().toLowerCase();
          results.replaceChildren(
            ...Array.from(groups)
              .filter(([, i]) => i.card.name.toLowerCase().includes(q))
              .slice(0, 40)
              .map(([k, i]) =>
                action(
                  i.card.name + " · " + i.card.set_name + " " + i.card.number,
                  () => change(k),
                  "result-button",
                ),
              ),
          );
        }
        input.addEventListener("input", fill);
        fill();
        showDialog(
          "Изменить стопку",
          el(
            "div",
            { class: "stack" },
            input,
            results,
            action("Выделить этот экземпляр в отдельную стопку", () =>
              change("manual:" + crypto.randomUUID()),
            ),
          ),
        );
      };
      stack.append(
        el(
          "article",
          { class: "copy-row" },
          el(
            "div",
            { class: "latest" },
            cardImage(c.card),
            el(
              "div",
              {},
              el(
                "strong",
                {},
                c.printing_id ? c.card.set_name : "Выпуск нужно уточнить",
              ),
              el(
                "small",
                {},
                langName(c.language) +
                  (c.printing_id ? " · " + c.card.number : ""),
              ),
              c.address ? el("small", {}, c.address) : "",
            ),
          ),
          el(
            "div",
            { class: "btns" },
            action("Уточнить", fix, "ghost"),
            action("Изменить стопку", regroup, "ghost"),
          ),
        ),
      );
    }
  }
  function draw() {
    const arts = new Set(copies.map((c) => c.painting_id));
    counts.replaceChildren(
      el(
        "div",
        {},
        el("b", {}, String(copies.length)),
        " ",
        el("span", {}, "экземпляров"),
      ),
      el(
        "div",
        {},
        el("b", {}, String(arts.size)),
        " ",
        el("span", {}, "иллюстраций"),
      ),
    );
    const q = filter.value.toLowerCase().trim(),
      groups = new Map();
    for (const c of copies) {
      if (
        q &&
        ![c.card.name, c.card.illustrator, c.card.set_name, c.card.number]
          .join(" ")
          .toLowerCase()
          .includes(q)
      )
        continue;
      const key = JSON.stringify([c.painting_id, split ? c.language : null]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    grid.replaceChildren();
    for (const items of groups.values()) {
      const c = items[0],
        tile = action("", () => inspect(items), "tile");
      tile.append(
        cardImage(c.card),
        el("strong", {}, c.card.name),
        el(
          "small",
          {},
          [
            c.card.illustrator,
            split ? langName(c.language) : null,
            items.length + " экз.",
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      grid.append(tile);
    }
    region.replaceChildren(
      groups.size
        ? grid
        : el(
            "div",
            { class: "empty" },
            el(
              "h2",
              {},
              copies.length
                ? "Совпадений нет"
                : "Первая иллюстрация появится здесь",
            ),
            el(
              "p",
              {},
              copies.length
                ? "Попробуй другое имя или номер."
                : "Отсканируй карту или найди её в каталоге.",
            ),
            copies.length ? "" : el("a", { href: "#scan" }, "Открыть сканер →"),
          ),
    );
  }
  check.addEventListener("change", async () => {
    try {
      split = check.checked;
      await post("/api/preferences", { split_languages: split });
      draw();
    } catch (e) {
      notify(e.message);
    }
  });
  filter.addEventListener("input", draw);
  const backup = action(
    "Экспорт JSON",
    async () => {
      const d = await api("/api/export");
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(d)], { type: "application/json" }),
      );
      const a = el("a", { href: url, download: "pokelocal-collection.json" });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    },
    "ghost",
  );
  const file = el("input", {
    type: "file",
    accept: ".json,application/json",
    hidden: true,
  });
  file.addEventListener("change", async () => {
    try {
      const f = file.files[0];
      if (!f) return;
      const data = JSON.parse(await f.text());
      if (data.format !== "pokelocal" || !Array.isArray(data.copies))
        throw new Error("Выбери JSON, экспортированный из приложения.");
      const d = showDialog(
        "Восстановить коллекцию?",
        el(
          "p",
          {},
          "Текущая коллекция и настройки будут заменены. В файле экземпляров: " +
            data.copies.length +
            ".",
        ),
        action(
          "Восстановить",
          async () => {
            await post("/api/restore", data);
            d.close();
            await renderCollection(main);
          },
          "primary",
        ),
      );
    } catch (e) {
      notify(e.message);
    } finally {
      file.value = "";
    }
  });
  main.replaceChildren(
    sectionTitle(
      "Собранные карты",
      "Коллекция",
      action("Добавить", add, "primary"),
    ),
    counts,
    el(
      "div",
      { class: "row" },
      filter,
      el("label", { class: "check" }, check, "Разделять языки"),
    ),
    region,
    el(
      "details",
      {},
      el("summary", {}, "Резервная копия"),
      el(
        "div",
        { class: "btns" },
        backup,
        action("Восстановить из файла", () => file.click(), "ghost"),
        file,
      ),
    ),
  );
  draw();
}
