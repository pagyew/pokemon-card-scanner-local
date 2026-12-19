import assert from "node:assert/strict";
import { expect } from "@playwright/test";

const fixtures = [
  ["Eevee", [133]],
  ["Pikachu", [25]],
  ["Unknown", []],
  ["Bulbasaur", [1]],
].map(([name, species_ids], index) => ({
  printing_id: `fixture/batch/${index + 1}`,
  painting_id: `fixture-batch-${index + 1}`,
  name,
  species_ids,
  number: `${index + 1}/100`,
  language: "en",
  set_name: "Fixture",
}));

export async function checkScanBatch(page) {
  const [eevee, pikachu, unknown, existing] = fixtures;
  const copies = [{ ...existing, card: existing, id: "batch-copy-0" }];
  const savedSessions = [];
  const endedSessions = [];
  let sessionCount = 0;
  const api = "**/api/**";
  const handler = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      switch (url.pathname) {
        case "/api/status":
          return route.fulfill({ json: { scanner: true, model_state: "ready" } });
        case "/api/catalog":
          return route.fulfill({
            json: fixtures.filter(({ name }) => name === url.searchParams.get("q")),
          });
        case "/api/catalog/image":
          return route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"/>',
          });
        case "/api/copies":
          return route.fulfill({ json: copies });
        case "/api/preferences":
          return route.fulfill({ json: {} });
        case "/api/scan-batches":
          return route.fulfill({
            json: {
              sessions: [
                { id: "all-removed", device: "phone", started_at_ms: 3000, copy_ids: ["deleted"] },
                {
                  id: "batch-2",
                  device: "desktop",
                  started_at_ms: 2000,
                  copy_ids: ["batch-copy-4"],
                },
                {
                  id: "batch-1",
                  device: "phone",
                  started_at_ms: 1000,
                  copy_ids: ["batch-copy-1", "deleted", "batch-copy-2", "batch-copy-3"],
                },
              ],
            },
          });
        case "/api/copies/count": {
          const printing = url.searchParams.get("printing_id");
          return route.fulfill({
            json: { count: copies.filter(({ printing_id }) => printing_id === printing).length },
          });
        }
        default:
          return route.abort();
      }
    }
    if (request.method() !== "POST") return route.abort();
    if (url.pathname === "/api/scan-sessions")
      return route.fulfill({ json: { session: { id: `batch-${++sessionCount}` } } });
    if (/^\/api\/scan-sessions\/batch-\d+\/end$/u.test(url.pathname)) {
      endedSessions.push(url.pathname.split("/")[3]);
      return route.fulfill({ json: {} });
    }
    if (url.pathname === "/api/scan")
      return route.fulfill({
        json: { status: "exact", candidates: [sessionCount === 1 ? pikachu : unknown] },
      });
    if (url.pathname.endsWith("/events")) return route.fulfill({ json: {} });
    if (url.pathname !== "/api/copies") return route.abort();
    const body = request.postDataJSON();
    const card = fixtures.find(({ printing_id }) => printing_id === body.printing_id);
    const count = copies.filter(({ printing_id }) => printing_id === body.printing_id).length;
    if (count && !body.allow_duplicate)
      return route.fulfill({
        json: { disposition: "confirm_duplicate", duplicate_count: count, match: "printing" },
      });
    const copy = { ...card, card, id: `batch-copy-${copies.length}` };
    copies.unshift(copy);
    savedSessions.push(url.searchParams.get("scan_session"));
    return route.fulfill({ json: copy });
  };
  await page.route(api, handler);
  try {
    await page.reload();
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 480;
        const context = canvas.getContext("2d");
        const stream = canvas.captureStream(30);
        const timer = setInterval(() => {
          if (stream.active) context.fillRect(0, 0, canvas.width, canvas.height);
          else clearInterval(timer);
        }, 33);
        return stream;
      };
    });

    const start = page.getByRole("button", { name: "Включить камеру", exact: true });
    const finder = page.getByRole("button", { name: "Найти вручную", exact: true });
    const search = page.getByRole("dialog", { name: "Добавить из каталога", exact: true });
    const result = page.getByRole("dialog", { name: "Карты сеанса", exact: true });
    const close = (dialog) => dialog.getByRole("button", { name: "Закрыть", exact: true }).click();

    async function add(card, count, duplicate = false) {
      await finder.click();
      await search.getByRole("searchbox").fill(card.name);
      await search.getByRole("button", { name: new RegExp(`^Рассмотреть ${card.name}`) }).click();
      await search.getByRole("button", { name: /^Добавить в коллекцию/ }).click();
      if (duplicate) await search.getByRole("button", { name: "Добавить экземпляр" }).click();
      await expect(
        search.getByRole("status").filter({ hasText: /Добавлено: 1 экз\./u }),
      ).toBeVisible();
      await expect(search.getByText(`В коллекции: ${count} экз.`, { exact: true })).toBeVisible();
      await close(search);
      await expect(search).toBeHidden();
    }

    async function expectRows(expected) {
      await expect(result).toBeVisible();
      const rows = result.locator("[data-dex-number]");
      await expect(rows).toHaveCount(expected.length);
      assert.deepEqual(
        await rows.evaluateAll((elements) =>
          elements.map((row) => [row.dataset.dexNumber, row.dataset.scanPosition]),
        ),
        expected,
      );
    }
    async function finish(expected) {
      await page.getByRole("button", { name: /^Завершить/u }).click();
      await expectRows(expected);
      await close(result);
      await expect(result).toBeHidden();
      await expect(start).toBeVisible();
    }

    await start.click();
    await expect(page.getByRole("button", { name: "Снять кадр вручную" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeVisible();
    await add(eevee, 1);
    const shutter = page.getByRole("button", { name: "Снять кадр вручную" });
    const confirm = page.getByRole("button", { name: "Карта верна", exact: true });
    await shutter.click();
    await confirm.click();
    await add(eevee, 2, true);
    const sorted = [
      ["25", "2"],
      ["133", "1"],
      ["133", "3"],
    ];
    await finish(sorted);

    await start.click();
    await expect(page.getByRole("button", { name: "Снять кадр вручную" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeVisible();
    await shutter.click();
    await expect(confirm).toBeVisible();
    await page.getByRole("button", { name: /^Завершить/u }).click();
    await expect(result).toBeHidden();
    await confirm.click();
    await expectRows([["unknown", "1"]]);
    await close(result);
    assert.deepEqual(savedSessions, ["batch-1", "batch-1", "batch-1", "batch-2"]);
    await expect.poll(() => endedSessions).toEqual(["batch-1", "batch-2"]);

    await page.goto(new URL("/collection", page.url()).href);
    const archive = page.getByRole("button", { name: "Сеансы", exact: true });
    await archive.click();
    const select = result.getByRole("combobox", { name: "Сеанс сканирования" });
    await expect(select.locator("option")).toHaveCount(2);
    await expectRows([["unknown", "1"]]);
    await select.selectOption("batch-1");
    await expectRows(sorted);
    await expect(result.getByText("Добавлена 2-й", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(result).toBeHidden();
    await expect(archive).toBeFocused();
  } catch (error) {
    // Keep interception active while the page tears down a possibly open session.
    await page.close();
    throw error;
  }
  await page.unroute(api, handler);
}
