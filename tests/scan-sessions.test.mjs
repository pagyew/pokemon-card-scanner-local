import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { dispatch } from "../lib/server/api.mjs";
import { Catalog } from "../lib/server/catalog.mjs";
import { Store } from "../lib/server/store.mjs";
import { getScanSessions, ScanSessions } from "../lib/server/scan-sessions.mjs";

test("local scan journal keeps structured feedback and real copies separate from collection backup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kartoteka-scan-journal-"));
  const catalogDB = new DatabaseSync(join(dir, "catalog.sqlite3"));
  const card = { printing_id: "zh-hans/deck/皮卡丘", painting_id: "test-art", language: "zh-Hans" };
  const singlePrint = { printing_id: "english/deck/005", painting_id: null, language: "en" };
  const diagnostic = {
    observed_language: "fr",
    language_confidence: 0.944,
    visual_similarity: 0.876,
    corner_number: "0704/09",
    corner_votes: 12,
    general_number: "41/151",
    general_votes: 14,
    set_code: "CSM1BC",
  };
  const secret = randomUUID();
  const phoneCookie = randomUUID();
  catalogDB.exec("CREATE TABLE cards(printing_id TEXT PRIMARY KEY,painting_id TEXT,record TEXT);");
  const insertCard = catalogDB.prepare("INSERT INTO cards VALUES(?,?,?)");
  for (const entry of [card, singlePrint])
    insertCard.run(entry.printing_id, entry.painting_id, JSON.stringify(entry));
  catalogDB.close();
  const catalog = new Catalog(dir);
  const store = new Store(dir);
  const context = Symbol.for("kartoteka.server");
  const journal = Symbol.for("pokelocal.scan-sessions");
  const env = {
    POKELOCAL_DATA: dir,
    POKELOCAL_INTERNAL: secret,
    POKELOCAL_SESSION: phoneCookie,
    POKELOCAL_OFFLINE: "1",
  };
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  globalThis[context] = {
    dataDir: dir,
    store,
    catalog,
    card: (id) => catalog.get(id),
    cacheReference() {},
    scanner: {
      async run(bytes) {
        if (bytes[0] === 0xff) throw Object.assign(Error("busy"), { status: 429 });
        if (bytes[0] === 1) return { status: "exact", candidates: [singlePrint] };
        return {
          status: "art",
          reason: "printing_unconfirmed",
          candidates: [
            {
              ...card,
              image_url: "https://private.example/camera?token=" + secret,
            },
          ],
          capture_raw: bytes.toString(),
          diagnostic: { ...diagnostic, ocr_raw: "private OCR payload" },
        };
      },
    },
  };
  t.after(() => {
    globalThis[journal]?.journal.close();
    delete globalThis[journal];
    delete globalThis[context];
    catalog.connection?.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  async function call(path, body, device = "desktop") {
    const headers = { "x-pokelocal-internal": secret };
    if (device === "desktop") headers["x-pokelocal-device"] = "desktop";
    if (device === "phone") headers.cookie = "device=" + phoneCookie;
    const jpeg = Buffer.isBuffer(body);
    if (body !== undefined) headers["content-type"] = jpeg ? "image/jpeg" : "application/json";
    const response = await dispatch(
      new Request("http://local.invalid/api" + path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined || jpeg ? body : JSON.stringify(body),
      }),
    );
    return { status: response.status, data: await response.json(), headers: response.headers };
  }
  assert.equal((await call("/scan-sessions", undefined, "unpaired")).status, 401);
  assert.equal((await call("/scan-batches", undefined, "unpaired")).status, 401);
  assert.equal((await call("/scan", Buffer.from("untracked photo"))).data.scan_event_id, undefined);
  assert.equal(existsSync(join(dir, "scan-sessions.sqlite3")), false);
  assert.equal((await call("/scan-sessions", { mode: "single", extra: "arbitrary" })).status, 400);
  const {
    data: { session },
    status,
  } = await call("/scan-sessions", { mode: "single" });
  assert.equal(status, 201);
  assert.equal(session.mode, "single");
  assert.equal(session.device, "desktop");
  const detail = "/scan-sessions/" + session.id;
  const scanPath = "/scan?language=zh-Hans&scan_session=" + session.id;
  assert.equal(
    (await call(scanPath, Buffer.from("wrong role"), "phone")).data.scan_event_id,
    undefined,
  );
  const frame = await call(
    scanPath + "&samples=4&glare=13&peak_glare=612&entry=visible_gap",
    Buffer.from("private camera bytes"),
  );
  const scanId = frame.data.scan_event_id;
  assert.ok(Number.isSafeInteger(scanId));
  assert.equal(frame.data.diagnostic, undefined);
  const capture = getScanSessions(dir).event(session.id, scanId);
  assert.deepEqual(capture.diagnostic, diagnostic);
  const active = (await call(detail)).data.events.find(({ id }) => id === scanId);
  assert.deepEqual(active.diagnostic, diagnostic);
  assert.deepEqual(
    [capture.capture_samples, capture.glare_score, capture.peak_glare_score],
    [4, 13, 612],
  );
  assert.equal(capture.capture_entry, "visible_gap");
  const busy = await call(scanPath + "&entry=arbitrary-private-text", Buffer.from([0xff]));
  assert.equal(busy.status, 429);
  assert.ok(busy.data.scan_event_id > scanId);
  assert.equal(getScanSessions(dir).event(session.id, busy.data.scan_event_id).capture_entry, null);
  const testCopy = { request_id: randomUUID(), printing_id: card.printing_id, art_only: true };
  const query = "?scan_session=" + session.id + "&scan_event_id=" + scanId;
  const { data: copy } = await call("/copies" + query, testCopy);
  assert.equal(copy.id, (await call("/copies" + query, testCopy)).data.id);
  assert.equal(copy.printing_id, null);
  const { data: printed } = await call("/copies/resolve-scan" + query, {
    id: copy.id,
    printing_id: card.printing_id,
  });
  assert.equal(printed.printing_id, card.printing_id);
  assert.equal((await call("/copies/remove" + query, { id: copy.id })).data.removed, true);
  assert.deepEqual((await call("/export")).data.copies, []);
  assert.equal((await call(detail + "/end", {}, "phone")).status, 403);
  assert.equal(
    (
      await call(detail + "/end", {
        preview: { empty: 9, settling: 2, presentations: 1, extra: "x" },
      })
    ).status,
    400,
  );
  const preview = { empty: 9, settling: 2, presentations: 1 };
  const receiptRequest = { request_id: randomUUID(), printing_id: card.printing_id };
  const receipt = (await call("/copies" + query, receiptRequest)).data;
  assert.equal((await call(detail + "/end", { preview })).data.session.state, "completed");
  // A committed HTTP response can be lost before the browser stops the session.
  const recovered = (await call("/copies" + query, receiptRequest)).data;
  assert.equal(recovered.id, receipt.id);
  assert.equal(store.all().length, 1);
  // A planned first copy write may also arrive after /end. Its original frame remains valid.
  const delayed = { request_id: randomUUID(), printing_id: card.printing_id };
  const lateReceipt = (await call("/copies" + query, delayed)).data;
  assert.notEqual(lateReceipt.id, receipt.id);
  assert.equal((await call("/copies" + query, delayed)).data.id, lateReceipt.id);
  assert.equal(store.all().length, 2);

  assert.equal((await call(scanPath, Buffer.from("after closing"))).data.scan_event_id, undefined);
  assert.equal((await call(detail + "/events", { kind: "confirm" })).status, 409);
  assert.equal(
    (await call(detail + "/events", { kind: "confirm", scan_event_id: 999999 })).status,
    400,
  );
  assert.equal(
    (
      await call(detail + "/events", {
        kind: "confirm",
        scan_event_id: scanId,
        url: "https://private.example/",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(detail + "/events", {
        kind: "confirm",
        scan_event_id: scanId,
        printing_id: "https://private.example/",
      })
    ).status,
    400,
  );
  const confirm = {
    kind: "confirm",
    scan_event_id: scanId,
    request_id: randomUUID(),
    painting_id: card.painting_id,
  };
  assert.equal((await call(detail + "/events", confirm, "phone")).status, 403);
  const { data: first } = await call(detail + "/events", confirm);
  const { data: second } = await call(detail + "/events", confirm);
  assert.equal(first.event.id, second.event.id);
  const artChoice = { kind: "choose_art", scan_event_id: scanId, painting_id: card.painting_id };
  assert.equal((await call(detail + "/events", artChoice)).status, 201);
  assert.equal(
    (await call(detail + "/events", { ...artChoice, printing_id: card.printing_id })).status,
    400,
  );
  for (const kind of ["choose_printing", "undo", "minus", "unsupported"])
    assert.equal(
      (
        await call(detail + "/events", {
          kind,
          scan_event_id: scanId,
          printing_id: card.printing_id,
        })
      ).status,
      201,
    );
  const {
    data: { session: another },
  } = await call("/scan-sessions", { mode: "stack" }, "phone");
  assert.equal(
    (
      await call(
        "/scan-sessions/" + another.id + "/events",
        { kind: "skip", scan_event_id: scanId },
        "phone",
      )
    ).status,
    400,
  );
  const { data: list } = await call("/scan-sessions?limit=1");
  assert.equal(list.sessions[0].state, "active");
  assert.equal(
    (await call("/scan-sessions?limit=1&before=" + list.next_before)).data.sessions[0].id,
    session.id,
  );
  const { data: page } = await call(detail + "?limit=1");
  assert.equal(page.events.length, 1);
  assert.ok(
    (await call(detail + "?before=" + page.next_before)).data.events[0].id < page.next_before,
  );
  const { data, headers } = await call(detail + "/export", undefined, "phone");
  assert.equal(data.schema, "kartoteka-scan-session-v1");
  assert.deepEqual(data.events.find(({ id }) => id === scanId).diagnostic, diagnostic);
  assert.match(headers.get("content-disposition"), /attachment/u);
  assert.deepEqual(data.summary.preview, preview);
  assert.equal(data.summary.scans.total, 2);
  assert.equal(data.summary.scans.art, 1);
  assert.equal(data.summary.scans.busy, 1);
  assert.equal(data.summary.latency_ms.count, 1);
  assert.equal(data.summary.actions.confirm, 1);
  assert.equal(data.summary.actions.choose_art, 1);
  assert.equal(data.summary.actions.add, 3);
  assert.deepEqual(data.summary.reviews, {
    manual_choice_requests: 1,
    confirmed_requests: 1,
    unlinked_choices: 0,
  });
  assert.deepEqual(data.summary.reasons, { busy: 1, printing_unconfirmed: 1 });
  assert.equal(data.summary.actions.resolve, 1);
  assert.equal(data.summary.actions.remove, 1);
  assert.ok(
    [
      secret,
      phoneCookie,
      "private camera bytes",
      "private.example",
      "capture_raw",
      "private OCR payload",
      confirm.request_id,
    ].every((value) => !JSON.stringify(data).includes(value)),
  );
  assert.equal(data.events.find((event) => event.id === scanId).printing_id, card.printing_id);
  const loneFrame = await call("/scan?scan_session=" + another.id, Buffer.from([1]), "phone");
  const loneScan = loneFrame.data.scan_event_id;
  const loneCopy = (
    await call(
      "/copies?scan_session=" + another.id + "&scan_event_id=" + loneScan,
      { request_id: randomUUID(), printing_id: singlePrint.printing_id },
      "phone",
    )
  ).data;
  assert.equal(loneCopy.painting_id, "print:" + singlePrint.printing_id);
  const loneConfirmation = {
    kind: "confirm",
    scan_event_id: loneScan,
    printing_id: loneCopy.printing_id,
    painting_id: loneCopy.painting_id,
  };
  const url = "/scan-sessions/" + another.id + "/events";
  assert.equal((await call(url, loneConfirmation, "phone")).status, 201);
  assert.equal(
    (await call(url, { ...loneConfirmation, printing_id: card.printing_id }, "phone")).status,
    400,
  );
  assert.equal(
    (
      await call(
        url,
        {
          ...loneConfirmation,
          printing_id: card.printing_id,
          painting_id: "print:" + card.printing_id,
        },
        "phone",
      )
    ).status,
    400,
  );
  const phoneWrite = "?scan_session=" + another.id + "&scan_event_id=" + loneScan;
  const duplicateRequest = {
    request_id: randomUUID(),
    printing_id: singlePrint.printing_id,
    duplicate_of: loneCopy.id,
    allow_duplicate: true,
  };
  const { data: duplicate } = await call("/copies" + phoneWrite, duplicateRequest, "phone");
  assert.notEqual(duplicate.id, loneCopy.id);
  assert.equal(
    (await call("/copies" + phoneWrite, duplicateRequest, "phone")).data.id,
    duplicate.id,
  );
  const { data: canceled } = await call(
    "/copies" + phoneWrite,
    { ...duplicateRequest, request_id: randomUUID() },
    "phone",
  );
  assert.equal(
    (await call("/copies/remove" + phoneWrite, { id: canceled.id }, "phone")).data.removed,
    true,
  );
  const {
    data: { session: desktopStack },
  } = await call("/scan-sessions", { mode: "stack" });
  const {
    data: { id: desktopCopy },
  } = await call("/copies?scan_session=" + desktopStack.id, {
    request_id: randomUUID(),
    printing_id: card.printing_id,
  });
  assert.equal((await call("/scan-sessions/" + desktopStack.id + "/end", {})).status, 200);
  await call("/scan-sessions", { mode: "stack" });

  const scanJournal = getScanSessions(dir);
  const desktopStarted = another.started_at_ms + 1;
  scanJournal.db
    .prepare("UPDATE sessions SET started_at_ms=? WHERE id=?")
    .run(desktopStarted, desktopStack.id);
  const batches = {
    sessions: [
      {
        id: desktopStack.id,
        started_at_ms: desktopStarted,
        device: "desktop",
        copy_ids: [desktopCopy],
      },
      {
        id: another.id,
        started_at_ms: another.started_at_ms,
        device: "phone",
        copy_ids: [loneCopy.id, duplicate.id],
      },
    ],
  };
  assert.deepEqual((await call("/scan-batches", undefined, "phone")).data, batches);
  assert.deepEqual((await call("/scan-batches")).data, batches);
  getScanSessions(dir).close();
  delete globalThis[journal];
  const reopened = new ScanSessions(dir);
  try {
    assert.equal(reopened.details(session.id, { full: true }).events.length, data.events.length);
    assert.deepEqual(reopened.stackBatches(), batches.sessions);
  } finally {
    reopened.close();
  }
});

test("scanner home reads the last ended stack including empty ones and never offers removed copies", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kartoteka-session-history-"));
  const journal = new ScanSessions(dir);
  t.after(() => {
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(journal.lastStack(), null);
  const stack = journal.open("phone", "stack", "test");
  const kept = { id: randomUUID() },
    removed = { id: randomUUID() };
  for (const [kind, copy] of [
    ["add", kept],
    ["add", removed],
    ["remove", removed],
  ])
    journal.raw(stack.id, "phone", { kind, copy });
  journal.end(stack.id, "phone");
  const single = journal.open("desktop", "single", "test");
  journal.end(single.id, "desktop");
  const later = journal.open("desktop", "stack", "test");
  assert.deepEqual(journal.lastStack().copy_ids, [kept.id]);
  assert.equal(journal.lastStack("desktop"), null);
  journal.end(later.id, "desktop");
  journal.db.prepare("UPDATE sessions SET ended_at_ms=ended_at_ms+1 WHERE id=?").run(later.id);
  assert.deepEqual(journal.lastStack().copy_ids, []);
  assert.equal(journal.lastStack("phone").id, stack.id);
});
