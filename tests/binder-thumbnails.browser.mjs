import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const base = new URL(process.env.POKELOCAL_TEST_URL ?? "http://127.0.0.1:8786");
assert.ok(["localhost", "127.0.0.1"].includes(base.hostname), "Use a local browser test server.");
const artwork = await sharp({
  create: { width: 126, height: 176, channels: 3, background: "#e8d4af" },
})
  .png()
  .toBuffer();
const sample = [
  ["Leafeon", 470],
  ["Pikachu · V-UNION с подписью", 25],
  ["Diglett", 50],
  ["Articuno", 144],
];

function example(cols) {
  const album = { id: "test", name: "Тестовый альбом", rows: 3, cols, sides: 2, sheet_count: 2 };
  const pages = Array.from({ length: 4 }, (_, page) => ({
    ...album,
    number: page + 1,
    sheet: Math.floor(page / 2) + 1,
    slots: Array.from({ length: 3 * cols }, (_, i) => {
      const [name, dex_number] = sample[(i % cols) % sample.length];
      return {
        col: (i % cols) + 1,
        row: Math.floor(i / cols) + 1,
        reserved: i >= cols && i < 2 * cols,
        target:
          i < cols
            ? {
                id: `${page}-${i}`,
                name,
                dex_number,
                status: "collected",
                printing_id: `test/binder/${i}`,
              }
            : null,
      };
    }),
  }));
  return {
    albums: [album],
    mode: "family",
    layout: {
      albums: [{ ...album, pages, spreads: [{ pages: [1] }, { pages: [2, 3] }, { pages: [4] }] }],
      overflow: [],
      counts: { placed: 4 * cols, targets: 4 * cols, capacity: 12 * cols },
    },
  };
}

async function checkFirstAlbumEditor(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true });
  try {
    await page.route("**/api/album", (route) =>
      route.fulfill({ json: { albums: [], mode: "family", layout: null } }),
    );
    await page.goto(new URL("/binder", base).href);
    await page.addStyleTag({ content: "html {font-size:200% !important}" });
    await page.getByRole("button", { name: "Задать размеры", exact: true }).click();
    await page.locator("[data-album-name]:focus").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const clipped = await page
      .locator(".binder-config-body, .binder-editor-actions, .binder-editor-actions button")
      .evaluateAll((controls) =>
        controls
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      );
    assert.deepEqual(clipped, [], "Editor controls and actions fit at 320px with 200% text");
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  await checkFirstAlbumEditor(browser);
  for (const [width, cols, zoom, scroll] of [
    [320, 3, 100, false],
    [390, 4, 100, false],
    [320, 4, 200, true],
    [390, 4, 200, true],
    [390, 6, 100, true],
    [1360, 4, 100, false],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    try {
      await page.route(/\/api\//, (route) => {
        if (route.request().method() !== "GET") return route.abort();
        const { pathname } = new URL(route.request().url());
        if (pathname === "/api/album") return route.fulfill({ json: example(cols) });
        if (pathname === "/api/catalog/image")
          return route.fulfill({ body: artwork, contentType: "image/png" });
        if (pathname === "/api/catalog") return route.fulfill({ json: [] });
        return route.fallback();
      });
      await page.goto(new URL("/binder", base).href);
      await page.getByRole("heading", { name: "Сохранённая раскладка" }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (zoom === 200) await page.addStyleTag({ content: "html {font-size:200% !important}" });
      await page.getByRole("button", { name: "Следующие страницы" }).click();
      const book = page.locator(".album-spread.album-facing");
      const pocket = book.getByRole("button", { name: /Ряд 1, карман 2.*Pikachu/ }).last();
      await book
        .locator("img")
        .evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
      const measurements = await book.evaluate((node) => {
        const rect = (element) => element.getBoundingClientRect();
        const wrapper = node.parentElement;
        const row = [...node.querySelectorAll(".album-pocket:not(.album-pocket-empty)")];
        return {
          body: document.documentElement.scrollWidth,
          viewport: innerWidth,
          outerScroll: wrapper.scrollWidth - wrapper.clientWidth,
          innerScroll: [...node.querySelectorAll(".album-pocket-scroll")].some(
            (sheet) => sheet.scrollWidth > sheet.clientWidth + 1,
          ),
          contains: row.every((cell) => {
            const art = cell.querySelector(".album-pocket-art");
            const picture = rect(art.querySelector("img"));
            const button = rect(art.closest("button"));
            const index = cell.querySelector(".album-pocket-index");
            return (
              picture.width >= 28 &&
              picture.left >= button.left - 1 &&
              picture.right <= button.right + 1 &&
              Math.abs(picture.bottom - rect(art).bottom) < 1 &&
              (!index.offsetHeight ||
                (rect(index).top >= picture.bottom && index.scrollWidth <= index.clientWidth + 1))
            );
          }),
          aligned: row.every(
            (cell) =>
              Math.abs(
                rect(cell.querySelector(".album-pocket-art")).top -
                  rect(row[0].querySelector(".album-pocket-art")).top,
              ) < 1,
          ),
        };
      });
      assert.equal(measurements.body, measurements.viewport);
      assert.equal(measurements.outerScroll > 1, scroll);
      assert.equal(measurements.innerScroll, false);
      assert.equal(measurements.contains, true);
      assert.equal(measurements.aligned, true);
      if (scroll) {
        const region = page.getByRole("region", { name: "Страницы альбома", exact: true });
        await region.focus();
        await region.press("ArrowRight");
        await page.waitForFunction(
          () => document.querySelector(".binder-spread-scroll").scrollLeft > 0,
        );
      }
      await pocket.press("Enter");
      const dialog = page.getByRole("dialog", { name: /Pikachu/ });
      await dialog.getByText(/страница 3 · ряд 1, карман 2/).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await pocket.evaluate((button) => document.activeElement === button), true);
      await page.getByRole("combobox", { name: "Вид", exact: true }).selectOption("3");
      const zoomedPage = page.locator(".album-spread:not(.album-facing)");
      assert.equal(await zoomedPage.locator(".album-page").count(), 1);
      await zoomedPage.getByRole("heading", { name: "Страница 3", exact: true }).waitFor();
      if (width === 320 && zoom === 200) {
        const numbers = zoomedPage.locator(".album-pocket-index");
        await numbers.first().waitFor();
        const size = await numbers.evaluateAll((items) =>
          items.map((item) => [item.offsetHeight, item.scrollWidth, item.clientWidth]),
        );
        assert.equal(size.length, cols);
        assert.ok(
          size.every(([height, painted, width]) => height > 0 && painted <= width + 1),
          JSON.stringify(size),
        );
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
