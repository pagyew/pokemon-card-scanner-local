import assert from "node:assert/strict";
import test from "node:test";
import { orderSessionCopies } from "../lib/dex/session-order.mjs";

// Relevant fields from local CardCorpus printings.
const alolanExeggutor = {
  printing_id: "english/30th-celebration/002",
  language: "en",
  name: "Alolan Exeggutor",
  number: "2/128",
  card_type: "pokemon",
  species_ids: [103],
  species_forms: ["103:alola"],
};
const alolanVulpix = {
  printing_id: "japanese/alter-genesis/016",
  language: "ja",
  name: "アローラ ロコン",
  number: "16/95",
  card_type: "pokemon",
  species_ids: [37],
  species_forms: ["37:alola"],
};
const pikachu = {
  printing_id: "zh-hans/swsh-chinese-promos/109",
  painting_id: "pikachu-v-union-d2b8",
  language: "zh-Hans",
  name: "皮卡丘V-UNION",
  english_name: "Pikachu V-UNION",
  number: "109/s-p",
  card_type: "pokemon",
  species_ids: [25],
  species_forms: [],
};
const pikachuZekrom = {
  printing_id: "japanese/tag-bolt/031",
  language: "ja",
  name: "ピカチュウ&ゼクロムGX",
  number: "31/95",
  card_type: "pokemon",
  species_ids: [25, 644],
  species_forms: [],
};
const raichuPair = {
  printing_id: "english/2019-world-championships-deck-pikarom-judge/54",
  language: "en",
  name: "Raichu & Alolan Raichu-GX",
  card_type: "pokemon",
  species_ids: [26],
  species_forms: ["26", "26:alola"],
};
const rayquazaCap = {
  printing_id: "english/delta-reign/100",
  language: "en",
  name: "Mega Rayquaza Cap",
  number: "100/103",
  card_type: "trainer",
  species_ids: [384],
  species_forms: ["384:mega"],
};
const koko = {
  printing_id: "japanese/sword-shield-promos/106",
  language: "ja",
  name: "ココ",
  number: "106/s-p",
  card_type: "pokemon",
  species_ids: [],
  species_forms: [],
};

function savedCopy(id, card, artOnly = false) {
  return Object.freeze({
    id,
    printing_id: artOnly ? null : card.printing_id,
    language: artOnly ? null : card.language,
    painting_id: card.painting_id ?? `print:${card.printing_id}`,
    card,
  });
}

test("sorts physical copies numerically by National Dex and keeps scan positions", () => {
  const first = savedCopy("first", alolanExeggutor);
  const second = savedCopy("second", pikachuZekrom);
  const third = savedCopy("third", pikachu);
  const fourth = savedCopy("fourth", rayquazaCap);
  const fifth = savedCopy("fifth", alolanVulpix);
  const sixth = savedCopy("sixth", pikachu, true);
  const seventh = savedCopy("seventh", pikachu);
  const eighth = savedCopy("eighth", raichuPair);
  const ninth = savedCopy("ninth", koko);
  const rows = orderSessionCopies(
    Object.freeze([first, second, third, fourth, fifth, sixth, seventh, eighth, ninth]),
  );
  assert.deepEqual(rows, [
    { copy: third, number: 25, position: 3 },
    { copy: sixth, number: 25, position: 6 },
    { copy: seventh, number: 25, position: 7 },
    { copy: fifth, number: 37, position: 5 },
    { copy: first, number: 103, position: 1 },
    { copy: second, number: null, position: 2 },
    { copy: fourth, number: null, position: 4 },
    { copy: eighth, number: null, position: 8 },
    { copy: ninth, number: null, position: 9 },
  ]);
  assert.equal(rows[1].copy, sixth);
});

test("handles an empty session and legacy copies without usable species metadata", () => {
  const legacy = savedCopy("legacy", { printing_id: "english/legacy/25", number: "25" });
  const invalid = savedCopy("invalid", { ...pikachu, species_ids: 25 });
  const invalidForm = savedCopy("invalidForm", { ...pikachu, species_forms: [25] });
  const formOnly = savedCopy("form-only", { ...alolanVulpix, species_ids: undefined });
  assert.deepEqual(orderSessionCopies([]), []);
  assert.deepEqual(orderSessionCopies([legacy, invalid, formOnly, invalidForm]), [
    { copy: formOnly, number: 37, position: 3 },
    { copy: legacy, number: null, position: 1 },
    { copy: invalid, number: null, position: 2 },
    { copy: invalidForm, number: null, position: 4 },
  ]);
});
