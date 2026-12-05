import assert from "node:assert/strict";
import test from "node:test";
import { pocketWord, targetGenitive, targetWord } from "../lib/dex/binder-copy.mjs";

test("album counters distinguish standalone counts from counts governed by из", () => {
  for (const [count, pocket, target, afterFrom] of [
    [0, "карманов", "целей", "целей"],
    [1, "карман", "цель", "цели"],
    [2, "кармана", "цели", "целей"],
    [5, "карманов", "целей", "целей"],
    [11, "карманов", "целей", "целей"],
    [21, "карман", "цель", "цели"],
    [54, "кармана", "цели", "целей"],
  ]) {
    assert.equal(pocketWord(count), pocket, `pockets: ${count}`);
    assert.equal(targetWord(count), target, `targets: ${count}`);
    assert.equal(targetGenitive(count), afterFrom, `out of targets: ${count}`);
  }
});
