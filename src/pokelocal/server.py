"""Same-origin local HTTP API. Incoming frames are read into memory only."""
import hmac
import io
import json
import mimetypes
import secrets
import sqlite3
import threading
from http import HTTPStatus
from concurrent.futures import ThreadPoolExecutor
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import qrcode
import qrcode.image.svg

from .store import DUPLICATE_POLICIES, Store

STATIC = Path(__file__).parent / "static"
MAX_FRAME = 8 * 1024 * 1024
MAX_BACKUP = 64 * 1024 * 1024


class HTTPError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class Application:
    def __init__(self, directory, *, token, phone, ca, offline=False):
        from .catalog import Catalog
        from .recognition import Recognizer
        self.directory = Path(directory)
        self.store = Store(self.directory)
        self.catalog = Catalog(self.directory)
        self.scanner = Recognizer(self.catalog, self.directory)
        self.scan_lock = threading.Lock()
        self.token, self.phone, self.ca = token, phone, ca
        self.offline = offline
        self.session = secrets.token_urlsafe(32)
        self.images = ThreadPoolExecutor(max_workers=2, thread_name_prefix="reference-image")
        self.model_state = "cold"

    def start_warmup(self):
        if not self.scanner.ready:
            return
        self.model_state = "loading"
        def load():
            try:
                self.scanner.warmup()
                self.model_state = "ready"
            except Exception:
                # The next scan retries and returns the underlying error to its caller.
                self.model_state = "cold"
        threading.Thread(target=load, name="model-warmup", daemon=True).start()

    def cache_reference(self, card):
        if not self.offline:
            self.images.submit(self.catalog.image, card["printing_id"], allow_download=True)

    def state(self):
        preferences = self.store.preferences()
        return {"catalog": bool(self.catalog.ready), "scanner": bool(self.scanner.ready), "model_state": self.model_state,
                "scan_language": preferences["scan_language"], "duplicate_policy": preferences["duplicate_policy"],
                "features": {"pokedex": (STATIC / "pokedex.js").exists(),
                             "binder": (STATIC / "binder.js").exists()}}

    def card(self, printing):
        if not isinstance(printing, str) or not printing:
            raise ValueError("Выбери карту.")
        card = self.catalog.get(printing)
        if not card:
            raise HTTPError(404, "Карты пока нет в локальном каталоге.")
        return card

    def dex_state(self, settings=None):
        from .pokedex import get_dex_state
        if settings is None:
            settings = self.store.option("dex", {})
        return get_dex_state(self.directory, settings, self.store.all())

    def feature(self, path, body):
        if path.startswith("/api/binder"):
            from .album_state import binder_view, plan, preview_key
            if path == "/api/binder" and body is None:
                return binder_view(self, self.store.option("binder"))
            if path in {"/api/binder/preview", "/api/binder/save"} and body is not None:
                result = plan(self.dex_state(), body.get("albums"), body.get("mode", "family"))
                key = preview_key(result)
                if path.endswith("/save"):
                    if body.get("preview_key") != key:
                        raise HTTPError(409, "Раскладка изменилась. Открой новый предпросмотр перед сохранением.")
                    self.store.put("binder", result)
                return {"layout": result["layout"], "preview_key": key}
        if path == "/api/pokedex":
            if body is None:
                state = self.dex_state()
            else:
                if not isinstance(body.get("settings"), dict):
                    raise ValueError("Нужны настройки покедекса.")
                state = self.dex_state(body["settings"])
                self.store.put("dex", state["settings"])
            for target in state["targets"]:
                target["card_count"] = len(target["card_ids"])
                target["card_ids"] = target["card_ids"][:1]
            return state
        raise HTTPError(404, "Раздел недоступен.")

    def json_api(self, path, query, body):
        from .album_state import address_copies
        db = self.store
        if path == "/api/status" and body is None:
            return self.state()
        if path == "/api/pokedex/printings" and body is None:
            row = next((t for t in self.dex_state()["targets"] if t["id"] == query.get("target")), None)
            if not row:
                raise HTTPError(404, "Цель отсутствует в текущем профиле.")
            return self.catalog.search(query.get("q", ""), printing_ids=row["card_ids"],
                                       offset=query.get("offset", 0), limit=40)
        if path == "/api/catalog" and body is None:
            return self.catalog.search(query.get("q", ""), language=query.get("language") or None, limit=40)
        if path == "/api/art/printings" and body is None:
            painting = query.get("painting")
            return self.catalog.search(query.get("q", ""), painting_id=painting, language=query.get("language") or None,
                                       limit=int(query.get("limit", 40)), offset=query.get("offset", 0)) if painting else []
        if path == "/api/copies":
            if body is None:
                return address_copies(self, db.all())
            if not isinstance(body.get("request_id"), str):
                raise ValueError("Для добавления нужен идентификатор сканирования.")
            duplicate_of = body.get("duplicate_of")
            if duplicate_of is not None and not isinstance(duplicate_of, str):
                raise ValueError("Для повторного добавления нужен идентификатор экземпляра.")
            printing = body.get("printing_id")
            if not isinstance(printing, str) or not printing:
                raise ValueError("Выбери карту.")
            card = self.card(printing) if duplicate_of is None else {"printing_id": printing}
            copy = db.add(card, bool(body.get("art_only")), body["request_id"],
                          check_duplicates=body.get("check_duplicates") is True,
                          allow_duplicate=body.get("allow_duplicate") is True,
                          duplicate_of=duplicate_of)
            if copy and "disposition" in copy:
                return copy
            if copy:
                self.cache_reference(copy["card"])
            return address_copies(self, [copy])[0] if copy else None
        if path == "/api/copies/remove" and body is not None:
            return {"removed": bool(db.remove(body.get("id")))}
        if path == "/api/copies/resolve-scan" and body is not None:
            copy = db.resolve_scan(body["id"], self.card(body.get("printing_id")))
            if copy:
                self.cache_reference(copy["card"])
                return address_copies(self, [copy])[0]
            return None
        if path == "/api/copies/edit" and body is not None:
            if "printing_id" in body:
                card = self.card(body["printing_id"])
                copy = db.change(body["id"], card=card)
                self.cache_reference(card)
                return address_copies(self, [copy])[0]
            group = body.get("painting_id")
            if not isinstance(group, str) or not 1 <= len(group) <= 300:
                raise ValueError("Выбери стопку.")
            return db.change(body["id"], group=group)
        if path == "/api/export" and body is None:
            return db.backup()
        if path == "/api/restore" and body is not None:
            db.restore(body)
            return {"restored": True}
        if path == "/api/preferences":
            if body is None:
                return db.preferences()
            if "scan_language" in body and body["scan_language"] not in ("", "en", "ja", "zh-Hans"):
                raise ValueError("Выбери язык стопки.")
            if "duplicate_policy" in body and body["duplicate_policy"] not in DUPLICATE_POLICIES:
                raise ValueError("Выбери правило добавления дубликатов.")
            changes = {key: body[key] for key in ("scan_language", "split_languages", "duplicate_policy") if key in body}
            return db.preferences(changes)
        return self.feature(path, body)


class Handler(BaseHTTPRequestHandler):
    server_version = "PokeLocal"
    def log_message(self, fmt, *args):
        pass

    @property
    def app(self):
        return self.server.application

    def send_data(self, data, mime, status=200, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def json(self, data, status=200, headers=None):
        self.send_data(json.dumps(data, ensure_ascii=False, allow_nan=False).encode(), "application/json; charset=utf-8", status, headers)

    def body(self, maximum):
        size = int(self.headers.get("Content-Length", "-1"))
        if size < 0 or size > maximum:
            raise HTTPError(413, "Слишком большой запрос или отсутствует размер.")
        data = self.rfile.read(size)
        if len(data) != size:
            raise ValueError("Запрос прерван.")
        return data

    def dispatch(self, post):
        host = self.headers.get("Host", "")
        if host not in self.server.hosts:
            raise HTTPError(403, "Открой адрес, указанный при запуске.")
        if post:
            origin = self.headers.get("Origin")
            if origin and origin != self.server.scheme + "://" + host:
                raise HTTPError(403, "Открой приложение со своего компьютера.")
        url = urlsplit(self.path)
        path = url.path
        query = {key: values[0] for key, values in parse_qs(url.query).items()}
        local = self.server.desktop
        if path == "/api/pair" and post:
            if self.headers.get_content_type() != "application/json":
                raise HTTPError(415, "Ожидается JSON.")
            pair = json.loads(self.body(4096))
            if not isinstance(pair, dict) or not hmac.compare_digest(str(pair.get("token", "")), self.app.token):
                raise HTTPError(403, "Открой новый QR-код на компьютере.")
            return self.json({"paired": True}, headers={"Set-Cookie": "device=" + self.app.session + "; HttpOnly; Secure; SameSite=Strict; Path=/"})
        if path in {"/api/connect", "/connect/qr.svg", "/connect/ca.crt"}:
            if not local or post:
                raise HTTPError(403, "Открой подключение на домашнем компьютере.")
            if path.endswith("ca.crt"):
                return self.send_data(self.app.ca.read_bytes(), "application/x-x509-ca-cert", headers={"Content-Disposition": 'attachment; filename="pokelocal-ca.crt"'})
            if path.endswith(".svg"):
                output = io.BytesIO()
                qrcode.make(self.app.phone, image_factory=qrcode.image.svg.SvgPathImage, border=4).save(output)
                return self.send_data(output.getvalue(), "image/svg+xml")
            return self.json({"url": self.app.phone})
        if path.startswith("/api/"):
            cookies = SimpleCookie()
            cookies.load(self.headers.get("Cookie", ""))
            if not local and not hmac.compare_digest(cookies["device"].value if "device" in cookies else "", self.app.session):
                raise HTTPError(401, "Открой QR-код подключения на домашнем компьютере.")
            if path == "/api/scan" and post:
                if self.headers.get_content_type() != "image/jpeg":
                    raise HTTPError(415, "Камера должна передать JPEG.")
                if not self.app.scan_lock.acquire(blocking=False):
                    raise HTTPError(429, "Предыдущая карта ещё распознаётся.")
                try:
                    frame = self.body(MAX_FRAME)
                    if not self.app.scanner.ready:
                        raise HTTPError(503, "Подготовь распознаватель на компьютере.")
                    result = self.app.scanner.scan(frame, language=query.get("language"))
                    return self.json(result)
                finally:
                    self.app.scan_lock.release()
            if path == "/api/catalog/image" and not post:
                image = self.app.catalog.image(query.get("printing_id", ""), allow_download=not self.app.offline, variant_id=query.get("variant_id"))
                if image and image.is_file():
                    return self.send_data(image.read_bytes(), mimetypes.guess_type(str(image))[0] or "image/avif")
                raise HTTPError(404, "Эталонное изображение пока недоступно.")
            data = None
            if post:
                if self.headers.get_content_type() != "application/json":
                    raise HTTPError(415, "Ожидается JSON.")
                data = json.loads(self.body(MAX_BACKUP if path == "/api/restore" else 2 * 1024 * 1024))
                if not isinstance(data, dict):
                    raise ValueError("Нужен JSON-объект.")
            payload = self.app.json_api(path, query, data)
            if path == "/api/status":
                payload["desktop"] = local
            return self.json(payload)
        if post:
            raise HTTPError(404, "Адрес не найден.")
        filename = path.lstrip("/") or "index.html"
        if "/" in filename or filename.startswith(".") or not (STATIC / filename).is_file():
            raise HTTPError(404, "Страница не найдена.")
        return self.send_data((STATIC / filename).read_bytes(), mimetypes.guess_type(filename)[0] or "application/octet-stream")

    def handle_api(self, post):
        try:
            self.dispatch(post)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except HTTPError as exc:
            self.json({"error": str(exc)}, exc.status)
        except (ValueError, KeyError, TypeError, sqlite3.IntegrityError) as exc:
            self.json({"error": "Некорректные данные. " + str(exc)[:240]}, HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self.json({"error": "Не удалось выполнить операцию. " + str(exc)[:240]}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_GET(self):
        self.handle_api(False)

    def do_POST(self):
        self.handle_api(True)


def make_server(address, port, app, *, local):
    server = ThreadingHTTPServer((address, port), Handler)
    server.application = app
    server.desktop = local
    server.scheme = "http" if local else "https"
    bound_port = server.server_address[1]
    server.hosts = {f"{address}:{bound_port}"}
    if local:
        server.hosts.add(f"localhost:{bound_port}")
    return server
