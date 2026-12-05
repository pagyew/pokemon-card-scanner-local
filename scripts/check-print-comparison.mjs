import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const base = new URL(process.env.POKELOCAL_TEST_URL || "http://127.0.0.1:8786");
if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw Error("Use an isolated local app.");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({
    viewport: { width: 320, height: 740 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  await page.goto(new URL("/design#cards", base).href);
  const specimens = page.locator(".print-comparison-pair .print-specimen");
  await specimens.nth(1).waitFor();
  await page.waitForLoadState("networkidle");
  const geometry = () =>
    specimens.evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const number = element.querySelector(".card-picker-number");
        const range = document.createRange();
        range.selectNodeContents(number);
        const numberFits = [...range.getClientRects()].every(
          (line) => line.left >= box.left && line.right <= box.right,
        );
        return {
          left: box.left,
          top: box.top,
          innerWidth,
          right: box.right,
          bottom: box.bottom,
          number: number.textContent,
          numberFits,
        };
      }),
    );
  const [left, right] = await geometry();
  assert.equal(left.top, right.top, "both printings remain side by side at 320px");
  assert.ok(right.left >= left.right && right.right <= right.innerWidth);
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = "200%";
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const [first, second] = await geometry();
  assert.ok(second.top >= first.bottom, "the comparison stacks at 200% text size");
  for (const [view, initial] of [
    [first, left],
    [second, right],
  ]) {
    assert.ok(initial.number.trim());
    assert.equal(view.number, initial.number);
    assert.ok(view.numberFits, "the full printing number stays inside the card");
  }
} finally {
  await browser.close();
}
