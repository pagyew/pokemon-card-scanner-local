import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseManifest, scoreCamera } from "../scripts/benchmark-camera-report.mjs";

test("the published EN, JA and zh-Hans manifests use valid nonoverlapping windows", () => {
  for (const language of ["en", "ja", "zh-Hans"]) {
    const file = new URL(`../docs/video-0618-data/${language}.json`, import.meta.url);
    const input = JSON.parse(readFileSync(file, "utf8"));
    const { source, presentations } = parseManifest(input);
    assert.equal(source.language, language);
    assert.equal(presentations.length, input.presentations.length);
    input.presentations[1].original_interval_s[0] = input.presentations[0].original_interval_s[0];
    assert.throws(() => parseManifest(input), /overlapping/);
  }
});

test("scores persisted copies only and keeps first wrong save, repeats, unknown and time gaps distinct", () => {
  const presentations = [
    { index: 1, original_interval_s: [5, 6], printing_id: "en/a", painting_id: "a" },
    { index: 2, original_interval_s: [7, 8], printing_id: "en/b", painting_id: "b" },
    { index: 3, original_interval_s: [8, 9], printing_id: null, painting_id: null },
    { index: 4, original_interval_s: [9, 10], printing_id: "en/d", painting_id: "d" },
  ];
  const scans = [
    { id: 1, original_s: 5.2, status: "exact", frameEpoch: 100 },
    { id: 2, original_s: 5.6, status: "art" },
    { id: 3, original_s: 6, status: "exact" },
    { id: 4, original_s: 7.3, status: "exact" },
    { id: 5, original_s: 8.6, status: "art" },
  ];
  const writes = [
    { copyId: "first", scanId: 1, finishedAt: 350, httpStatus: 200, status: "ok" },
    { copyId: "ghost", scanId: 4, finishedAt: 800, httpStatus: 200, status: "ok" },
  ];
  const copies = [
    { id: "first", created: 300, printing_id: "ja/a", painting_id: "a" },
    { id: "second", created: 425, printing_id: null, painting_id: "a" },
    { id: "third", created: 500, printing_id: "en/a", painting_id: "a" },
    { id: "last", created: 700, printing_id: null, painting_id: "c" },
  ];
  const journalLinks = new Map([
    ["second", 2],
    ["third", 3],
    ["last", 5],
  ]);
  const result = scoreCamera({
    presentations,
    scans,
    writes,
    copies,
    firstClick: 400,
    journalLinks,
    phaseSamples: [
      [5.1, "preview"],
      [5.4, "recognizing"],
      [5.5, "review"],
      [6, "review"],
      [7.0, "review"],
    ],
  });
  assert.deepEqual(result.known_outcomes, { wrong_printing: 1, no_record: 1, no_submission: 1 });
  assert.equal(result.duplicate_writes, 1);
  assert.deepEqual(result.episodes[0].phase_samples, { preview: 1, recognizing: 1, review: 1 });
  assert.deepEqual(result.episodes[1].phase_samples, { review: 1 });
  assert.deepEqual(
    result.writes.map((copy) => copy.verdict),
    ["wrong_printing", "correct_art", "outside_window", "unlabelled"],
  );
  assert.equal(result.writes[0].before_first_click, true);
  assert.equal(result.writes[1].before_first_click, false);
  assert.equal(result.writes[0].capture_to_save_response_ms, 250);
  assert.equal(result.scans[2].window, null);
  assert.equal(result.episodes[2].outcome, "unlabelled");
  assert.doesNotMatch(JSON.stringify(result), /ghost|"copyId"|"first"/u);
});

test("accepts catalog IDs used for translations, alternates and artwork identified by printing", () => {
  const id = "japanese/メガ+セット/０９１~alt";
  const { presentations } = parseManifest({
    source: {
      language: "ja",
      url: "https://example.com/video",
      clip_sha256: "a".repeat(64),
      original_interval_s: [16, 20],
    },
    presentations: [
      {
        index: 1,
        original_interval_s: [17, 20],
        name: "リーリエの決心",
        printing_id: id,
        painting_id: "print:" + id,
      },
    ],
  });
  assert.equal(presentations[0].painting_id, "print:" + id);
  assert.equal(presentations[0].name, "リーリエの決心");
});

test("orientation preserves the existing desktop and mobile viewport defaults", async () => {
  const { cameraViewport } = await import("../scripts/benchmark-camera-browser.mjs");
  assert.deepEqual(cameraViewport("desktop"), { width: 1360, height: 900 });
  assert.deepEqual(cameraViewport("phone"), { width: 390, height: 844 });
  assert.deepEqual(cameraViewport("phone", "portrait"), { width: 390, height: 844 });
  assert.deepEqual(cameraViewport("phone", "landscape"), { width: 844, height: 390 });
});

test("a second image from a different presentation cannot score a correct hands-free printing", () => {
  const presentations = [
    { index: 1, original_interval_s: [1, 3], printing_id: "en/a", painting_id: "a" },
    { index: 2, original_interval_s: [3, 5], printing_id: "en/b", painting_id: "b" },
  ];
  const score = (framesUsed) =>
    scoreCamera({
      presentations,
      scans: [{ id: 1, original_s: 2.98, alternate_s: 3.04, status: "exact", framesUsed }],
      writes: [{ copyId: "copy", scanId: 1, httpStatus: 200 }],
      copies: [{ id: "copy", printing_id: "en/a", painting_id: "a" }],
      journalLinks: new Map(),
    }).writes[0];
  assert.equal(score(2).verdict, "crossed_presentations");
  assert.equal(score(1).verdict, "correct_exact");
});
