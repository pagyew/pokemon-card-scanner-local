import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimCorrectness,
  confirmablePrinting,
  latencySummary,
  measurementStatus,
  summarizeMeasurements,
} from "../lib/measure-metrics.mjs";

const rotary = {
  printing_id: "zh-hans/gem-pack-volume-3/0904",
  painting_id: "mismagius",
  language: "zh-Hans",
};
const masterBall = { ...rotary, printing_id: "zh-hans/gem-pack-volume-3/0905" };
const picture = { painting_id: rotary.painting_id };
const row = (expected, status, card, language = "zh-Hans") => ({
  expected,
  observed: { status, ...card },
  language,
});

test("separates exact precision, correct yield, art, misses, and known negatives", () => {
  const values = [
    row(rotary, "exact", rotary),
    row(rotary, "exact", rotary),
    row(rotary, "exact", masterBall),
    row(picture, "exact", rotary),
    row(null, "exact", rotary),
    row(picture, "exact", { ...rotary, printing_id: "japanese/set/904", language: "ja" }),
    row(rotary, "art", { ...rotary, printing_id: "japanese/set/904", language: "ja" }),
    row(rotary, "art", { ...rotary, painting_id: "other" }),
    row(rotary, "unknown"),
    row(rotary, "ambiguous", rotary),
    row(rotary, "error"),
    row(null, "art", rotary),
    row(null, "unknown"),
  ];
  const stats = summarizeMeasurements(values);
  assert.deepEqual(stats.exact, {
    claims: 6,
    correct: 2,
    wrong: 3,
    unverified: 1,
    precision_on_verifiable: 0.4,
    known_printing_cases: 8,
    correct_share_of_known_printings: 0.25,
    correct_share_of_all_cases: 0.15385,
  });
  assert.deepEqual(stats.art, {
    claims: 3,
    correct: 1,
    wrong: 2,
    unverified: 0,
    precision_on_verifiable: 0.33333,
  });
  assert.deepEqual(stats.negative, {
    cases: 3,
    exact: 1,
    art: 1,
    ambiguous: 0,
    unknown: 1,
    error: 0,
    false_automatic_rate: 0.66667,
  });
  assert.deepEqual(stats.without_automatic_match, {
    cases: 3,
    ambiguous: 1,
    unknown: 1,
    error: 1,
    known_card_cases: 10,
  });
  assert.deepEqual(stats.automatic, {
    claims: 9,
    correct: 3,
    wrong: 5,
    unverified: 1,
    precision_on_verifiable: 0.375,
    coverage: 0.69231,
  });
  assert.equal(stats.exact_coverage, 0.46154);
});

test("art-only truth can rule out an exact answer but cannot prove a particular printing", () => {
  assert.equal(claimCorrectness(picture, { status: "exact", ...rotary }, "zh-Hans"), null);
  assert.equal(
    claimCorrectness(picture, { status: "exact", ...rotary, painting_id: "other" }, "zh-Hans"),
    false,
  );
  assert.equal(claimCorrectness(rotary, { status: "exact", ...masterBall }, "zh-Hans"), false);
  assert.equal(
    claimCorrectness({ printing_id: rotary.printing_id }, { status: "art", ...rotary }),
    true,
  );
  assert.equal(claimCorrectness(undefined, { status: "exact", ...rotary }), null);
  assert.equal(
    claimCorrectness(picture, { status: "art", ...rotary, language: "ja" }, "zh-Hans"),
    true,
  );
  assert.equal(
    summarizeMeasurements([row(picture, "exact", rotary)]).exact.precision_on_verifiable,
    null,
  );
});

test("measure cannot take an illustration, suggestion or invalid claim as printing truth", () => {
  for (const status of ["art", "ambiguous", "unknown", "error"])
    assert.equal(confirmablePrinting({ status, ...rotary }), undefined);
  assert.equal(confirmablePrinting({ status: "exact", ...rotary }), rotary.printing_id);
  assert.equal(measurementStatus({ status: "exact", painting_id: rotary.painting_id }), "error");
  assert.equal(measurementStatus({ status: "art", printing_id: rotary.printing_id }), "error");
  assert.equal(measurementStatus({ status: "exact", ...rotary }), "exact");
});

test("no observed inputs use null denominators and missing latency values are excluded", () => {
  assert.equal(summarizeMeasurements([]).exact.correct_share_of_all_cases, null);
  assert.equal(summarizeMeasurements([]).negative.false_automatic_rate, null);
  assert.deepEqual(latencySummary([160, 100, null, NaN]), { median: 130, p95_nearest_rank: 160 });
});
