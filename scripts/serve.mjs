import { parseArgs } from "node:util";
import { createServer } from "node:http";
import { createServer as createTLS } from "node:https";
import { homedir, networkInterfaces } from "node:os";
import { isIPv4 } from "node:net";
import { randomBytes } from "node:crypto";
import path from "node:path";
import next from "next";
import { stopScanner } from "../lib/server/scanner.mjs";
import { certificates } from "../lib/server/tls.mjs";

// Local models may be downloaded, so always verify the upstream HTTPS certificate.
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";

const { values } = parseArgs({
  options: {
    dev: { type: "boolean" },
    offline: { type: "boolean" },
    "data-dir": { type: "string" },
    ip: { type: "string" },
    port: { type: "string", default: "8787" },
    "desktop-port": { type: "string", default: "8786" },
  },
});
const ip =
  values.ip ||
  Object.values(networkInterfaces())
    .flat()
    .find((i) => !i.internal && i.family === "IPv4")?.address ||
  "127.0.0.1";
const desktopPort = Number(values["desktop-port"]),
  phonePort = Number(values.port);
if (!isIPv4(ip) || [desktopPort, phonePort].some((n) => !Number.isInteger(n) || n < 1 || n > 65535))
  throw Error("Проверь IPv4-адрес и порты.");
const dataDir = path.resolve(
  values["data-dir"] ||
    process.env.POKELOCAL_DATA ||
    path.join(homedir(), ".local/share/pokelocal"),
);
const secret = () => randomBytes(32).toString("base64url");
Object.assign(process.env, {
  POKELOCAL_DATA: dataDir,
  POKELOCAL_INTERNAL: secret(),
  POKELOCAL_PAIR: secret(),
  POKELOCAL_SESSION: secret(),
  POKELOCAL_PHONE: `https://${ip}:${phonePort}`,
  POKELOCAL_OFFLINE: values.offline ? "1" : "0",
  // Set in the main process before the worker loads the native ONNX library.
  ORT_DISABLE_TELEMETRY: "1",
  NEXT_TELEMETRY_DISABLED: "1",
});
const tls = await certificates(path.join(dataDir, "tls"), ip);
const app = next({ dev: !!values.dev, hostname: "127.0.0.1", port: desktopPort });
await app.prepare();
const handle = app.getRequestHandler();
function handler(local) {
  const allowed = local
    ? new Set([`localhost:${desktopPort}`, `127.0.0.1:${desktopPort}`])
    : new Set([`${ip}:${phonePort}`]);
  return (req, res) => {
    const host = req.headers.host,
      protocol = local ? "http" : "https";
    if (
      !allowed.has(host) ||
      (req.method !== "GET" &&
        req.method !== "HEAD" &&
        req.headers.origin &&
        req.headers.origin !== protocol + "://" + host)
    ) {
      res.writeHead(403);
      res.end("Недопустимый адрес.");
      return;
    }
    req.headers["x-pokelocal-internal"] = process.env.POKELOCAL_INTERNAL;
    req.headers["x-pokelocal-device"] = local ? "desktop" : "phone";
    delete req.headers["forwarded"];
    delete req.headers["x-forwarded-host"];
    req.headers["x-forwarded-proto"] = protocol;
    if (/^\/connect\/(qr\.svg|ca\.crt)(\?|$)/.test(req.url)) req.url = "/api" + req.url;
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
    res.setHeader("X-Frame-Options", "DENY");
    if (!values.dev) {
      // The dedicated preview worker runs the local detector in WebAssembly.
      // Keep compilation confined to the worker's own script policy.
      const worker = /^\/_next\/static\/chunks\/card-preview-worker\.[a-f0-9]+\.js(?:\?|$)/u.test(
        req.url,
      );
      const scripts = worker ? "'self' 'wasm-unsafe-eval'" : "'self' 'unsafe-inline'";
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; base-uri 'self'; script-src ${scripts}; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'`,
      );
    }
    handle(req, res);
  };
}
const desktop = createServer(handler(true)),
  phone = createTLS({ ...tls, minVersion: "TLSv1.2" }, handler(false));
function listen(server, port, host) {
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, host, ok);
  });
}
try {
  await listen(desktop, desktopPort, "127.0.0.1");
  await listen(phone, phonePort, ip);
} catch (error) {
  desktop.close();
  phone.close();
  throw error;
}
console.log(
  `Картотека: http://127.0.0.1:${desktopPort}/scan\nПодключить телефон: http://127.0.0.1:${desktopPort}/connect`,
);
fetch(`http://127.0.0.1:${desktopPort}/api/status`).catch(() => {});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const sockets = [desktop, phone];
  const listeners = sockets.map(
    (server) =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  // An idle client or unfinished upload must not keep either listener open.
  const deadline = setTimeout(() => {
    for (const server of sockets) server.closeAllConnections();
  }, 5000);
  const outcomes = await Promise.allSettled([...listeners, stopScanner()]);
  clearTimeout(deadline);
  try {
    await app.close();
  } catch (reason) {
    outcomes.push({ status: "rejected", reason });
  }
  for (const outcome of outcomes) {
    if (outcome.status !== "rejected") continue;
    process.exitCode = 1;
    console.error(outcome.reason);
  }
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
