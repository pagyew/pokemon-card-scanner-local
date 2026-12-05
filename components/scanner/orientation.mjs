// Some capture drivers mirror the source pixels. The preference applies to that
// camera on this browser, and to both its preview and the frame sent to the model.
const key = (device) => "kartoteka.camera.flip:" + (device || "default");

export function getCameraFlip(device) {
  try {
    return globalThis.localStorage?.getItem(key(device)) === "1";
  } catch {
    return false;
  }
}

export function setCameraFlip(device, value) {
  try {
    if (value) globalThis.localStorage?.setItem(key(device), "1");
    else globalThis.localStorage?.removeItem(key(device));
  } catch {
    // The correction still works in this session when storage is unavailable.
  }
}
