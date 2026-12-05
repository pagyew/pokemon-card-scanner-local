import { plural } from "../client.mjs";

export const pocketWord = (count) => plural(count, ["карман", "кармана", "карманов"]);
export const targetWord = (count) => plural(count, ["цель", "цели", "целей"]);
export const targetGenitive = (count) => plural(count, ["цели", "целей", "целей"]);
