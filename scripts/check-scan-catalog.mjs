import assert from "node:assert/strict";
import { expect } from "@playwright/test";

export async function checkScanCatalog(page) {
  const pikachu = {
    printing_id: "fixture/scan/001",
    painting_id: "fixture-scan-pikachu",
    name: "Pikachu",
    number: "001/100",
    language: "en",
    set_name: "Fixture",
  };
  const eevee = {
    ...pikachu,
    printing_id: "fixture/scan/002",
    painting_id: "fixture-scan-eevee",
    name: "Eevee",
    number: "002/100",
  };
  let copies = [];
  const writes = [];
  const saved = new Map();
  const answer = Promise.withResolvers();
  const error = "Не удалось записать экземпляр.";
  const api = "**/api/**";
  const handler = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      switch (url.pathname) {
        case "/api/status":
          return route.fulfill({ json: { scanner: false } });
        case "/api/catalog": {
          const term = url.searchParams.get("q");
          return route.fulfill({ json: [pikachu, eevee].filter((card) => card.name === term) });
        }
        case "/api/catalog/image":
          return route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"/>',
          });
        case "/api/copies":
          return route.fulfill({ json: copies });
        case "/api/copies/count": {
          const printing = url.searchParams.get("printing_id");
          const count = copies.filter(({ printing_id }) => printing_id === printing).length;
          return route.fulfill({ json: { count } });
        }
        default:
          return route.abort();
      }
    }
    const body = request.postDataJSON();
    writes.push({ path: url.pathname, body });
    if (url.pathname === "/api/copies/remove") {
      const removed = copies.some(({ id }) => id === body.id);
      copies = copies.filter(({ id }) => id !== body.id);
      return route.fulfill({ json: { removed } });
    }
    if (url.pathname !== "/api/copies") return route.abort();
    if (writes.length === 1) {
      await answer.promise;
      return route.fulfill({ status: 409, json: { error } });
    }
    const card = [pikachu, eevee].find(({ printing_id }) => printing_id === body.printing_id);
    if (!saved.has(body.request_id)) {
      const copy = { ...card, card, id: `fixture-copy-${writes.length}` };
      copies = [copy, ...copies];
      saved.set(body.request_id, copy);
    }
    const attempts = writes.filter(({ body: write }) => write.request_id === body.request_id);
    if (card === eevee && attempts.length <= 2)
      return route.fulfill({ status: 503, json: { error: "Ответ потерян." } });
    return route.fulfill({ json: saved.get(body.request_id) });
  };
  await page.route(api, handler);
  try {
    await page.reload();
    await page
      .getByText("Для распознавания подготовь данные на компьютере", { exact: false })
      .waitFor();
    const opener = page.getByRole("button", { name: "Найти вручную", exact: true });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Добавить из каталога", exact: true });
    const search = dialog.getByRole("searchbox");
    const add = dialog.getByRole("button", { name: /^Добавить в коллекцию/ });
    const undo = dialog.getByRole("button", { name: "Отменить добавление", exact: true });
    const status = (text) => dialog.getByRole("status").filter({ hasText: text });
    const counter = (count) => dialog.getByText(`В коллекции: ${count} экз.`, { exact: true });

    await expect(search).toBeFocused();
    await search.fill(pikachu.name);
    const result = dialog.getByRole("button", { name: /^Рассмотреть Pikachu/ });
    await result.waitFor();
    await expect(add).toHaveCount(0);
    await result.click();
    const preview = dialog.getByRole("region", { name: pikachu.name, exact: true });
    await preview.waitFor();
    await preview.locator("img").click();
    assert.deepEqual(writes, [], "Opening and viewing a printing must not save it");
    await expect(counter(0)).toBeVisible();

    await add.click();
    await expect(status("Сохраняем…")).toBeVisible();
    await expect(add).toBeDisabled();
    answer.resolve();
    await expect(dialog.getByRole("alert").filter({ hasText: error })).toBeVisible();
    await expect(preview).toBeVisible();
    await expect(counter(0)).toBeVisible();

    await add.click();
    const receipt = status(/Добавлено: 1 экз\..*Pikachu.*001\/100.*Fixture/u);
    await expect(receipt).toBeVisible();
    await expect(counter(1)).toBeVisible();
    // The desktop and mobile layouts tested here use standard text size.
    await expect(preview.locator("img")).toBeInViewport({ ratio: 1 });
    await expect(receipt).toBeInViewport({ ratio: 1 });
    await expect(undo).toBeInViewport({ ratio: 1 });
    assert.deepEqual(
      writes.map(({ path, body }) => [path, body.printing_id, body.art_only]),
      Array(2).fill(["/api/copies", pikachu.printing_id, false]),
    );
    assert.equal(copies.length, 1, "A retry after rejection leaves one physical copy");
    const [{ id }] = copies;
    await undo.click();
    await expect(counter(0)).toBeVisible();
    assert.deepEqual(writes.at(-1), { path: "/api/copies/remove", body: { id } });
    assert.deepEqual(copies, []);

    await dialog.getByRole("button", { name: "К результатам", exact: true }).click();
    await expect(search).toHaveValue(pikachu.name);
    await search.fill(eevee.name);
    await dialog.getByRole("button", { name: /^Рассмотреть Eevee/ }).click();
    await add.click();
    const retry = dialog.getByRole("button", { name: /Повторить сохранение/ });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(status(/Добавлено: 1 экз\..*Eevee.*002\/100.*Fixture/u)).toBeVisible();
    const retries = writes.slice(3);
    assert.equal(retries.length, 3);
    assert.ok(retries[0].body.request_id);
    assert.deepEqual(
      retries,
      Array(3).fill(retries[0]),
      "A lost response must retry the same write",
    );
    assert.equal(copies.length, 1);
    assert.equal(copies[0].printing_id, eevee.printing_id);
    await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  } finally {
    answer.resolve();
    await page.unroute(api, handler);
  }
}
