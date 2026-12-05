import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";
const base = new URL(process.env.POKELOCAL_TEST_URL || "http://127.0.0.1:8786");
if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw Error("Use a local test server.");
const dir = process.env.POKELOCAL_SCREENSHOTS;
if (dir) await mkdir(dir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
let issues = 0;
const pickerCards = Array.from({ length: 9 }, (_, i) => ({
  printing_id: "fixture/grid/" + (i + 1),
  painting_id: "fixture-" + (i + 1),
  name: "Pikachu " + (i + 1),
  number: i + 1 + "/9",
  language: "en",
  set_name: "Fixture",
}));

async function checkFirstAlbum(page) {
  const example = page.locator(".album-welcome");
  const caption = example.locator("figcaption");
  assert.match(await caption.innerText(), /3 × 3/u);
  assert.match(await caption.innerText(), /ряд 2.*карман 2/isu);
  for (const zoom of [100, 200]) {
    const zoomStyle =
      zoom === 200 && (await page.addStyleTag({ content: "html{font-size:200%!important}" }));
    const geometry = await example.evaluate((node) => {
      const rect = (element) => element.getBoundingClientRect();
      const near = (a, b) => Math.abs(a - b) <= 1;
      const insets = (outer, first, last = first) => [
        first.left - outer.left,
        outer.right - last.right,
        first.top - outer.top,
        outer.bottom - last.bottom,
      ];
      const grid = node.querySelector(".album-sample-sheet");
      const sheet = rect(grid),
        welcome = rect(node);
      const pockets = [...grid.children].map(rect);
      const entrance = rect(node.querySelector("button")),
        caption = rect(node.querySelector("figcaption"));
      const [first] = pockets;
      const [left, right, top, bottom] = insets(sheet, first, pockets.at(-1));
      const paper =
        Math.min(left, right, top, bottom) >= 1 && near(left, right) && near(top, bottom);
      const fits = document.documentElement.scrollWidth <= innerWidth + 1;
      const copy = [caption, entrance].every((box) => Math.min(...insets(welcome, box)) >= -1);
      const cells =
        pockets.length === 9 &&
        pockets.every(
          (box, i) =>
            near(box.width, first.width) &&
            near(box.height, first.height) &&
            near(box.left, pockets[i % 3].left) &&
            near(box.top, pockets[i - (i % 3)].top) &&
            (i % 3 === 0 || box.left > pockets[i - 1].right) &&
            (i < 3 || box.top > pockets[i - 3].bottom),
        );
      const ratio = Math.abs(first.width / first.height - 63 / 88) < 0.035;
      return { paper, fits, copy, cells, ratio, edgeInsets: [left, right, top, bottom] };
    });
    if (zoomStyle) {
      const captionFits = await caption.evaluate((node) => {
        const label = node.lastElementChild;
        const text = label.textContent;
        label.textContent = "Sammelkartenaufbewahrungsbeispiel · ряд 2 · карман 2";
        const fits =
          node.getBoundingClientRect().width <= node.parentElement.clientWidth + 1 &&
          label.scrollWidth <= label.clientWidth + 1;
        label.textContent = text;
        return fits;
      });
      assert.ok(captionFits, "Long first album caption fits at 200% text");
      await zoomStyle.evaluate((node) => node.remove());
    }
    const { edgeInsets, ...checks } = geometry;
    assert.ok(
      Object.values(checks).every(Boolean),
      `First album at ${zoom}%: ${JSON.stringify(checks)}; insets ${edgeInsets}`,
    );
  }
  await example.getByRole("button", { name: "Задать размеры", exact: true }).press("Enter");
  await page.locator(".binder-editor [data-album-name]:focus").waitFor();
}

async function checkBinderSpread(page, zoomed) {
  await page.getByRole("tab", { name: "Альбом", exact: true }).click();
  assert.equal(new URL(page.url()).hash, "#binder");
  const spread = page.locator(".album-spread.album-facing");
  const pocket = spread.getByRole("button", { name: /Wugtrio/ });
  await pocket.waitFor();
  assert.equal(await spread.locator(".album-page").count(), 2);

  if (!zoomed) {
    const pockets = await spread
      .locator(".album-pocket:not(.album-pocket-empty)")
      .evaluateAll((cells) =>
        cells.map((cell) => {
          const label = cell.querySelector(".album-pocket-label");
          const [number, name, status] = label.children;
          const art = cell.querySelector(".album-pocket-art");
          return {
            caption: name.textContent.trim(),
            nameHeight: name.getBoundingClientRect().height,
            edges: [art, number, name, status].map((node) => node.getBoundingClientRect().top),
          };
        }),
      );
    assert.equal(pockets.length, 6);
    for (const cell of pockets.slice(1)) {
      cell.edges.forEach((value, i) =>
        assert.ok(Math.abs(value - pockets[0].edges[i]) < 0.25, "Pocket field across the spine"),
      );
    }
    const longName = pockets.find((cell) => cell.caption === "Dugtrio · Алола");
    assert.ok(longName?.nameHeight > pockets[0].nameHeight * 1.5, "The longer name wraps");
    return;
  }

  const largeText = await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  try {
    assert.equal(await fits(), true, "The narrow album example fits at 200% text");
    const chooser = page.locator(".album-chooser summary");
    await chooser.click();
    assert.equal(await fits(), true, "The open list of albums fits at 200% text");
    await chooser.click();
    await pocket.focus();
    await pocket.press("Enter");
    const details = page.getByRole("dialog");
    await details.waitFor();
    await details.getByText("Wugtrio", { exact: true }).first().waitFor();
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "hidden" });
    assert.equal(await pocket.evaluate((node) => document.activeElement === node), true);
  } finally {
    await largeText.evaluate((node) => node.remove());
  }
}

async function checkAlbumValidation(page) {
  const form = page.locator(".binder-editor");
  const sheets = form.getByLabel("Число листов");
  const rows = form.getByLabel("Ряды");
  const preview = form.getByRole("button", { name: "Открыть предпросмотр" });
  const summary = form.locator(".binder-format-summary");
  const bounds = await preview.boundingBox();
  const getError = async (field) => {
    const id = await field.getAttribute("aria-describedby");
    assert.ok(id, "The invalid field refers to its description");
    return form.locator(`[id="${id}"]`);
  };

  await sheets.fill("999");
  assert.equal(await sheets.getAttribute("aria-invalid"), null);
  assert.equal(await summary.locator("strong").count(), 0);
  await summary.getByText("Вместимость пока не рассчитана").waitFor();
  await sheets.press("Tab");
  assert.equal(await sheets.getAttribute("aria-invalid"), "true");
  assert.match(await (await getError(sheets)).textContent(), /от 1 до 200/);

  await rows.fill("0");
  await rows.press("Enter");
  await page.waitForFunction(() => document.activeElement?.matches('input[name="sheet_count"]'));
  assert.equal(await rows.getAttribute("aria-invalid"), "true");
  assert.match(await (await getError(rows)).textContent(), /от 1 до 10/);
  assert.equal(await sheets.inputValue(), "999");
  assert.equal(await rows.inputValue(), "0");
  assert.equal(await summary.locator(".binder-format-sheet").count(), 0);
  assert.equal(await preview.isEnabled(), true);
  const invalidBounds = await preview.boundingBox();
  assert.equal(invalidBounds.width, bounds.width, "Validation preserves the action width");
  assert.equal(invalidBounds.height, bounds.height, "Validation preserves the action height");

  await sheets.fill("20");
  await rows.fill("1.5");
  assert.equal(await rows.inputValue(), "1.5");
  assert.equal(await rows.getAttribute("aria-invalid"), "true");
  await rows.fill("3");
  assert.equal(await rows.getAttribute("aria-invalid"), null);
  assert.equal(await sheets.getAttribute("aria-invalid"), null);
  await rows.press("ArrowUp");
  assert.equal(await rows.inputValue(), "4");
  await rows.press("ArrowDown");
  assert.equal(await rows.inputValue(), "3");
  await summary.getByText("480", { exact: true }).waitFor();
}

async function checkWorkspaceExamples(page) {
  const writes = [];
  const observe = (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/"))
      writes.push(request.url());
  };
  page.on("request", observe);
  try {
    await page.getByRole("tab", { name: "Поля и фильтры" }).click();
    await page.getByText("Тематические группы", { exact: true }).click();
    await page.getByText("Новая группа", { exact: true }).click();
    const form = page.locator(".theme-group[open] form");
    await form.getByLabel("Название группы").fill("Легендарная пара");
    const search = form.getByRole("searchbox");
    await search.fill("Suicune");
    await form.getByRole("button", { name: /Suicune/ }).click();
    await search.fill("1009, 144");
    await search.press("Enter");
    await form.getByRole("button", { name: "Убрать Articuno из группы" }).click();
    await form.getByRole("button", { name: "Добавить группу" }).click();
    await page.locator(".theme-group > summary").filter({ hasText: "Легендарная пара" }).waitFor();
    await page.getByRole("tab", { name: "Альбом", exact: true }).click();
    await page.getByRole("button", { name: "Настройка размеров" }).click();
    const formatBounds = () =>
      page
        .getByRole("group", { name: "Готовые форматы страницы" })
        .getByRole("button")
        .evaluateAll((buttons) =>
          buttons.map((b) => {
            const { x, y, width } = b.getBoundingClientRect();
            return [x + scrollX, y + scrollY, width];
          }),
        );
    const previousBounds = await formatBounds();
    await page.getByRole("button", { name: "Формат 3 × 4" }).click();
    assert.deepEqual(
      await formatBounds(),
      previousBounds,
      "Preset buttons stay in place when selected",
    );
    assert.equal(await page.locator("[name=cols]").inputValue(), "4");
    assert.equal(await page.locator("[name=rows]").inputValue(), "3");
    await checkAlbumValidation(page);
    await page.getByRole("button", { name: "Открыть предпросмотр" }).click();
    await page.getByRole("heading", { name: "Предпросмотр", exact: true }).waitFor();
    await page.getByRole("button", { name: "Следующие страницы", exact: true }).click();
    assert.equal(await page.locator(".album-spread .album-page").count(), 2);
    const spreadSelect = page.getByRole("combobox", { name: "Открытые страницы" });
    const viewedSpread = await spreadSelect.inputValue();
    const viewSelect = page.getByRole("combobox", { name: "Вид", exact: true });
    const viewedSide = await viewSelect.getByRole("option").last().getAttribute("value");
    await viewSelect.selectOption(viewedSide);
    const inspectedPocket = page.locator(".album-spread .album-pocket button").first();
    const getAddress = async () => {
      await inspectedPocket.press("Enter");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const address = await dialog.locator(".binder-pocket-address").innerText();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      return address;
    };
    const address = await getAddress();
    await page.getByRole("button", { name: "Сохранить раскладку" }).click();
    await page.getByRole("heading", { name: "Сохранённая раскладка" }).waitFor();
    assert.equal(await spreadSelect.inputValue(), viewedSpread);
    assert.equal(await viewSelect.inputValue(), viewedSide);
    assert.equal(await getAddress(), address);
    await page.getByRole("button", { name: "Линия Diglett и Wiglett" }).click();
    const spread = page.locator(".album-spread");
    await spread.getByRole("button", { name: /Wugtrio/ }).waitFor();
    assert.equal(await spread.locator(".album-page").count(), 2);
    const rowEdges = await spread
      .locator(".album-pockets")
      .evaluateAll((pages) =>
        pages.map((page) =>
          [...page.children]
            .filter((_, i) => i % 3 === 0)
            .map((cell) => cell.getBoundingClientRect().top),
        ),
      );
    rowEdges[0].forEach((edge, i) =>
      assert.ok(Math.abs(edge - rowEdges[1][i]) < 1, "Pocket rows must align across the spine"),
    );
    for (const side of await spread.locator(".album-page").all()) {
      const row = side
        .locator(".album-pocket button")
        .filter({ has: page.locator(".album-pocket-label") });
      assert.equal(await row.count(), 3);
      for (const pocket of await row.all())
        assert.match(await pocket.ariaSnapshot(), /button "Ряд 1,/);
    }
    await page.getByRole("tab", { name: "Сканер", exact: true }).click();
    await page.getByRole("button", { name: "Несколько карт в кадре", exact: true }).click();
    const multi = page.locator("[data-scan-review]");
    await multi.getByRole("heading", { name: "Какую карту из кадра сохранить?" }).waitFor();
    assert.equal(await multi.locator("[data-card-choice]").count(), 2);
    assert.equal(await multi.locator(".card-picker-meta").count(), 0);
    await multi.getByRole("button", { name: /Рассмотреть рисунок ディグダ/ }).click();
    await multi.getByRole("button", { name: "Сохранить иллюстрацию", exact: true }).click();
    await page.getByRole("button", { name: "Повтор", exact: true }).click();
    await page.getByRole("button", { name: "Пропустить", exact: true }).click();
    await page.getByRole("button", { name: "Только иллюстрация", exact: true }).click();
    const editionAction = page.getByRole("button", { name: "Уточнить издание", exact: true });
    await editionAction.press("Enter");
    const editions = page.getByRole("dialog", { name: "Уточнить издание" });
    await editions.waitFor();
    await page.keyboard.press("Escape");
    await editions.waitFor({ state: "hidden" });
    assert.equal(await editionAction.evaluate((button) => button === document.activeElement), true);
    assert.equal(
      await page.getByRole("button", { name: "Добавить один экземпляр", exact: true }).count(),
      1,
    );
    assert.equal(await page.locator("video").count(), 0);
    assert.deepEqual(writes, [], "The design guide must not write to the collection");
  } finally {
    page.off("request", observe);
  }
}

async function checkPicker(page, dialog) {
  const search = dialog.getByRole("searchbox");
  assert.equal(await search.evaluate((e) => e === document.activeElement), true);
  const field = dialog.getByRole("combobox");
  const choices = dialog.locator("[data-card-choice]");
  const zooms = dialog.getByRole("button", { name: /^Рассмотреть/ });
  await choices.last().waitFor();
  assert.equal(await choices.count(), pickerCards.length);
  await search.press("End");
  await search.press("ArrowLeft");
  assert.deepEqual(await search.evaluate((e) => [document.activeElement === e, e.selectionStart]), [
    true,
    "Pikachu".length - 1,
  ]);
  await search.press("ArrowDown");
  assert.equal(await search.evaluate((e) => document.activeElement === e), true);
  await field.press("ArrowDown");
  assert.equal(await field.evaluate((e) => document.activeElement === e), true);
  await field.selectOption("");
  await choices.last().waitFor();

  const firstInNextRow = await choices.evaluateAll((buttons) => {
    const tops = buttons.map((button) => button.parentElement.getBoundingClientRect().top);
    return tops.findIndex((top) => top > tops[0] + 1);
  });
  assert.ok(firstInNextRow > 1, "The fixture must display multiple rows and columns");
  const focusedChoice = () =>
    choices.evaluateAll((buttons) => buttons.indexOf(document.activeElement));
  await choices.first().focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await focusedChoice(), firstInNextRow);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focusedChoice(), 0);
  await page.keyboard.press("ArrowRight");
  assert.equal(await focusedChoice(), 1);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focusedChoice(), 0);
  await choices.nth(firstInNextRow - 1).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focusedChoice(), firstInNextRow - 1);
  await page.keyboard.press("End");
  assert.equal(await focusedChoice(), pickerCards.length - 1);
  await page.keyboard.press("Home");
  assert.equal(await focusedChoice(), 0);
  await page.keyboard.press("Tab");
  assert.equal(await zooms.first().evaluate((e) => e === document.activeElement), true);
  await page.keyboard.press("Enter");
  const enlargement = dialog.getByRole("region", { name: "Pikachu 1", exact: true });
  await enlargement.waitFor();
  assert.equal(await page.locator("dialog[open]").count(), 1);
  const compare = enlargement.getByRole("button", { name: "Сравнить выпуски" });
  await compare.click();
  const pair = dialog.getByRole("region", { name: "Сравнение выпусков", exact: true });
  await pair.waitFor();
  assert.equal(await pair.locator(".print-specimen img").count(), 2);
  assert.equal(
    await pair
      .locator(".print-specimen")
      .first()
      .getByRole("button", { name: /Выбрать Pikachu 1 / })
      .count(),
    1,
  );
  await pair.getByRole("combobox").selectOption(pickerCards[4].printing_id);
  await pair
    .locator(".print-specimen")
    .nth(1)
    .getByRole("button", { name: /Выбрать Pikachu 5 / })
    .waitFor();
  const dimensions = await pair.locator(".print-specimen").evaluateAll((nodes) =>
    nodes.map((n) => {
      const { x, y, right } = n.getBoundingClientRect();
      return { x, y, right, view: document.documentElement.clientWidth };
    }),
  );
  assert.ok(dimensions.every((b) => b.x >= 0 && b.right <= b.view));
  if (dimensions[0].view >= 390) assert.equal(dimensions[0].y, dimensions[1].y);
  await page.keyboard.press("Escape");
  assert.equal(await compare.evaluate((node) => node === document.activeElement), true);
  await enlargement.getByRole("button", { name: "Следующий выпуск" }).click();
  const next = dialog.getByRole("region", { name: "Pikachu 2", exact: true });
  await next.getByText("2 из 9").waitFor();
  await page.keyboard.press("Enter");
  await dialog.getByRole("region", { name: "Pikachu 3", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.getByRole("region", { name: "Pikachu 3", exact: true }).waitFor({ state: "hidden" });
  assert.equal(await zooms.first().evaluate((e) => e === document.activeElement), true);
  assert.equal(await search.inputValue(), "Pikachu");
}

async function checkPickerPages(page, dialog) {
  const fullPages = Array.from({ length: 24 }, (_, i) => ({
    ...pickerCards[0],
    printing_id: "fixture/pages/" + i,
    name: "Eevee " + (i + 1),
  }));
  const search = dialog.getByRole("searchbox");
  const handler = (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("q") !== "Eevee") return route.fallback();
    const offset = Number(params.get("offset"));
    return route.fulfill({ json: fullPages.slice(offset, offset + Number(params.get("limit"))) });
  };
  const path = /\/api\/catalog\?/;
  await page.route(path, handler);
  try {
    await search.fill("Eevee");
    const next = dialog.getByRole("button", { name: "Дальше", exact: true });
    const first = dialog.locator("[data-card-choice]").first();
    await next.click();
    await first.getByText("Eevee 13", { exact: true }).waitFor();
    assert.equal(await next.isDisabled(), true);
    assert.equal(await dialog.locator("[data-card-choice]").count(), 12);
    const status = dialog.locator(".card-picker-status");
    assert.ok(await status.evaluate((node) => node === document.activeElement));
    await page.keyboard.press("Tab");
    assert.ok(await first.evaluate((node) => node === document.activeElement));
    await dialog.getByRole("button", { name: "Назад", exact: true }).click();
    await first.getByText("Eevee 1", { exact: true }).waitFor();
  } finally {
    await page.unroute(path, handler);
  }
}

async function checkCollectionRefinement(page) {
  const [current] = pickerCards;
  const alternate = { ...pickerCards[1], painting_id: current.painting_id, language: "ja" };
  const moved = pickerCards[2];
  const third = { ...pickerCards[3], painting_id: current.painting_id, language: "zh-Hans" };
  const copies = [
    {
      id: "fixture-copy",
      painting_id: current.painting_id,
      printing_id: current.printing_id,
      card: current,
    },
  ];
  const edits = [];
  const artQueries = [];
  let canSave = false;
  const routes = new Map([
    ["**/api/copies", (route) => route.fulfill({ json: copies })],
    ["**/api/preferences", (route) => route.fulfill({ json: { split_languages: false } })],
    [
      "**/api/art/printings?*",
      (route) => {
        const query = new URL(route.request().url()).searchParams;
        artQueries.push([query.get("painting"), query.get("q"), query.get("language")]);
        const art = query.get("painting");
        return route.fulfill({
          json: [current, alternate, third, moved].filter(
            (card) =>
              card.painting_id === art &&
              (!query.get("language") || card.language === query.get("language")),
          ),
        });
      },
    ],
    ["**/api/catalog?*", (route) => route.fulfill({ json: [current, alternate, moved] })],
    ["**/api/catalog/image?*fixture*", (route) => route.fulfill({ status: 404 })],
    [
      "**/api/copies/edit",
      (route) => {
        const edit = route.request().postDataJSON();
        edits.push(edit);
        if (!canSave)
          return route.fulfill({ json: { error: "Не удалось уточнить выпуск." }, status: 409 });
        const card = [alternate, moved].find((item) => item.printing_id === edit.printing_id);
        copies[0] = {
          ...copies[0],
          painting_id: card.painting_id,
          printing_id: card.printing_id,
          language: card.language,
          card,
        };
        return route.fulfill({ json: copies[0] });
      },
    ],
  ]);
  for (const [pattern, handler] of routes) await page.route(pattern, handler);
  try {
    await page.reload();
    const tile = page.locator(".collection-card").first();
    await tile.press("Enter");
    const stack = page.getByRole("dialog", { name: current.name, exact: true });
    const refine = stack.getByRole("button", { name: "Уточнить выпуск", exact: true });
    await refine.press("Enter");
    const edition = page.getByRole("dialog", { name: "Уточнить выпуск", exact: true });
    const search = edition.getByRole("searchbox");
    await edition
      .getByRole("heading", { name: "Уточнить выпуск" })
      .and(page.locator(":focus"))
      .waitFor();
    const filters = edition.getByRole("button", { name: "Фильтры" });
    assert.equal(await filters.getAttribute("aria-expanded"), "false");
    assert.equal(await search.count(), 0);
    const sameArt = edition.getByRole("button", { name: "Эта иллюстрация", exact: true });
    const fullCatalog = edition.getByRole("button", { name: "Весь каталог", exact: true });
    assert.equal(await sameArt.getAttribute("aria-pressed"), "true");
    const selected = edition.locator("[data-card-choice][aria-pressed=true]");
    await selected.waitFor();
    assert.match(await selected.innerText(), /Pikachu 1/);
    const choices = edition.locator("[data-card-choice]");
    assert.equal(await choices.count(), 3);
    assert.deepEqual(artQueries[0], [current.painting_id, "", null]);
    const insideBody = () =>
      choices.evaluateAll((items) => {
        const body = items[0].closest(".modal-card-body").getBoundingClientRect();
        return items.filter((item) => {
          const card = item.getBoundingClientRect();
          return card.top >= body.top - 1 && card.bottom <= body.bottom + 1;
        }).length;
      });
    assert.ok((await insideBody()) >= 2, "Two full printings fit before any scrolling");
    const scopeBounds = await Promise.all([sameArt.boundingBox(), fullCatalog.boundingBox()]);
    assert.ok(Math.abs(scopeBounds[0].y - scopeBounds[1].y) < 1, "The scope buttons share one row");

    const baseFontSize = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    const largeText = await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    try {
      await page.waitForFunction(
        (fontSize) =>
          parseFloat(getComputedStyle(document.documentElement).fontSize) >= fontSize * 1.8,
        baseFontSize,
      );
      assert.ok(
        await filters.evaluate((node) => {
          const body = node.closest(".modal-card-body");
          return body.scrollWidth <= body.clientWidth + 1;
        }),
        "The scoped dialog fits horizontally at 200% text",
      );
      const heading = edition.getByRole("heading", { name: "Уточнить выпуск" });
      assert.ok(
        await heading.evaluate((node) => {
          const word = new Range();
          word.selectNodeContents(node);
          word.setEnd(node.firstChild, "Уточнить".length);
          return word.getClientRects().length === 1;
        }),
        "The first word in the dialog title stays whole at 200% text",
      );
    } finally {
      await largeText.evaluate((node) => node.remove());
    }

    await filters.press("Enter");
    assert.equal(await filters.getAttribute("aria-expanded"), "true");
    const language = edition.getByRole("combobox", { name: "Язык карты" });
    await language.selectOption("ja");
    await choices.filter({ hasText: alternate.name }).waitFor();
    await filters.press("Enter");
    assert.equal(await filters.getAttribute("aria-expanded"), "false");
    await edition.locator(".card-picker-active-filters").getByText("Японский").waitFor();
    await filters.and(page.locator(":focus")).waitFor();
    assert.equal(await search.count(), 0);
    assert.equal(await choices.count(), 1);
    await filters.press("Enter");
    await language.selectOption("");
    await search.fill(current.name);

    const zoom = edition.getByRole("button", { name: /Рассмотреть Pikachu 2/ });
    await zoom.press("Enter");
    await edition.getByRole("region", { name: alternate.name, exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await zoom.and(page.locator(":focus")).waitFor();
    assert.equal(await search.inputValue(), current.name);
    await page.keyboard.press("Escape");
    await edition.waitFor({ state: "hidden" });
    await refine.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Escape");
    await stack.waitFor({ state: "hidden" });
    await tile.and(page.locator(":focus")).waitFor();
    assert.deepEqual(edits, []);

    await tile.press("Enter");
    await refine.press("Enter");
    assert.equal(await filters.getAttribute("aria-expanded"), "false");
    assert.equal(await search.count(), 0);
    const newEdition = edition.locator("[data-card-choice]").filter({ hasText: alternate.name });
    await newEdition.press("Enter");
    await edition.getByRole("alert").filter({ hasText: "Не удалось уточнить выпуск." }).waitFor();
    assert.equal(await search.count(), 0);
    canSave = true;
    await newEdition.press("Enter");
    await edition.waitFor({ state: "hidden" });
    const updatedStack = page.getByRole("dialog", { name: alternate.name, exact: true });
    await updatedStack.getByRole("status").filter({ hasText: "Издание исправлено." }).waitFor();
    await updatedStack.getByText("2/9").waitFor();
    const updatedRefine = updatedStack.getByRole("button", {
      name: "Уточнить выпуск",
      exact: true,
    });
    await updatedRefine.and(page.locator(":focus")).waitFor();
    assert.deepEqual(
      edits,
      Array(2).fill({ id: copies[0].id, printing_id: alternate.printing_id }),
    );
    await page.keyboard.press("Escape");
    await tile.and(page.locator(":focus")).waitFor();

    await tile.press("Enter");
    await updatedRefine.press("Enter");
    assert.equal(await sameArt.getAttribute("aria-pressed"), "true");
    await fullCatalog.press("Enter");
    assert.equal(await fullCatalog.getAttribute("aria-pressed"), "true");
    await search.waitFor();
    await fullCatalog.and(page.locator(":focus")).waitFor();
    assert.equal(await search.inputValue(), alternate.name);
    await edition.locator("[data-card-choice]").filter({ hasText: moved.name }).press("Enter");
    await edition.waitFor({ state: "hidden" });
    const destination = page.getByRole("dialog", { name: moved.name, exact: true });
    await destination.getByText("3/9").waitFor();
    await destination
      .getByRole("button", { name: "Уточнить выпуск", exact: true })
      .and(page.locator(":focus"))
      .waitFor();
    assert.deepEqual(edits.at(-1), { id: copies[0].id, printing_id: moved.printing_id });
    await page.keyboard.press("Escape");
    await page
      .getByRole("searchbox", { name: "Поиск по коллекции" })
      .and(page.locator(":focus"))
      .waitFor();

    copies[0] = {
      ...copies[0],
      painting_id: "manual-stack",
      card: { ...moved, painting_id: null },
    };
    const previousArtQueries = artQueries.length;
    await page.reload();
    await tile.press("Enter");
    await destination.getByRole("button", { name: "Уточнить выпуск", exact: true }).press("Enter");
    await edition.locator("[data-card-choice]").filter({ hasText: moved.name }).waitFor();
    assert.equal(await sameArt.count(), 0);
    assert.equal(artQueries.length, previousArtQueries);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  } finally {
    for (const [pattern, handler] of routes) await page.unroute(pattern, handler);
  }
}

try {
  for (const [screen, width, height] of [
    ["desktop", 1360, 900],
    ["mobile", 390, 844],
    ["narrow", 320, 740],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.setDefaultNavigationTimeout(20000);
    let pageTitleSize;
    for (const name of [
      "collection",
      "scan",
      "pokedex",
      "binder",
      "design",
      "connect",
      "measure",
    ]) {
      if (name === "binder")
        await page.route("**/api/album", (route) =>
          route.request().method() === "GET"
            ? route.fulfill({ json: { albums: [], mode: "family", layout: null } })
            : route.abort(),
        );
      await page.goto(new URL("/" + name, base).href);
      await page.locator("main h1").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const titleStyle = await page
        .locator("main h1")
        .first()
        .evaluate((h) => {
          const style = getComputedStyle(h);
          return { size: style.fontSize, tracking: style.letterSpacing, family: style.fontFamily };
        });
      pageTitleSize ??= titleStyle.size;
      assert.equal(titleStyle.size, pageTitleSize, screen + " " + name + " heading size");
      assert.ok(["normal", "0px"].includes(titleStyle.tracking), name + " heading spacing");
      assert.match(titleStyle.family, /Rubik/);
      if (name === "collection")
        await page.waitForFunction(
          () => !document.querySelector(".collection-count")?.textContent.includes("Загрузка"),
        );
      if (name === "pokedex") {
        await page.locator("main button").first().waitFor({ state: "attached" });
        const nextPage = page
          .getByRole("navigation", { name: "Страницы списка" })
          .getByRole("button", { name: "Дальше" });
        if (width <= 390 && (await nextPage.isVisible())) {
          await nextPage.press("Enter");
          await page.locator(".card-desk-grid button:first-child:focus").waitFor();
          const first = await page.locator(".card-desk-grid button").first().boundingBox();
          assert.ok(
            first.y >= 0 && first.y < height / 2,
            "New page starts with its first species in view",
          );
        }
      }
      if (name === "collection" && width === 320) {
        const labels = await page
          .locator(".mobile-nav .workspace-tab span")
          .evaluateAll((spans) =>
            spans.map((span) => span.offsetHeight / parseFloat(getComputedStyle(span).lineHeight)),
          );
        assert.ok(
          labels.length === 4 && labels.every((lines) => lines < 1.1),
          "Each section name fits on one line",
        );
      }
      await page.locator("main img").evaluateAll(async (images) => {
        const visible = images.filter((image) => {
          const box = image.getBoundingClientRect();
          return box.height > 0 && box.top < innerHeight && box.bottom > 0;
        });
        await Promise.race([
          Promise.all(visible.map((image) => image.decode().catch(() => {}))),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      const report = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      if (overflow || report.violations.length) {
        issues += 1;
        console.error(
          JSON.stringify({
            name,
            screen,
            overflow,
            violations: report.violations.map((v) => ({
              id: v.id,
              targets: v.nodes.slice(0, 5).map((n) => n.target),
            })),
          }),
        );
      }
      if (name === "design") {
        await page.route(/\/api\/catalog\?/, (route) => route.fulfill({ json: pickerCards }));
        await page.route(/\/api\/catalog\/image\?.*fixture/, (route) =>
          route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
          }),
        );
        await page.getByRole("tab", { name: "Окна и состояния" }).click();
        const opener = page.getByRole("button", { name: "Выбрать из каталога", exact: true });
        await opener.click();
        const dialog = page.getByRole("dialog", { name: "Выбор из каталога" });
        await dialog.waitFor();
        await checkPicker(page, dialog);
        await checkPickerPages(page, dialog);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden", timeout: 2000 });
        assert.equal(await opener.evaluate((e) => e === document.activeElement), true);
        await page.getByRole("tab", { name: "Кнопки", exact: true }).click();
        await page.unroute(/\/api\/catalog\?/);
        await page.unroute(/\/api\/catalog\/image\?.*fixture/);
        if (screen === "mobile") {
          await checkWorkspaceExamples(page);
          await page.getByRole("tab", { name: "Кнопки", exact: true }).click();
        } else {
          await checkBinderSpread(page, screen === "narrow");
          await page.getByRole("tab", { name: "Кнопки", exact: true }).click();
        }
      }
      if (dir && name !== "connect")
        await page.screenshot({ path: path.join(dir, screen + "-" + name + ".png") });
      if (name === "binder") {
        await checkFirstAlbum(page);
        await page.unroute("**/api/album");
      }
      if (name === "collection" && width <= 390) await checkCollectionRefinement(page);
      if (name === "scan") {
        await page.evaluate(() => {
          navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException("Permission denied", "NotAllowedError");
          };
        });
        const start = page.getByRole("button", { name: "Включить камеру" });
        await start.press("Enter");
        const notice = page.getByRole("alert").filter({ hasText: "Разреши доступ к камере" });
        await notice.waitFor();
        assert.ok(await start.isVisible(), "Camera permission errors leave retry available");
        assert.ok(await page.getByRole("button", { name: "Найти вручную" }).isVisible());
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
}
if (issues) process.exitCode = 1;
