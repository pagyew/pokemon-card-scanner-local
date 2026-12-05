import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const ip = "127.0.0.1";
const card = {
  printing_id: "english/sample/001",
  painting_id: "sample",
  name: "Sample",
  language: "en",
  number: "001",
};

function seedCatalog(directory) {
  const db = new DatabaseSync(join(directory, "catalog.sqlite3"));
  try {
    db.exec("CREATE TABLE cards (printing_id TEXT PRIMARY KEY, record TEXT NOT NULL)");
    db.prepare("INSERT INTO cards VALUES (?, ?)").run(card.printing_id, JSON.stringify(card));
  } finally {
    db.close();
  }
}

async function ports() {
  const reservations = [];
  try {
    for (let i = 0; i < 2; i++) {
      const server = createServer().listen(0, ip);
      reservations.push(server);
      await once(server, "listening");
    }
    return reservations.map((server) => server.address().port);
  } finally {
    await Promise.all(
      reservations.map((server) => new Promise((resolve) => server.close(resolve))),
    );
  }
}

function call(origin, path, { ca, cookie, body, jpeg, originHeader } = {}) {
  const url = new URL(path, origin);
  const connect = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const payload = jpeg ?? (body === undefined ? undefined : JSON.stringify(body));
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (originHeader) headers.Origin = originHeader;
    if (payload !== undefined) {
      headers["Content-Type"] = jpeg ? "image/jpeg" : "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = connect(
      url,
      { ca, rejectUnauthorized: true, headers, method: payload === undefined ? "GET" : "POST" },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            bytes,
            json: () => JSON.parse(bytes.toString("utf8")),
          });
        });
      },
    );
    req.setTimeout(8000, () => req.destroy(Error("Request timed out")));
    req.on("error", reject);
    req.end(payload);
  });
}

async function start(directory, desktopPort, phonePort) {
  const child = spawn(
    process.execPath,
    [
      "scripts/serve.mjs",
      "--offline",
      "--data-dir",
      directory,
      "--ip",
      ip,
      "--desktop-port",
      String(desktopPort),
      "--port",
      String(phonePort),
    ],
    { env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let logs = "";
  const done = once(child, "close");
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      logs = (logs + chunk).slice(-4096);
    });
  }
  let stopping;
  function stop() {
    return (stopping ??= terminate());
  }
  async function terminate() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      const [code, signal] = await done;
      assert.equal(signal, null, logs);
      assert.equal(code, 0, logs);
      assert.doesNotMatch(logs, /Napi::Error|terminating due to uncaught exception/);
    } finally {
      clearTimeout(timeout);
    }
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (logs.includes("Подключить телефон:")) return stop;
    if (child.exitCode !== null) break;
    await delay(50);
  }
  await stop().catch(() => {});
  assert.fail("Production transport did not start. Run npm run build first.\n" + logs);
}

test(
  "production transport pairs a trusted phone and round-trips its collection",
  { timeout: 50000 },
  async (t) => {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    const directory = await mkdtemp(join(tmpdir(), "kartoteka-transport-"));
    const [desktopPort, phonePort] = await ports();
    const desktop = `http://${ip}:${desktopPort}`;
    const phone = `https://${ip}:${phonePort}`;
    let stop;
    t.after(async () => {
      try {
        await stop?.();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    seedCatalog(directory);
    stop = await start(directory, desktopPort, phonePort);
    const connect = await call(desktop, "/api/connect");
    assert.equal(connect.status, 200);
    assert.equal(connect.headers["cache-control"], "no-store");
    const { url, qr, ca: caPath } = connect.json();
    const link = new URL(url);
    assert.equal(link.origin, phone);
    const token = new URLSearchParams(link.hash.slice(1)).get("pair");
    assert.ok(token);
    assert.equal(link.searchParams.has("pair"), false);
    const qrResponse = await call(desktop, qr);
    assert.equal(qrResponse.status, 200);
    assert.match(qrResponse.headers["content-type"], /^image\/svg\+xml/);
    const caResponse = await call(desktop, caPath);
    assert.equal(caResponse.status, 200);
    assert.match(caResponse.headers["content-type"], /^application\/x-x509-ca-cert/);
    const ca = caResponse.bytes;

    await assert.rejects(call(phone, "/api/status"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
    assert.equal((await call(phone, "/api/status", { ca })).status, 401);
    assert.equal(
      (await call(phone, "/api/copies", { ca, body: { printing_id: card.printing_id } })).status,
      401,
    );
    assert.equal((await call(phone, "/api/export", { ca })).status, 401);
    assert.equal((await call(phone, "/api/connect", { ca })).status, 403);
    assert.equal((await call(phone, "/api/pair", { ca, body: { token: "wrong" } })).status, 403);
    assert.equal(
      (
        await call(phone, "/api/pair", {
          ca,
          body: { token },
          originHeader: "https://other.invalid",
        })
      ).status,
      403,
    );

    const paired = await call(phone, "/api/pair", { ca, originHeader: phone, body: { token } });
    assert.equal(paired.status, 200);
    const [setCookie] = paired.headers["set-cookie"];
    for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) {
      assert.ok(setCookie.split("; ").includes(attribute));
    }
    const cookie = setCookie.split(";")[0];
    const authenticated = { ca, cookie };
    const newCopy = { printing_id: card.printing_id, request_id: randomUUID() };
    assert.equal((await call(phone, "/api/status", authenticated)).json().desktop, false);
    assert.equal((await call(desktop, "/api/status")).json().desktop, true);
    for (const [server, credentials] of [
      [desktop, {}],
      [phone, authenticated],
    ]) {
      const rejected = await call(server, "/api/copies", {
        ...credentials,
        body: newCopy,
        originHeader: "https://other.invalid",
      });
      assert.equal(rejected.status, 403);
    }
    assert.deepEqual((await call(desktop, "/api/copies")).json(), []);

    const added = await call(phone, "/api/copies", {
      ...authenticated,
      originHeader: phone,
      body: newCopy,
    });
    assert.equal(added.status, 200, added.bytes.toString("utf8"));
    const copy = added.json();
    assert.equal(copy.printing_id, card.printing_id);
    assert.ok(copy.id);
    const exported = await call(phone, "/api/export", authenticated);
    assert.equal(exported.status, 200);
    assert.match(exported.headers["content-disposition"], /attachment/);
    const backup = exported.json();
    assert.equal(backup.copies[0].id, copy.id);

    assert.equal(
      (await call(desktop, "/api/copies/remove", { body: { id: copy.id } })).status,
      200,
    );
    assert.deepEqual((await call(desktop, "/api/copies")).json(), []);
    assert.equal((await call(phone, "/api/restore", { ca, body: backup })).status, 401);
    assert.equal(
      (await call(phone, "/api/restore", { ...authenticated, originHeader: phone, body: backup }))
        .status,
      200,
    );
    await stop();

    stop = await start(directory, desktopPort, phonePort);
    assert.equal((await call(phone, "/api/status", authenticated)).status, 401);
    assert.deepEqual((await call(desktop, "/api/export")).json(), backup);
  },
);

const realModels = process.env.POKELOCAL_TEST_MODELS;
const realFrame = process.env.POKELOCAL_TEST_FRAME;
test(
  "SIGTERM drains an in-flight scan and releases real ONNX models",
  { skip: !realModels && !realFrame, timeout: 50000 },
  async (t) => {
    assert.ok(realModels && realFrame, "Set both POKELOCAL_TEST_MODELS and POKELOCAL_TEST_FRAME.");
    const directory = await mkdtemp(join(tmpdir(), "kartoteka-onnx-stop-"));
    let stop;
    t.after(async () => {
      try {
        await stop?.();
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    });
    for (const name of ["catalog.sqlite3", "printed-text.sqlite3", "models", "onnx", "ocr"])
      await symlink(resolve(realModels, name), join(directory, name));
    const jpeg = await readFile(realFrame);
    const [desktopPort, phonePort] = await ports();
    const desktop = `http://${ip}:${desktopPort}`;
    stop = await start(directory, desktopPort, phonePort);
    let status;
    const deadline = Date.now() + 20000;
    do {
      status = (await call(desktop, "/api/status")).json();
      if (["ready", "error"].includes(status.model_state)) break;
      await delay(100);
    } while (Date.now() < deadline);
    assert.equal(status.model_state, "ready", JSON.stringify(status));
    const recognized = await call(desktop, "/api/scan", { jpeg });
    assert.equal(recognized.status, 200, recognized.bytes.toString("utf8"));
    assert.ok(
      recognized.json().candidates.length,
      "Supply a public JPEG with a recognizable card.",
    );
    const draining = call(desktop, "/api/scan", { jpeg });
    const [finished] = await Promise.all([draining, delay(150).then(stop)]);
    assert.equal(finished.status, 200, finished.bytes.toString("utf8"));
  },
);
