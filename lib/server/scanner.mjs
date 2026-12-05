import { existsSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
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
    if (!this.installed || this.worker) return;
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
      if (this.worker !== worker) return;
      this.state = "error";
      this.message = error.message;
      this.readyFail(error);
      this.pending?.reject(error);
      this.pending = null;
      this.worker = null;
      worker.terminate().catch(() => {});
    };
    worker.on("error", fail);
    worker.once("exit", () => fail(Error("Локальный распознаватель остановился.")));
    worker.on("message", (m) => {
      if (m.type === "ready") {
        this.state = "ready";
        this.readyOK();
        return;
      }
      if (m.type === "init-error") {
        fail(Error(m.error));
        return;
      }
      if (!this.pending) return;
      const job = this.pending;
      this.pending = null;
      if (m.type === "result") job.resolve(m.result);
      else job.reject(Error(m.error));
    });
  }
  async run(frame, language) {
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
      return await new Promise((resolve, reject) => {
        this.pending = { resolve, reject };
        this.worker.postMessage({ frame, language });
      });
    } finally {
      this.occupied = false;
    }
  }
}
