import path from "node:path";
import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import { Store } from "./store.mjs";
import { Catalog, displayCard } from "./catalog.mjs";
import { getScanner } from "./scanner.mjs";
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
    const offline = process.env.POKELOCAL_OFFLINE === "1";
    const ctx = { ...context(), query: q, offline },
      { scanner, store, catalog } = ctx;
    if (p === "/api/scan" && post) {
      if (!request.headers.get("content-type")?.startsWith("image/jpeg"))
        throw error(415, "Камера передаёт JPEG.");
      if (q.language && !["ja", "en", "zh-Hans"].includes(q.language))
        throw error(400, "Неизвестный язык.");
      const result = await scanner.run(await bytes(request, 8 * 1024 * 1024), q.language || null, {
        device: local ? "desktop" : "phone",
        signal: request.signal,
      });
      return json({ ...result, candidates: result.candidates.map(displayCard) });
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
      const image = await catalog.image(q.printing_id, q.variant_id, offline);
      if (!image) throw error(404, "Иллюстрация недоступна.");
      return new Response(new Uint8Array(image), {
        headers: { "Content-Type": "image/avif", "Cache-Control": "private, max-age=86400" },
      });
    }
    if (p === "/api/export" && !post)
      return json(store.backup(), 200, {
        "Content-Disposition": 'attachment; filename="kartoteka.json"',
      });
    if (p === "/api/restore" && post) return json(store.restore(body));
    if (p === "/api/preferences") return json(store.preferences(body));
    if (p === "/api/copies" && !post) return json(addressCopies(ctx, store.all()));
    if (p === "/api/copies/remove" && post) return json({ removed: store.remove(body.id) });
    if (post && ["/api/copies", "/api/copies/edit", "/api/copies/resolve-scan"].includes(p)) {
      let copy;
      if (p === "/api/copies")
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
      ctx.cacheReference(copy.card);
      return json(addressCopies(ctx, [copy])[0]);
    }
    const result = await handleDex(p, body, ctx);
    if (result != null) return json(result);
    throw error(404, "Страница отсутствует.");
  } catch (e) {
    if (e.status) return json({ error: e.message }, e.status);
    if (e.code?.startsWith("ERR_SQLITE") || e.code === "ENOENT" || e.code === "EACCES")
      return json({ error: "Не удалось открыть или обновить локальные данные." }, 500);
    return json({ error: e.message || "Не удалось выполнить действие." }, 400);
  }
}
