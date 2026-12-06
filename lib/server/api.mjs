import path from "node:path";
import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import { Store } from "./store.mjs";
import { Catalog, displayCard } from "./catalog.mjs";
import { getScanner } from "./scanner.mjs";
import { getScanSessions, scanEventId, validSessionId } from "./scan-sessions.mjs";
import { addressCopies, handleDex } from "../dex/index.mjs";
import packageInfo from "../../package.json" with { type: "json" };

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
const error = (status, message) => Object.assign(Error(message), { status });
function equal(left, right) {
  if (typeof left !== "string" || !right) return false;
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function context() {
  const dataDir = process.env.POKELOCAL_DATA;
  const key = Symbol.for("kartoteka.server");
  if (globalThis[key]?.dataDir !== dataDir) {
    const store = new Store(dataDir),
      catalog = new Catalog(dataDir),
      scanner = getScanner(dataDir);
    globalThis[key] = {
      dataDir,
      store,
      catalog,
      scanner,
      card(id) {
        const c = catalog.get(id);
        if (!c) throw error(404, "Карта отсутствует в локальном каталоге.");
        return c;
      },
      copies: () => store.all(),
      cacheReference(c) {
        if (c && process.env.POKELOCAL_OFFLINE !== "1")
          void catalog.image(c.printing_id, null, false).catch(() => {});
      },
    };
  }
  return globalThis[key];
}
async function bytes(request, max) {
  if (Number(request.headers.get("content-length")) > max)
    throw error(413, "Запрос слишком большой.");
  const parts = [];
  let total = 0;
  if (request.body)
    for await (const chunk of request.body) {
      total += chunk.byteLength;
      if (total > max) throw error(413, "Запрос слишком большой.");
      parts.push(chunk);
    }
  return Buffer.concat(parts);
}

const frameLimit = 8 * 1024 * 1024;
async function readScanFrames(request) {
  const contentType = request.headers.get("content-type") ?? "";
  const type = contentType.split(";", 1)[0].trim().toLowerCase();
  if (type === "image/jpeg") return { frame: await bytes(request, frameLimit) };
  if (type !== "multipart/form-data") throw error(415, "Камера передаёт JPEG.");
  // Bound the stream before the native multipart parser buffers its parts.
  const body = await bytes(request, frameLimit * 2 + 4096);
  let parts;
  try {
    parts = await new Response(body, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw error(400, "Не удалось прочитать кадры камеры.");
  }
  const primary = parts.get("frame"),
    alternate = parts.get("alternate");
  if ([...parts.keys()].length !== 2 || !(primary instanceof Blob) || !(alternate instanceof Blob))
    throw error(400, "Нужны два кадра одной карты.");
  for (const part of [primary, alternate]) {
    if (part.type !== "image/jpeg") throw error(415, "Камера передаёт JPEG.");
    if (!part.size) throw error(400, "Камера передала пустой кадр.");
    if (part.size > frameLimit) throw error(413, "Кадр слишком большой.");
  }
  return {
    frame: Buffer.from(await primary.arrayBuffer()),
    alternate: Buffer.from(await alternate.arrayBuffer()),
  };
}
async function readJson(request, max = 1024 * 1024) {
  const raw = await bytes(request, max);
  let data;
  try {
    data = JSON.parse(raw.toString());
  } catch {
    throw error(400, "Не удалось прочитать JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw error(400, "Нужен JSON-объект.");
  return data;
}
const journalPath = /^\/api\/scan-sessions(?:\/([^/]+)(?:\/(events|end|export))?)?$/u;
const attachment = { "Content-Disposition": 'attachment; filename="kartoteka-scan-session.json"' };

function verifyJournalCard(printing, painting) {
  const { catalog } = context();
  if (printing) {
    const card = catalog.get(printing);
    return Boolean(
      card && (!painting || (card.painting_id || "print:" + card.printing_id) === painting),
    );
  }
  return (
    catalog.ready &&
    Boolean(catalog.db.prepare("SELECT 1 FROM cards WHERE painting_id=? LIMIT 1").get(painting))
  );
}

async function journalRoute(request, route, q, role) {
  const [, id, action] = route;
  const journal = getScanSessions(process.env.POKELOCAL_DATA);
  const post = request.method === "POST";
  const limit = (max) => Math.min(scanEventId(q.limit) ?? max, max);
  if (!id && request.method === "GET")
    return json(journal.list({ limit: limit(50), before: q.before }));
  if (!id && post) {
    const data = await readJson(request, 4096);
    if (Object.keys(data).some((field) => field !== "mode"))
      throw error(400, "Неверные данные сеанса.");
    return json({ session: journal.open(role, data.mode ?? "stack", packageInfo.version) }, 201);
  }
  if (request.method === "GET" && !action)
    return json(journal.details(id, { limit: limit(200), before: q.before }));
  if (request.method === "GET" && action === "export")
    return json(
      { schema: "kartoteka-scan-session-v1", ...journal.details(id, { full: true }) },
      200,
      attachment,
    );
  if (post && action === "end") {
    const data = await readJson(request, 4096);
    if (Object.keys(data).some((field) => field !== "preview"))
      throw error(400, "Неверные данные сеанса.");
    return json({ session: journal.end(id, role, data.preview) });
  }
  if (post && action === "events")
    return json(
      { event: journal.feedback(id, role, await readJson(request, 4096), verifyJournalCard) },
      201,
    );
  throw error(405, "Действие недоступно для журнала.");
}

function scanProblem(cause) {
  if (cause.status === 429) return { status: "busy", reason: "busy" };
  return cause.status === 499
    ? { status: "cancelled", reason: "cancelled" }
    : cause.status === 503
      ? { status: "error", reason: "unavailable" }
      : cause.status >= 400 && cause.status < 500
        ? { status: "error", reason: "invalid_request" }
        : { status: "error", reason: "recognition_error" };
}

function problem(cause, extra = {}) {
  if (cause.status) return json({ error: cause.message, ...extra }, cause.status);
  if (cause.code?.startsWith("ERR_SQLITE") || cause.code === "ENOENT" || cause.code === "EACCES")
    return json({ error: "Не удалось открыть или обновить локальные данные.", ...extra }, 500);
  return json({ error: cause.message || "Не удалось выполнить действие.", ...extra }, 400);
}

export async function dispatch(request) {
  try {
    if (!equal(request.headers.get("x-pokelocal-internal"), process.env.POKELOCAL_INTERNAL))
      throw error(403, "Открой Картотеку по адресу из npm start.");
    const local = request.headers.get("x-pokelocal-device") === "desktop",
      url = new URL(request.url),
      p = url.pathname,
      q = Object.fromEntries(url.searchParams),
      post = request.method === "POST";
    if (p === "/api/pair" && post) {
      const { token } = await readJson(request, 4096);
      if (!equal(token, process.env.POKELOCAL_PAIR))
        throw error(403, "Открой новый QR на компьютере.");
      return json({ paired: true }, 200, {
        "Set-Cookie":
          "device=" + process.env.POKELOCAL_SESSION + "; HttpOnly; Secure; SameSite=Strict; Path=/",
      });
    }
    if (["/api/connect", "/api/connect/qr.svg", "/api/connect/ca.crt"].includes(p)) {
      if (!local || post) throw error(403, "Подключение доступно на компьютере.");
      const phone =
        process.env.POKELOCAL_PHONE +
        "/?v=" +
        packageInfo.version +
        "#pair=" +
        process.env.POKELOCAL_PAIR;
      if (p.endsWith(".crt"))
        return new Response(
          await readFile(path.join(process.env.POKELOCAL_DATA, "tls/pokelocal-ca.crt")),
          {
            headers: {
              "Content-Type": "application/x-x509-ca-cert",
              "Content-Disposition": 'attachment; filename="pokelocal-ca.crt"',
              "Cache-Control": "no-store",
            },
          },
        );
      if (p.endsWith(".svg"))
        return new Response(await QRCode.toString(phone, { type: "svg", margin: 2 }), {
          headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" },
        });
      return json({ url: phone, qr: "/api/connect/qr.svg", ca: "/api/connect/ca.crt" });
    }
    const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)device=([^;]+)/)?.[1];
    if (!local && !equal(cookie, process.env.POKELOCAL_SESSION))
      throw error(401, "Подключи телефон через QR на компьютере.");
    const role = local ? "desktop" : "phone";
    if (p === "/api/scanner-history" && request.method === "GET")
      return json({ session: getScanSessions(process.env.POKELOCAL_DATA).lastStack() });
    const route = journalPath.exec(p);
    if (route) return await journalRoute(request, route, q, role);
    const tracked = validSessionId(q.scan_session);
    const record = (event) => {
      if (!tracked) return null;
      try {
        return getScanSessions(process.env.POKELOCAL_DATA).raw(q.scan_session, role, event);
      } catch (journalError) {
        if (!journalError.status) console.error("Не удалось записать событие сканера.");
        return null;
      }
    };
    const offline = process.env.POKELOCAL_OFFLINE === "1";
    const ctx = { ...context(), query: q, offline },
      { scanner, store, catalog } = ctx;
    if (p === "/api/scan" && post) {
      const started = performance.now();
      let framesReceived;
      const trackedScan = (result, http_status) =>
        record({
          kind: "scan",
          result,
          http_status,
          elapsed_ms: performance.now() - started,
          capture: {
            samples: q.samples,
            glare: q.glare,
            peak: q.peak_glare,
            entry: q.entry,
            framesReceived,
          },
          selected_language: ["ja", "en", "zh-Hans"].includes(q.language) ? q.language : null,
        });
      try {
        if (q.language && !["ja", "en", "zh-Hans"].includes(q.language))
          throw error(400, "Неизвестный язык.");
        const { frame, alternate } = await readScanFrames(request);
        framesReceived = alternate ? 2 : 1;
        const result = await scanner.run(frame, q.language || null, {
          alternate,
          device: role,
          signal: request.signal,
        });
        const { diagnostic, ...response } = result;
        const candidates = response.candidates.map(displayCard);
        const id = trackedScan(result, 200);
        return json({ ...response, candidates, ...(id ? { scan_event_id: id } : {}) });
      } catch (cause) {
        if (!tracked) throw cause;
        const id = trackedScan(scanProblem(cause), cause.status ?? 400);
        return problem(cause, id ? { scan_event_id: id } : {});
      }
    }
    const body = post
      ? await readJson(request, p === "/api/restore" ? 64 * 1024 * 1024 : 1024 * 1024)
      : null;
    if (p === "/api/status" && !post) {
      if (scanner.state === "cold") scanner.warm();
      return json({
        catalog: catalog.ready,
        scanner: scanner.installed,
        model_state: scanner.state,
        ...store.preferences(),
        features: { pokedex: true, binder: true },
        desktop: local,
        version: packageInfo.version,
      });
    }
    if (p === "/api/catalog" && !post) {
      const recent = q.browse === "1" && !q.q?.trim() ? store.recentPrintingIds() : [];
      return json(catalog.search(q.q, { ...q, offline, preferCached: !q.q?.trim() }, recent));
    }
    if (p === "/api/art/printings" && !post)
      return json(
        q.painting
          ? catalog.search(q.q, {
              ...q,
              offline,
              preferCached: !q.q?.trim(),
              painting_id: q.painting,
            })
          : [],
      );
    if (p === "/api/catalog/image" && !post) {
      const art = q.reference === "art";
      const image = art
        ? await catalog.artReference(q.printing_id, q.variant_id, q.painting_id, offline)
        : await catalog.image(q.printing_id, q.variant_id, offline);
      if (!image) throw error(404, "Иллюстрация недоступна.");
      return new Response(new Uint8Array(image), {
        headers: {
          "Content-Type": "image/avif",
          "Cache-Control": art ? "private, max-age=60" : "private, max-age=86400",
        },
      });
    }
    if (p === "/api/export" && !post)
      return json(store.backup(), 200, {
        "Content-Disposition": 'attachment; filename="kartoteka.json"',
      });
    if (p === "/api/restore" && post) return json(store.restore(body));
    if (p === "/api/preferences") return json(store.preferences(body));
    if (p === "/api/copies" && !post) return json(addressCopies(ctx, store.all()));
    if (p === "/api/copies/remove" && post) {
      const previous = tracked ? store.get(body.id) : null;
      const removed = store.remove(body.id);
      if (removed && previous)
        record({ kind: "remove", copy: previous, scan_event_id: q.scan_event_id });
      return json({ removed });
    }
    if (post && ["/api/copies", "/api/copies/edit", "/api/copies/resolve-scan"].includes(p)) {
      const adding = p === "/api/copies";
      const wasArt =
        tracked && p.endsWith("/resolve-scan") && store.get(body.id)?.printing_id === null;
      let copy;
      if (adding)
        copy = store.add(
          body.duplicate_of ? { printing_id: body.printing_id } : ctx.card(body.printing_id),
          body,
        );
      else if (p.endsWith("/edit"))
        copy = store.edit(
          body.id,
          body.printing_id ? ctx.card(body.printing_id) : null,
          body.painting_id,
        );
      else copy = store.resolve(body.id, ctx.card(body.printing_id));
      if (!copy || copy.disposition) return json(copy);
      if (adding || (wasArt && copy.printing_id === body.printing_id))
        record({ kind: adding ? "add" : "resolve", copy, scan_event_id: q.scan_event_id });
      ctx.cacheReference(copy.card);
      return json(addressCopies(ctx, [copy])[0]);
    }
    const result = await handleDex(p, body, ctx);
    if (result != null) return json(result);
    throw error(404, "Страница отсутствует.");
  } catch (e) {
    return problem(e);
  }
}
