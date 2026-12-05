import { existsSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

// Next bundles the API separately from the launcher. Both own the same process-local scanner.
const scannerKey = Symbol.for("pokelocal.scanner");
const unavailable = () =>
  Object.assign(Error("Локальный распознаватель останавливается."), { status: 503 });

export function getScanner(dataDir) {
  const active = globalThis[scannerKey];
  if (active && active.dataDir !== dataDir)
    throw Error("Папка локального распознавателя изменилась во время работы.");
  return (globalThis[scannerKey] ??= new Scanner(dataDir));
}

export async function stopScanner() {
  await globalThis[scannerKey]?.close();
}

export class Scanner {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.state = "cold";
  }
  get installed() {
    return ["catalog.sqlite3", "models/index", "onnx"].every((name) =>
      existsSync(path.join(this.dataDir, name)),
    );
  }
  warm() {
    if (this.closing || !this.installed || this.worker) return;
    this.state = "loading";
    const worker = new Worker(path.join(process.cwd(), "lib/server/scanner-worker.mjs"), {
      workerData: { dataDir: this.dataDir },
    });
    this.worker = worker;
    this.ready = new Promise((resolve, reject) => {
      this.readyOK = resolve;
      this.readyFail = reject;
    });
    this.ready.catch(() => {});
    const fail = (error) => {
      this.state = this.closing ? "stopping" : "error";
      this.message = error.message;
      this.readyFail(error);
      this.pending?.reject(error);
      this.pending = null;
    };
    worker.on("error", fail);
    this.exited = new Promise((resolve) => {
      worker.once("exit", (code) => {
        if (!this.closing || this.pending) fail(Error("Локальный распознаватель остановился."));
        this.worker = null;
        resolve(code);
      });
    });
    worker.on("message", (message) => {
      if (message.type === "ready") {
        if (!this.closing) this.state = "ready";
        this.readyOK();
        return;
      }
      if (message.type === "init-error" || message.type === "shutdown-error") {
        fail(Error(message.error));
        return;
      }
      if (!this.pending) return;
      const job = this.pending;
      this.pending = null;
      if (message.type === "result") job.resolve(message.result);
      else job.reject(Error(message.error));
    });
  }
  async run(frame, language) {
    if (this.closing) throw unavailable();
    if (!this.installed)
      throw Object.assign(Error("Подготовь локальные данные командой npm run setup."), {
        status: 503,
      });
    if (this.pending || this.occupied)
      throw Object.assign(Error("Предыдущий кадр ещё распознаётся."), { status: 429 });
    this.occupied = true;
    try {
      this.warm();
      await this.ready;
      if (this.closing) throw unavailable();
      return await new Promise((resolve, reject) => {
        this.pending = { resolve, reject };
        this.worker.postMessage({ frame, language });
      });
    } finally {
      this.occupied = false;
    }
  }

  close() {
    if (this.closing) return this.closing;
    this.state = "stopping";
    this.closing = this.stopWorker();
    return this.closing;
  }

  async stopWorker() {
    if (!this.worker) return;
    this.readyFail(unavailable());
    this.worker.postMessage({ type: "shutdown" });
    if ((await this.exited) !== 0)
      throw Error(this.message || "Распознаватель завершился с ошибкой.");
  }
}
