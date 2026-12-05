const unsupportedConstraints = new Set([
  "OverconstrainedError",
  "ConstraintNotSatisfiedError",
  "NotFoundError",
  "DevicesNotFoundError",
  "TypeError",
]);
const denied = new Set(["NotAllowedError", "PermissionDeniedError", "SecurityError"]);

export const cameraUnavailable = "Камере нужен доверенный HTTPS. Открой подключение телефона.";
export const cameraDenied = "Разреши доступ к камере в настройках браузера и попробуй снова.";

export function createCamera(video, onChange, { onOpen, onStop } = {}) {
  const media = navigator.mediaDevices;
  let source = null;
  let epoch = 0;
  let stopped = false;
  let device = "";
  let devices = [];
  let phase = "idle";

  function change() {
    onChange({ phase, device, devices, epoch });
  }

  function release() {
    epoch++;
    const previous = source;
    source = null;
    video.srcObject = null;
    previous?.getTracks().forEach((track) => track.stop());
  }

  function stop(message) {
    release();
    phase = "idle";
    if (!stopped) {
      change();
      onStop?.(message);
    }
  }

  async function enumerate() {
    if (!media?.enumerateDevices) return;
    const generation = epoch;
    try {
      const current = (await media.enumerateDevices()).filter(
        (item) => item.kind === "videoinput" && item.deviceId,
      );
      if (stopped || generation !== epoch) return;
      devices = current;
      if (device && devices.length && !devices.some((item) => item.deviceId === device))
        device = "";
      change();
    } catch {
      // Cameras can still be opened when enumeration is restricted.
    }
  }

  async function open(preferred = device, switching = false) {
    if (!media?.getUserMedia) {
      onStop?.(
        globalThis.isSecureContext
          ? "Этот браузер не предоставляет доступ к камере. Открой сайт в другом браузере или найди карту вручную."
          : cameraUnavailable,
      );
      return;
    }
    release();
    const generation = epoch;
    phase = "opening";
    change();
    try {
      const size = { width: { ideal: 1920 }, height: { ideal: 1440 } };
      const camera = preferred
        ? { deviceId: { exact: preferred } }
        : { facingMode: { ideal: "environment" } };
      let incoming;
      let fallback = false;
      try {
        incoming = await media.getUserMedia({ audio: false, video: { ...size, ...camera } });
      } catch (error) {
        if (stopped || generation !== epoch || !unsupportedConstraints.has(error.name)) throw error;
        incoming = await media.getUserMedia({ audio: false, video: true });
        fallback = true;
      }
      if (stopped || generation !== epoch) {
        incoming.getTracks().forEach((track) => track.stop());
        return;
      }
      source = incoming;
      const track = source.getVideoTracks()[0];
      device = track?.getSettings?.().deviceId || (fallback ? "" : preferred);
      track?.addEventListener(
        "ended",
        () => {
          if (source === incoming) stop("Камера отключилась. Подключи её и включи снова.");
        },
        { once: true },
      );
      video.srcObject = source;
      await video.play();
      if (stopped || generation !== epoch) return;
      phase = "live";
      change();
      onOpen?.(generation, { switching, fallback, preferred });
      void enumerate();
    } catch (error) {
      if (!stopped && generation === epoch) {
        stop(
          denied.has(error.name)
            ? cameraDenied
            : "Камера недоступна. Проверь подключение или найди карту вручную.",
        );
      }
    }
  }

  function switchTo(value) {
    device = value;
    if (phase === "live") void open(value, true);
    else change();
  }

  media?.addEventListener?.("devicechange", enumerate);
  return {
    stop,
    open,
    switchTo,
    current: (generation) => !stopped && phase === "live" && generation === epoch,
    get phase() {
      return phase;
    },
    dispose() {
      stopped = true;
      media?.removeEventListener?.("devicechange", enumerate);
      stop();
    },
  };
}

export function visibleFrame(video, cover) {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!cover || !video.clientWidth || !video.clientHeight) return [0, 0, width, height];
  const scale = Math.max(video.clientWidth / width, video.clientHeight / height);
  const clippedWidth = video.clientWidth / scale;
  const clippedHeight = video.clientHeight / scale;
  return [(width - clippedWidth) / 2, (height - clippedHeight) / 2, clippedWidth, clippedHeight];
}
