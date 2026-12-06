import { parentPort, workerData } from "node:worker_threads";
import { releaseRecognition, warmup, scanBurst } from "../recognition/index.mjs";

const { dataDir } = workerData;
let active = Promise.resolve();
let closing = false;

async function close() {
  closing = true;
  try {
    await active;
    await releaseRecognition(dataDir);
  } catch (error) {
    parentPort.postMessage({ type: "shutdown-error", error: error.message });
    process.exitCode = 1;
  } finally {
    parentPort.close();
  }
}

async function recognize({ frame, alternate, language }) {
  try {
    const result = await scanBurst(frame, alternate, { dataDir, language });
    parentPort.postMessage({ type: "result", result });
  } catch (error) {
    parentPort.postMessage({ type: "error", error: error.message });
  }
}

try {
  await warmup(dataDir);
  parentPort.on("message", (message) => {
    if (closing) return;
    if (message.type === "shutdown") void close();
    else active = recognize(message);
  });
  parentPort.postMessage({ type: "ready" });
} catch (error) {
  parentPort.postMessage({ type: "init-error", error: error.message });
  await close();
}
