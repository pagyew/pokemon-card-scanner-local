import assert from "node:assert/strict";
import { test } from "node:test";
import { localeFromPrintedText } from "../lib/recognition/text.mjs";

const machop = { printing_id: "english/scarlet-violet-151/066", language: "en", name: "Machop" };
const print = (printing_id, language, title, moves) => ({
  printing_id,
  language,
  title,
  moves: JSON.stringify(moves),
});
const translations = [
  print(machop.printing_id, "en", "Machop", ["Mountain Mashing", "Punch"]),
  print("french/scarlet-violet-151/066", "fr", "Machoc", ["Écrase-Montagnes", "Koud'Poing"]),
  print("portuguese/scarlet-violet-151/066", "pt", "Machop", ["Esmagamento Montanhoso", "Soco"]),
  print("japanese/pokemon-card-151/066", "ja", "ワンリキー", ["やまたたき", "パンチ"]),
  print("zh-hans/collect-151/066", "zh-Hans", "腕力", ["敲山", "重拳"]),
];
const read = (text, confidence = 0.99, minConfidence = 0.97) => ({
  text,
  confidence,
  minConfidence,
});
const title = [read("Machop"), read("Machop")];
const attacks = [read("Mountain Mashing"), read("Punch")];

test("matches the two localized attacks when the art and printed number are shared", () => {
  assert.equal(localeFromPrintedText(translations, machop, title, attacks), "en");
  assert.equal(
    localeFromPrintedText(translations, machop, title, [
      read("Esmagamento Montanhoso"),
      read("Soco"),
    ]),
    null,
  );
});

test("rejects shared wording even when the translated title differs", () => {
  const indistinguishable = [
    ...translations.filter((row) => row.language !== "fr"),
    print("french/scarlet-violet-151/066", "fr", "Machoc", ["Mountain-Mashing", "PUNCH"]),
  ];
  assert.equal(localeFromPrintedText(indistinguishable, machop, title, attacks), null);
});

test("rejects Japanese and Chinese reprints sharing Han wording", () => {
  const card = { printing_id: "japanese/example/001", language: "ja", name: "電撃鳥" };
  const shared = [
    print(card.printing_id, "ja", "電撃鳥", ["雷電", "稲妻"]),
    print("zh-hans/example/001", "zh-Hans", "電撃鳥", ["雷 電", "稲 妻"]),
  ];
  assert.equal(
    localeFromPrintedText(shared, card, [read("電撃鳥")], [read("雷電"), read("稲妻")]),
    null,
  );
});

test("does not exclude a worldwide printing with missing text", () => {
  for (const empty of [{ title: null }, { moves: null }, { moves: "[]" }]) {
    const incomplete = translations.map((row) =>
      row.language === "pt" ? { ...row, ...empty } : row,
    );
    assert.equal(localeFromPrintedText(incomplete, machop, title, attacks), null);
  }
});

test("does not substitute an original for a Worlds printing sharing its locale and attacks", () => {
  const card = { printing_id: "english/pokemon-go/029", language: "en", name: "Zapdos" };
  const moves = ["Electric Ball", "Lightning Symbol"];
  const rows = [
    print(card.printing_id, "en", "Zapdos", moves),
    print("english/2024-world-championships-deck-the-don/zapdos", "en", "Zapdos", moves),
  ];
  assert.equal(
    localeFromPrintedText(
      rows,
      card,
      [read("Zapdos")],
      moves.map((move) => read(move)),
    ),
    null,
  );
});

test("rejects a weak, repeated or contradictory text observation", () => {
  assert.equal(localeFromPrintedText(translations, machop, title, [attacks[0], attacks[0]]), null);
  assert.equal(
    localeFromPrintedText(translations, machop, title, [attacks[0], read("Punch", 0.98, 0.65)]),
    null,
  );
  assert.equal(
    localeFromPrintedText(translations, machop, [...title, read("Machollo")], attacks),
    null,
  );
  assert.equal(
    localeFromPrintedText(translations, machop, title, [...attacks, read("Soco")]),
    null,
  );
});
