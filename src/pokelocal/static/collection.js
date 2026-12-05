import {
  api,
  post,
  el,
  action,
  cardImage,
  printingButton,
  sectionTitle,
  langName,
  searchBox,
  showDialog,
  notify,
} from "./common.js";

const printingLanguages = ["en", "ja", "zh-Hans"];
const sameLanguage = (card, language) =>
  !language || card.language?.toLowerCase() === language.toLowerCase();

export function printingChoices({
  painting,
  language,
  leads = [],
  skip,
  onPick,
}) {
  const panel = el("div", { class: "stack" });
  const results = el("div", { class: "search-results", "aria-live": "polite" });
  const input = el("input", {
    type: "search",
    placeholder: "Номер или название набора",
    "aria-label": "Поиск издания этой иллюстрации",
    hidden: true,
  });
  const select = language === undefined
    ? el(
      "select",
      { "aria-label": "Язык издания" },
      el("option", { value: "" }, "Все три языка"),
      ...printingLanguages.map((value) => el("option", { value }, langName(value))),
    )
    : null;
  const search = action("Поиск по номеру", () => {
    input.hidden = false;
    search.hidden = true;
    input.focus();
  }, "ghost");
  if (select) panel.append(select);
  panel.append(input, results, search);

  let generation = 0;
  let saving = false;
  let timer;
  async function choose(card) {
    if (saving) return;
    saving = true;
    try {
      await onPick(card);
    } finally {
      saving = false;
    }
  }
  const eligible = (cards, selected) => cards.filter(
    (card) => card.painting_id === painting && card.printing_id !== skip &&
      sameLanguage(card, selected),
  );
  const unique = (cards) => [...new Map(cards.map(
    (card) => [card.printing_id, card],
  )).values()];
  async function load() {
    const mine = ++generation;
    const selected = select ? select.value : language;
    const q = input.value.trim();
    results.textContent = "Ищем издания…";
    const preferred = q ? [] : eligible(leads, selected);
    try {
      const byLanguage = selected ? [selected] : printingLanguages;
      const groups = await Promise.all(byLanguage.map(async (code) => {
        const params = new URLSearchParams({ painting, language: code, limit: 3 });
        if (q) params.set("q", q);
        const cards = await api("/api/art/printings?" + params);
        return unique([
          ...preferred.filter((card) => sameLanguage(card, code)),
          ...eligible(cards, code),
        ]);
      }));
      if (mine !== generation) return;
      const cards = unique([
        ...groups.map((group) => group[0]).filter(Boolean),
        ...groups.flat(),
      ]).slice(0, 3);
      results.replaceChildren(...cards.map((card) => printingButton(card, choose)));
      if (!cards.length) results.textContent = "Подходящих изданий этой иллюстрации нет.";
    } catch (error) {
      if (mine !== generation) return;
      results.replaceChildren(...preferred.slice(0, 3).map((card) => printingButton(card, choose)));
      if (!preferred.length) results.textContent = error.message;
    }
  }
  select?.addEventListener("change", () => {
    clearTimeout(timer);
    load();
  });
  input.addEventListener("input", () => {
    ++generation;
    clearTimeout(timer);
    timer = setTimeout(load, 180);
  });
  load();
  return panel;
}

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
    counts = el("div", { class: "collection-folio" }),
    region = el("div", {});
  async function refresh() {
    copies = await api("/api/copies");
    draw();
  }
  function recordCopy(copy) {
    copies = [copy, ...copies.filter((previous) => previous.id !== copy.id)];
    draw();
  }
  function add() {
    const requests = new Map();
    let saving = false;
    let dialog, content;
    const active = () => dialog.open && content.isConnected;
    const skip = () => {
      if (active()) dialog.close();
      notify("Дубликат пропущен.");
    };
    async function save(card, confirmed = false) {
      if (saving) return;
      saving = true;
      const requestId = requests.get(card.printing_id) || crypto.randomUUID();
      requests.set(card.printing_id, requestId);
      try {
        const response = await post("/api/copies", {
          printing_id: card.printing_id,
          request_id: requestId,
          check_duplicates: true,
          ...(confirmed ? { allow_duplicate: true } : {}),
        });
        if (response?.disposition === "confirm_duplicate") {
          if (!active()) return;
          const dismiss = action("Пропустить", skip, "ghost");
          const confirm = action("Добавить экземпляр", async () => {
            dismiss.disabled = true;
            try {
              await save(card, true);
            } finally {
              dismiss.disabled = false;
            }
          }, "primary");
          content = el(
            "div", { class: "stack" },
            el("p", {}, `В коллекции уже есть ${card.name} · ${card.set_name} ${card.number}.`),
            el("div", { class: "btns" }, confirm, dismiss),
          );
          showDialog("Добавить ещё один экземпляр?", content);
          return;
        }
        requests.delete(card.printing_id);
        if (response?.disposition === "skipped") {
          skip();
          return;
        }
        if (active()) dialog.close();
        if (!response?.id) {
          notify("Этот экземпляр уже удалён.");
          return;
        }
        recordCopy(response);
        notify("Экземпляр добавлен.");
      } finally {
        saving = false;
      }
    }
    content = searchBox(save);
    dialog = showDialog("Найти карту", content);
  }
  function inspect(items, addedPrinting) {
    const stack = el(
        "div", { class: "stack" },
        el(
          "p", { class: "muted", role: "status" },
          `${addedPrinting ? "Экземпляр добавлен. " : ""}В стопке ${items.length} экз.`,
        ),
      ),
      current = items[0];
    if (current.card.illustrator)
      stack.append(el("p", { class: "art-credit" }, current.card.illustrator));
    const dialog = showDialog(current.card.name, stack);
    const shownPrintings = new Set();
    for (const c of items) {
      const printingId = c.printing_id || c.card.printing_id;
      const printingKey = c.printing_id || `art:${c.card.painting_id || printingId}`;
      let plusOne = null;
      if (printingId && !shownPrintings.has(printingKey)) {
        shownPrintings.add(printingKey);
        let requestId;
        plusOne = action("+1 экземпляр", async () => {
          requestId ||= crypto.randomUUID();
          const response = await post("/api/copies", {
            printing_id: printingId,
            art_only: !c.printing_id,
            request_id: requestId,
            duplicate_of: c.id,
            check_duplicates: true,
            allow_duplicate: true,
          });
          requestId = undefined;
          if (!response?.id) {
            notify(response?.disposition === "skipped" ? "Дубликат пропущен." : "Экземпляр не добавлен.");
            return;
          }
          recordCopy(response);
          if (dialog.open && stack.isConnected) {
            const updated = copies.filter((copy) => copy.painting_id === current.painting_id &&
              (!split || copy.language === current.language));
            if (updated.length) {
              inspect(updated, printingKey);
              return;
            }
          }
          notify("Экземпляр добавлен.");
        }, "ghost");
        if (printingKey === addedPrinting) {
          queueMicrotask(() => plusOne.focus());
        }
      }
      async function fixPrinting(card) {
        await post("/api/copies/edit", {
          id: c.id,
          printing_id: card.printing_id,
        });
        dialog.close();
        await refresh();
      }
      const fix = () => showDialog(
        "Уточнить издание",
        c.card.painting_id
          ? el(
            "div",
            { class: "stack" },
            printingChoices({
              painting: c.card.painting_id,
              skip: c.printing_id,
              onPick: fixPrinting,
            }),
            action("Выбрать другую иллюстрацию", () =>
              showDialog("Уточнить издание", searchBox(fixPrinting)), "ghost"),
          )
          : searchBox(fixPrinting),
      );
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
            plusOne,
            action("Уточнить", fix, "ghost"),
            action("Изменить стопку", regroup, "ghost"),
          ),
        ),
      );
    }
  }
  function draw() {
    const arts = new Set(copies.map((c) => c.painting_id));
    const plural = new Intl.PluralRules("ru");
    const forms = (count, one, few, many) => ({ one, few, many })[plural.select(count)] || many;
    const covers = [...new Map(copies.map(c => [c.painting_id, c.card])).values()].slice(0, 3);
    counts.replaceChildren(el("div", {class: "folio-stats"},
      el(
        "div",
        {},
        el("b", {}, String(copies.length)),
        " ",
        el("span", {}, forms(copies.length, "экземпляр", "экземпляра", "экземпляров")),
      ),
      el(
        "div",
        {},
        el("b", {}, String(arts.size)),
        " ",
        el("span", {}, forms(arts.size, "иллюстрация", "иллюстрации", "иллюстраций")),
      ),
    ), el("div", {class:"folio-fan", "aria-hidden":"true"},
      ...covers.map(card => cardImage(card, "folio-cover"))));
    const q = filter.value.toLowerCase().trim(),
      groups = new Map();
    for (const c of copies) {
      if (
        q &&
        ![c.card.name, c.card.english_name, c.card.illustrator, c.card.set_name, c.card.number]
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
      const picture = cardImage(c.card);
      picture.append(el("span", {class:"copy-badge"}, `×${items.length}`));
      tile.append(
        picture,
        el("small", {class:"tile-number"}, c.printing_id ? c.card.number : "Выпуск уточняется"),
        el("strong", {}, c.card.name),
        el(
          "small",
          {},
          [
            c.card.illustrator,
            split ? langName(c.language) : null,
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
      "",
      "Коллекция",
      action("Добавить", add, "primary"),
    ),
    counts,
    el(
      "div",
      { class: "collection-filters" },
      filter,
      el("label", { class: "check" }, check, "Разделять языки"),
    ),
    region,
    el(
      "details",
      { class: "collection-backup" },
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
