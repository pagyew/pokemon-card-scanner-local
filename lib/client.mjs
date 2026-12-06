let pairing;
export function ensurePaired() {
  if (typeof window === "undefined") return Promise.resolve();
  const token = new URLSearchParams(location.hash.slice(1)).get("pair");
  if (!token) return pairing ?? Promise.resolve();
  if (!pairing)
    pairing = (async () => {
      const r = await fetch("/api/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!r.ok) throw Error((await r.json()).error);
      history.replaceState(null, "", location.pathname + location.search);
    })().catch((e) => {
      pairing = undefined;
      throw e;
    });
  return pairing;
}
export async function api(path, body, options = {}) {
  await ensurePaired();
  const opts = { cache: "no-store", ...options };
  if (body !== null && body !== undefined) {
    const image = typeof Blob !== "undefined" && body instanceof Blob;
    Object.assign(opts, {
      method: "POST",
      headers: { "Content-Type": image ? "image/jpeg" : "application/json", ...opts.headers },
      body: image ? body : JSON.stringify(body),
    });
  }
  const r = await fetch(path, opts);
  const result = await r.json();
  if (!r.ok)
    throw Object.assign(Error(result.error || "Не удалось выполнить действие."), {
      status: r.status,
      ...(Number.isSafeInteger(result.scan_event_id)
        ? { scan_event_id: result.scan_event_id }
        : {}),
    });
  return result;
}
export function copyWriteOptions() {
  return { signal: AbortSignal.timeout(8_000) };
}
export const langName = (code) =>
  ({ en: "Английский", ja: "Японский", "zh-Hans": "Китайский (упр.)" })[code] ||
  code ||
  "Выпуск уточняется";
const russianPlural = new Intl.PluralRules("ru");
export function plural(n, forms) {
  const category = russianPlural.select(n);
  return forms[category === "one" ? 0 : category === "few" ? 1 : 2];
}
