import { parentPort, workerData } from "node:worker_threads";
import { warmup, scan } from "../recognition/index.mjs";
try {
  await warmup(workerData.dataDir);
  parentPort.postMessage({ type: "ready" });
} catch (e) {
  parentPort.postMessage({ type: "init-error", error: e.message });
}
parentPort.on("message", async ({ frame, language }) => {
  try {
    const result = await scan(Buffer.from(frame), { dataDir: workerData.dataDir, language });
    parentPort.postMessage({ type: "result", result });
  } catch (e) {
    parentPort.postMessage({ type: "error", error: e.message });
  }
});
