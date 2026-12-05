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
      assert.match(titleStyle.family, /Source Sans 3/);
      if (name === "collection")
        await page.waitForFunction(
          () => !document.querySelector(".collection-count")?.textContent.includes("Загрузка"),
        );
      if (name === "pokedex")
        await page.locator("main button").first().waitFor({ state: "attached" });
      await page.locator("main img").evaluateAll(async (images) => {
        await Promise.all(images.slice(0, 12).map((i) => i.decode().catch(() => {})));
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
        await page.getByRole("tab", { name: "Окна и состояния" }).click();
        const opener = page.getByRole("button", { name: "Выбрать из каталога", exact: true });
        await opener.click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        assert.equal(
          await dialog.locator("input").evaluate((e) => e === document.activeElement),
          true,
        );
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden", timeout: 2000 });
        assert.equal(await opener.evaluate((e) => e === document.activeElement), true);
        await page.getByRole("tab", { name: "Кнопки", exact: true }).click();
      }
      if (dir && name !== "connect")
        await page.screenshot({ path: path.join(dir, screen + "-" + name + ".png") });
    }
    await context.close();
  }
} finally {
  await browser.close();
}
if (issues) process.exitCode = 1;
