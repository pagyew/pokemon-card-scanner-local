import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classicJapaneseMoves,
  classicTitleAnchor,
  confirmsClassicLevel,
} from "../lib/recognition/classic-japanese.mjs";
import { PrintedText } from "../lib/recognition/text.mjs";

const card = {
  printing_id: "ja/target",
  painting_id: "art",
  name: "リザードン",
  language: "ja",
  number: "092/092",
  similarity: 0.94,
};
const moves = ["エナジーバーン", "ほのおのうず"];
const line = (text, band, confidence = 0.97, minConfidence = 0.85) => ({
  text,
  band,
  confidence,
  minConfidence,
});
const body = [line("エナジーーン", [0.3, 0.36]), line("ほのおのうす", [0.5, 0.57])];
const known = { attacks: new Set(moves) };
const foreign = { attacks: new Set(["energy burn", "fire spin"]) };
const record = (printing_id, language, title, moves) => ({
  printing_id,
  language,
  title,
  moves: moves && JSON.stringify(moves),
});
const titles = [line("リザードン.76", null, 0.67, 0.48)];
const names = [line("リザードン"), line("リザードン")];
const levels = [line("LV.76"), line("Lv.76")];

test("confirms a full name and pinned physical level marker after one broad suffix dropout", () => {
  const anchor = classicTitleAnchor(titles, card.name, []);
  assert.equal(anchor.proven, false);
  assert.equal(confirmsClassicLevel(anchor, names, levels), true);
  assert.equal(confirmsClassicLevel(anchor, names, [line("76")]), false);
  assert.equal(confirmsClassicLevel(anchor, names.slice(0, 1), levels), false);
  assert.equal(confirmsClassicLevel(anchor, names, [...levels, line("LV.73")]), false);
  assert.equal(confirmsClassicLevel(anchor, names, [line("LV.16")]), false);
  assert.equal(classicTitleAnchor([line("リザードン LV.76")], card.name, []).proven, true);
  for (const raw of [
    "リザードン416",
    "リザードンXY",
    "リザードン76",
    "リザードン.760",
    "リザード",
    "リザードンex.76",
  ])
    assert.equal(classicTitleAnchor([line(raw)], card.name, []), null);
  assert.equal(classicTitleAnchor([line("ミュウ LV.5")], "ミュウ", []), null);
  assert.equal(
    classicTitleAnchor([...titles, line("カメックス")], card.name, ["カメックス"]),
    null,
  );
});

test("separate printed attacks allow one OCR edit each with a two-edit distance lead", () => {
  assert.equal(classicJapaneseMoves({ known, rest: [foreign] }, body), true);
  assert.equal(classicJapaneseMoves({ known, rest: [foreign] }, [body[0], body[0]]), false);
  assert.equal(
    classicJapaneseMoves({ known, rest: [foreign] }, [body[0], { ...body[1], band: [0.33, 0.4] }]),
    false,
  );
  assert.equal(
    classicJapaneseMoves({ known, rest: [foreign] }, [body[0], { ...body[1], band: undefined }]),
    false,
  );
  assert.equal(
    classicJapaneseMoves({ known, rest: [foreign] }, [line("エナジン", body[0].band), body[1]]),
    false,
  );
  assert.equal(
    classicJapaneseMoves({ known, rest: [foreign] }, [line("エナーーン", body[0].band), body[1]]),
    false,
  );
  assert.equal(
    classicJapaneseMoves(
      { known, rest: [foreign, { attacks: new Set(["エナジーゴーン"]) }] },
      body,
    ),
    false,
  );
  assert.equal(
    classicJapaneseMoves(
      { known, rest: [foreign, { attacks: new Set(["エナシーゴーン"]) }] },
      body,
    ),
    false,
  );
  assert.equal(
    classicJapaneseMoves({ known, rest: [foreign, { attacks: new Set(moves) }] }, body),
    false,
  );
});

test("integrated branch preserves language, visual, roster and contradictory-number gates", async () => {
  const o = { language: "ja", confidence: 0.97 };
  const decision = { status: "art", reason: "printing_unconfirmed", candidates: [card] };
  const siblings = [
    record(card.printing_id, "ja", card.name, moves),
    record("fr/other", "fr", "Dracaufeu", ["danseflamme", "dépense d’énergie"]),
  ];
  const reads = {
    titles: async () => titles,
    body: async () => body,
    classic: async () => ({ names, levels }),
  };
  const confirm = (catalog, ranks = [card], locale = o, read = {}) =>
    new PrintedText({}, catalog).confirmPrinting(decision, ranks, locale, null, read, null, reads);
  const catalog = { printedSiblings: () => siblings, number: () => [] };
  assert.equal((await confirm(catalog)).status, "exact");
  assert.equal(await confirm(catalog, [card], { ...o, confidence: 0.92 }), null);
  assert.equal(
    await confirm(catalog, [card, { painting_id: "different", similarity: 0.86 }]),
    null,
  );
  assert.equal(
    await confirm(catalog, [card], o, { general: { value: "10/106", votes: 16 } }),
    null,
  );
  assert.equal(
    await confirm({ ...catalog, number: () => [siblings[1]] }, [card], o, {
      general: { value: "85/100", votes: 6 },
    }),
    null,
  );
  assert.equal(
    await confirm({
      ...catalog,
      printedSiblings: () => [...siblings, record("id/missing", "id", "Charizard", null)],
    }),
    null,
  );
});
