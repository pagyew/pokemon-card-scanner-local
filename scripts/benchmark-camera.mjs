import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { createServer } from "node:net";
import { platform, arch, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { replayCamera } from "./benchmark-camera-browser.mjs";
import { parseManifest, scoreCamera } from "./benchmark-camera-report.mjs";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../", import.meta.url));
const fps = 15;

async function hashFiles(root, files) {
  const pairs = [];
  for (const file of files.sort()) pairs.push([file, await sha256(join(root, file))]);
  return Object.fromEntries(pairs);
}

async function sha256(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

async function makeFixture(clip, fixture, originalDuration, maxEdge, signal) {
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,start_time:format=duration",
      "-of",
      "json",
      clip,
    ],
    { signal },
  );
  const { streams, format } = JSON.parse(stdout);
  const duration = Number(format.duration);
  const stream = streams[0];
  if (
    !stream ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 120 ||
    Number(stream.start_time) !== 0 ||
    Math.abs(duration - originalDuration) > 0.15
  )
    throw Error(
      "The video must start at zero and match the labelled source interval (up to 120 s).",
    );
  const scale = Math.min(1, maxEdge / Math.max(stream.width, stream.height));
  const size = [stream.width, stream.height].map((n) => Math.round((n * scale) / 2) * 2);
  if (Math.min(...size) < 160) throw Error("The source video is too small for this protocol.");
  await exec(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-threads",
      "1",
      "-i",
      clip,
      "-map",
      "0:v:0",
      "-an",
      "-filter_threads",
      "1",
      "-vf",
      `fps=${fps},scale=${size.join(":")},setsar=1,tpad=start=42:stop=75:color=black,drawbox=color=gray:t=fill:enable='gte(t,1.2)*lt(t,2)'`,
      "-pix_fmt",
      "yuv420p",
      "-threads",
      "1",
      "-f",
      "yuv4mpegpipe",
      fixture,
    ],
    { signal },
  );
  return { duration: duration + 7.8, size, sourceSize: [stream.width, stream.height] };
}

async function freshData(from, to) {
  await mkdir(to);
  // Prepared recognition assets are read-only to the app. No cache directory,
  // collection, journal, TLS material or other mutable state is inherited.
  for (const dir of ["models", "onnx", "ocr"]) await symlink(join(from, dir), join(to, dir), "dir");
  for (const file of ["catalog.sqlite3", "printed-text.sqlite3"]) {
    await copyFile(join(from, file), join(to, file));
  }
}

async function freePort() {
  const socket = createServer();
  try {
    await new Promise((resolve, reject) =>
      socket.once("error", reject).listen(0, "127.0.0.1", resolve),
    );
    return socket.address().port;
  } finally {
    if (socket.listening) await new Promise((resolve) => socket.close(resolve));
  }
}

async function startServer(data, signal, version) {
  const desktopPort = await freePort();
  let phonePort = await freePort();
  while (phonePort === desktopPort) phonePort = await freePort();
  const desktop = "http://127.0.0.1:" + desktopPort;
  const phone = "https://127.0.0.1:" + phonePort;
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("POKELOCAL_")),
    ),
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const server = spawn(
    process.execPath,
    [
      "scripts/serve.mjs",
      "--offline",
      "--data-dir",
      data,
      "--ip",
      "127.0.0.1",
      "--desktop-port",
      String(desktopPort),
      "--port",
      String(phonePort),
    ],
    { cwd: repo, env, stdio: ["ignore", "pipe", "inherit"] },
  );
  let bound = false;
  let stdout = "";
  let launchError;
  server.on("error", (error) => {
    launchError = error;
  });
  server.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout = (stdout + chunk).slice(-4096);
    // This marker comes from this child after both listeners have bound.
    bound ||= stdout.includes("Картотека: " + desktop + "/scan");
  });
  async function stop() {
    if (server.exitCode !== null || server.signalCode !== null || !server.pid) return;
    await new Promise((resolve) => {
      const timeout = setTimeout(() => server.kill("SIGKILL"), 6500);
      server.once("close", () => {
        clearTimeout(timeout);
        resolve();
      });
      server.kill("SIGTERM");
    });
  }
  try {
    let status;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (launchError) throw launchError;
      if (server.exitCode !== null || server.signalCode !== null)
        throw Error("The isolated server exited before the scanner was ready.");
      if (bound) {
        const response = await fetch(desktop + "/api/status", { signal }).catch(() => null);
        if (response?.ok) status = await response.json();
        if (status?.model_state === "ready") {
          if (status.version !== version)
            throw Error(
              "Build version differs from package.json. Run npm run build on this checkout.",
            );
          if (status.scan_language || status.duplicate_policy !== "all")
            throw Error(
              "The isolated scanner must use automatic language and allow duplicate writes.",
            );
          return { desktop, phone, version: status.version, stop };
        }
        if (status?.model_state === "error")
          throw Error("Unable to load prepared recognition models.");
      }
      await wait(250, undefined, { signal });
    }
    throw Error("Timed out waiting for the isolated scanner and its prepared models.");
  } catch (error) {
    await stop();
    throw error;
  }
}

function query(data, file, sql) {
  const database = new DatabaseSync(join(data, file), { readOnly: true });
  try {
    return database.prepare(sql).all();
  } finally {
    database.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" },
      clip: { type: "string" },
      "data-dir": { type: "string" },
      device: { type: "string", default: "desktop" },
      orientation: { type: "string" },
      "max-edge": { type: "string", default: "1280" },
      advance: { type: "string" },
      stationary: { type: "boolean", default: false },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node scripts/benchmark-camera.mjs --manifest FILE --clip VIDEO --data-dir DIR [--stationary] [--device desktop|phone] [--orientation portrait|landscape] [--advance visible|none] [--max-edge 1280|1920]",
    );
    return;
  }
  if (!["1280", "1920"].includes(values["max-edge"]))
    throw Error("Use --max-edge 1280 or 1920 pixels.");
  const maxEdge = Number(values["max-edge"]);
  const advance = values.advance ?? (values.stationary ? "none" : "visible");
  if (values.stationary && advance !== "none")
    throw Error("Use --advance none for a stationary benchmark without manual decisions.");
  if (
    !values.manifest ||
    !values.clip ||
    !values["data-dir"] ||
    !["desktop", "phone"].includes(values.device) ||
    !["visible", "none"].includes(advance)
  )
    throw Error(
      "Provide --manifest, --clip, --data-dir and optionally --device desktop|phone and --advance visible|none.",
    );
  if (
    values.orientation !== undefined &&
    (values.device !== "phone" || !["portrait", "landscape"].includes(values.orientation))
  )
    throw Error("--orientation accepts portrait or landscape and requires --device phone.");
  const orientation = values.device === "phone" ? (values.orientation ?? "portrait") : null;
  const manifestBytes = await readFile(values.manifest);
  const manifest = parseManifest(JSON.parse(manifestBytes), { stationary: values.stationary });
  const clip = await realpath(values.clip);
  const assets = await realpath(values["data-dir"]);
  const clipHash = await sha256(clip);
  if (clipHash !== manifest.source.clip_sha256)
    throw Error("Clip SHA-256 does not match the manifest.");

  const { version } = JSON.parse(await readFile(join(repo, "package.json"), "utf8"));
  const relativePins = [
    "components/scanner/camera-frame.mjs",
    "components/scanner/camera.mjs",
    "components/scanner/capture-burst.mjs",
    "components/scanner/scan-session.mjs",
    "lib/recognition/index.mjs",
    "lib/server/scanner-worker.mjs",
    "scripts/serve.mjs",
    "scripts/benchmark-camera.mjs",
    "scripts/benchmark-camera-browser.mjs",
    "scripts/benchmark-camera-report.mjs",
  ];
  if (existsSync(join(repo, "components/scanner/framing.mjs")))
    relativePins.push("components/scanner/framing.mjs");
  const codePins = await hashFiles(repo, relativePins);
  const build = join(repo, ".next");
  const browserChunks = (await readdir(join(build, "static/chunks"), { recursive: true }))
    .filter((name) => name.endsWith(".js"))
    .map((name) => join("static/chunks", name));
  const builtFiles = await hashFiles(build, ["BUILD_ID", ...browserChunks]);
  const buildPin = createHash("sha256").update(JSON.stringify(builtFiles)).digest("hex");
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const root = await mkdtemp(join(tmpdir(), "kartoteka-camera-"));
  let server;
  try {
    const data = join(root, "data");
    const camera = join(root, "camera.y4m");
    const { signal } = controller;
    const [start, end] = manifest.source.original_interval_s;
    const fixture = await makeFixture(clip, camera, end - start, maxEdge, signal);
    await freshData(assets, data);
    const assetFiles = ["catalog.sqlite3", "printed-text.sqlite3", "models/SHA256SUMS"];
    for (const directory of ["onnx", "ocr"]) {
      for (const file of await readdir(join(data, directory))) {
        if (file.endsWith(".onnx")) assetFiles.push(join(directory, file));
      }
    }
    const catalogPins = await hashFiles(data, assetFiles);
    server = await startServer(data, signal, version);
    const result = await replayCamera({
      ...server,
      fixture: camera,
      device: values.device,
      orientation,
      advance,
      duration: fixture.duration,
      sourceStart: start,
      signal,
    });
    const copies = query(
      data,
      "collection.sqlite3",
      "SELECT id, created, printing_id, painting_id FROM copies ORDER BY created, rowid",
    );
    const links = query(
      data,
      "scan-sessions.sqlite3",
      "SELECT copy_id, scan_event_id FROM events WHERE kind = 'add' AND copy_id IS NOT NULL AND scan_event_id IS NOT NULL ORDER BY id",
    );
    const journalTables = new Set(
      query(
        data,
        "scan-sessions.sqlite3",
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session_capture', 'scan_diagnostic')",
      ).map((row) => row.name),
    );
    const diagnostics = journalTables.has("scan_diagnostic")
      ? query(data, "scan-sessions.sqlite3", "SELECT id, diagnostic FROM scan_diagnostic")
      : [];
    const journal = journalTables.has("session_capture")
      ? query(
          data,
          "scan-sessions.sqlite3",
          "SELECT attempts, manual, discarded, submitted FROM session_capture ORDER BY rowid",
        )
      : null;
    const report = scoreCamera({
      ...result,
      copies,
      presentations: manifest.presentations,
      journalLinks: new Map(links.map((link) => [link.copy_id, link.scan_event_id])),
      journalDiagnostics: new Map(diagnostics.map((row) => [row.id, row.diagnostic])),
    });
    console.log(
      JSON.stringify(
        {
          schema: 1,
          protocol: values.stationary ? "stationary" : "stream",
          source: manifest.source,
          manifest_sha256: createHash("sha256").update(manifestBytes).digest("hex"),
          camera: {
            device: values.device,
            orientation,
            viewport: result.viewport,
            preview: result.preview,
            fps,
            source_size: fixture.sourceSize,
            max_edge: maxEdge,
            fixture_size: fixture.size,
            size: result.camera_size,
            timestamp_granularity_s: 1 / fps,
            advance,
          },
          runtime: {
            version: server.version,
            browser_version: result.browser_version,
            os: platform(),
            arch: arch(),
            node: process.version,
            checkout_files_sha256: codePins,
            next_build_id_sha256: builtFiles.BUILD_ID,
            next_browser_artifacts_sha256: buildPin,
            asset_sha256: catalogPins,
          },
          decisions: result.decisions,
          capture_journal: journal,
          ...report,
        },
        null,
        2,
      ),
    );
  } finally {
    await server?.stop();
    await rm(root, { recursive: true, force: true });
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

await main().catch((error) => {
  // Avoid printing Playwright screenshots, full request objects, or pairing URLs.
  const message = String(error.message).split("\n")[0];
  process.stderr.write(
    "Camera benchmark: " + message.replace(/https?:\/\/[^\s]+#[^\s]*/g, "[pairing URL]") + "\n",
  );
  process.exitCode = error.name === "AbortError" ? 130 : 1;
});
