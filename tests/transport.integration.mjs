import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

function call(origin, path, { ca, cookie, body, jpeg, originHeader, signal } = {}) {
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
      {
        ca,
        rejectUnauthorized: true,
        headers,
        signal,
        method: payload === undefined ? "GET" : "POST",
      },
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

async function start(directory, desktopPort, phonePort, cwd = process.cwd()) {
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
    {
      cwd,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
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
    const printingCount =
      "/api/copies/count?" + new URLSearchParams({ printing_id: card.printing_id });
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
    assert.equal((await call(phone, printingCount, { ca })).status, 401);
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
    assert.deepEqual((await call(phone, printingCount, authenticated)).json(), { count: 0 });

    const added = await call(phone, "/api/copies", {
      ...authenticated,
      originHeader: phone,
      body: newCopy,
    });
    assert.equal(added.status, 200, added.bytes.toString("utf8"));
    const copy = added.json();
    assert.equal(copy.printing_id, card.printing_id);
    assert.ok(copy.id);
    assert.deepEqual((await call(phone, printingCount, authenticated)).json(), { count: 1 });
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
    assert.deepEqual((await call(desktop, printingCount)).json(), { count: 0 });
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

const delayedWorker = String.raw`
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
const { dataDir } = workerData;
parentPort.on("message", async ({ type, frame }) => {
  if (type === "shutdown") return parentPort.close();
  const id = Buffer.from(frame).subarray(3).toString();
  appendFileSync(join(dataDir, "worker-jobs"), id + "\n");
  if (id.startsWith("gate-")) {
    const gate = join(dataDir, id);
    while (!existsSync(gate)) await delay(15);
  }
  parentPort.postMessage({ type: "result", result: { status:"unknown", reason:"no_card", candidates:[] } });
});
parentPort.postMessage({ type: "ready" });
`;

async function delayedDeployment(directory) {
  const app = join(directory, "app");
  const server = join(app, "lib", "server");
  await mkdir(server, { recursive: true });
  for (const name of [".next", "scripts", "package.json", "next.config.mjs", "node_modules"])
    await symlink(resolve(name), join(app, name));
  await writeFile(join(server, "scanner-worker.mjs"), delayedWorker);
  await mkdir(join(directory, "models", "index"), { recursive: true });
  await mkdir(join(directory, "onnx"));
  seedCatalog(directory);
  return app;
}

test(
  "HTTP scan gives the other camera its turn and drops a cancelled waiter",
  { timeout: 35000 },
  async (t) => {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    const directory = await mkdtemp(join(tmpdir(), "kartoteka-fair-transport-"));
    const app = await delayedDeployment(directory);
    const [desktopPort, phonePort] = await ports();
    const desktop = `http://${ip}:${desktopPort}`;
    const phone = `https://${ip}:${phonePort}`;
    let stop;
    const release = (id) => writeFile(join(directory, id), "");
    t.after(async () => {
      try {
        await Promise.all([release("gate-first"), release("gate-cancel")]);
        await stop?.();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });

    stop = await start(directory, desktopPort, phonePort, app);
    const { url, ca: caPath } = (await call(desktop, "/api/connect")).json();
    const ca = (await call(desktop, caPath)).bytes;
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get("pair");
    const paired = await call(phone, "/api/pair", { ca, originHeader: phone, body: { token } });
    assert.equal(paired.status, 200);
    const cookie = paired.headers["set-cookie"][0].split(";")[0];

    const scanFrame = (device, id, signal) =>
      call(device === "phone" ? phone : desktop, "/api/scan", {
        ...(device === "phone" ? { ca, cookie, originHeader: phone } : {}),
        jpeg: Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from(id)]),
        signal,
      }).then(
        ({ status }) => status,
        (error) => error.code || error.message,
      );
    const jobs = () => readFile(join(directory, "worker-jobs"), "utf8").catch(() => "");
    async function waitForJob(id) {
      for (let n = 0; n < 100; n++) {
        if ((await jobs()).split("\n").includes(id)) return;
        await delay(20);
      }
      assert.fail(`Worker never received ${id}`);
    }
    const first = scanFrame("desktop", "gate-first");
    await waitForJob("gate-first");
    const waiting = scanFrame("phone", "phone-first");
    await delay(90);
    const sameRole = await scanFrame("desktop", "busy-desktop");
    const third = await scanFrame("phone", "busy-phone");
    await release("gate-first");
    const firstStatus = await first;
    const desktopAfter = scanFrame("desktop", "desktop-after");
    const [waitingStatus, desktopStatus] = await Promise.all([waiting, desktopAfter]);

    const busy = scanFrame("desktop", "gate-cancel");
    await waitForJob("gate-cancel");
    const controller = new AbortController();
    const cancelled = scanFrame("phone", "phone-aborted", controller.signal);
    await delay(90);
    const whileWaiting = await scanFrame("phone", "busy-during-abort");
    controller.abort();
    const cancelledStatus = await cancelled;
    await delay(90);
    const replacement = scanFrame("phone", "phone-replacement");
    await delay(80);
    await release("gate-cancel");
    const [busyStatus, replacementStatus] = await Promise.all([busy, replacement]);

    const observed = {
      firstStatus,
      waitingStatus,
      sameRole,
      third,
      desktopStatus,
      whileWaiting,
      cancelledStatus,
      busyStatus,
      replacementStatus,
      jobs: (await jobs()).trim().split("\n"),
    };
    assert.deepEqual(observed, {
      firstStatus: 200,
      waitingStatus: 200,
      sameRole: 429,
      third: 429,
      desktopStatus: 200,
      whileWaiting: 429,
      cancelledStatus: "ABORT_ERR",
      busyStatus: 200,
      replacementStatus: 200,
      jobs: ["gate-first", "phone-first", "desktop-after", "gate-cancel", "phone-replacement"],
    });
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
