import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import sharp from "sharp";

const base = new URL(process.env.POKELOCAL_TEST_URL ?? "http://127.0.0.1:8786");
assert.ok(["localhost", "127.0.0.1"].includes(base.hostname), "Use a local browser test server.");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const mobile of [true, false]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    try {
      await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 1280;
          canvas.height = 720;
          const paint = canvas.getContext("2d");
          const draw = () => {
            paint.fillStyle = "#30445a";
            paint.fillRect(0, 0, canvas.width, canvas.height);
          };
          draw();
          const stream = canvas.captureStream(30);
          const ticker = setInterval(() => {
            if (stream.active) draw();
            else clearInterval(ticker);
          }, 33);
          return stream;
        };
      });
      await page.route(/\/api\/scan\?/, (route) =>
        route.fulfill({ json: { status: "unknown", candidates: [], reason: "no_card" } }),
      );
      await page.route("**/api/scan-sessions", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ json: { session: { id: "camera-framing" } } })
          : route.fallback(),
      );
      await page.route("**/api/scan-sessions/camera-framing/**", (route) =>
        route.fulfill({ json: {} }),
      );
      await page.goto(new URL("/scan", base).href);

      const settings = page.getByRole("button", { name: "Настройки", exact: true });
      const framing = page.getByRole("combobox", { name: "Кадр камеры" });
      const video = page.locator("video[aria-label='Изображение с камеры']");
      const finder = page.locator(".scanner-finder");
      const start = () => page.getByRole("button", { name: "Включить камеру" }).click();
      const select = async (label) => {
        await settings.click();
        await framing.selectOption({ label });
        await page.keyboard.press("Escape");
        await expect(framing).toBeHidden();
        await expect(settings).toBeFocused();
      };
      const checkFrame = async (fit) => {
        await expect(video).toBeVisible();
        await expect(video).toHaveCSS("object-fit", fit);
        const view = await video.boundingBox();
        const guide = await finder.boundingBox();
        assert.ok(view && guide, "The camera and finder are visible");
        if (mobile && fit === "contain") {
          const height = Math.min(view.height, (view.width * 720) / 1280);
          assert.ok(Math.abs(guide.y + guide.height / 2 - (view.y + view.height / 2)) <= 1);
          assert.ok(guide.height <= 0.75 * height + 1, "The finder fits inside the camera image");
        }
        return view;
      };
      const checkCapture = async (fit) => {
        const view = await checkFrame(fit);
        const shutter = page.getByRole("button", { name: "Снять кадр вручную" });
        const [request] = await Promise.all([
          page.waitForRequest((request) => {
            const url = new URL(request.url());
            return url.pathname === "/api/scan" && url.searchParams.get("entry") === "manual";
          }),
          shutter.click(),
        ]);
        const { width, height } = await sharp(request.postDataBuffer()).metadata();
        const scale = fit === "cover" ? Math.max(view.width / 1280, view.height / 720) : 1;
        const expected = fit === "cover" ? [view.width / scale, view.height / scale] : [1280, 720];
        assert.ok(
          Math.abs(width - expected[0]) <= 1 && Math.abs(height - expected[1]) <= 1,
          `${fit} capture ${width}×${height}, expected ${expected.map(Math.round).join("×")}`,
        );
        await page.getByRole("button", { name: "Пропустить", exact: true }).click();
      };

      await start();
      await settings.click();
      await expect(framing).toHaveValue("auto");
      await settings.click();
      await checkCapture("contain");

      await select("Весь кадр");
      await checkCapture("contain");
      await select("Заполнить экран");
      await checkCapture("cover");

      await page.reload();
      await start();
      await settings.click();
      await expect(framing).toHaveValue("cover");
      await settings.click();
      await checkFrame("cover");

      if (mobile) {
        await select("Автоматически");
        await checkFrame("contain");
        await page.setViewportSize({ width: 844, height: 390 });
        await checkCapture("cover");
        await select("Весь кадр");
        await checkCapture("contain");
      }
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
