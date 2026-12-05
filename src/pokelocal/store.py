"""Durable user data. Catalog refreshes never replace this database."""
import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from .catalog import display_card

DUPLICATE_POLICIES = ("all", "ask", "skip")
CATALOG_PAINTING = "COALESCE(json_extract(card, '$.painting_id'), 'print:' || json_extract(card, '$.printing_id'))"


class Store:
    def __init__(self, directory: Path):
        directory.mkdir(parents=True, exist_ok=True)
        self.path = directory / "collection.sqlite3"
        with self.db() as db:
            db.executescript(f"""
                CREATE TABLE IF NOT EXISTS copies(
                    id TEXT PRIMARY KEY, created INTEGER NOT NULL, painting_id TEXT NOT NULL,
                    printing_id TEXT, language TEXT, card TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, copy_id TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS duplicate_outcomes(id TEXT PRIMARY KEY, result TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS copies_printing ON copies(printing_id);
                CREATE INDEX IF NOT EXISTS copies_catalog_painting ON copies({CATALOG_PAINTING});
            """)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def all(self):
        with self.db() as db:
            return [self.unpack(row) for row in db.execute("SELECT * FROM copies ORDER BY created DESC,id DESC")]

    @staticmethod
    def unpack(row):
        return {**dict(row), "card": display_card(json.loads(row["card"]))}

    def add(self, card, art_only, request_id, *, check_duplicates=False, allow_duplicate=False, duplicate_of=None):
        # A retry cannot re-add a copy, even if the original addition was undone.
        request_id = str(uuid.UUID(request_id))
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            prior = db.execute("SELECT copy_id FROM requests WHERE id=?", (request_id,)).fetchone()
            if prior:
                row = db.execute("SELECT * FROM copies WHERE id=?", (prior[0],)).fetchone()
                return self.unpack(row) if row else None
            printing = card["printing_id"]
            painting = card.get("painting_id") or "print:" + printing
            if duplicate_of is not None:
                if not allow_duplicate:
                    raise ValueError("Подтверди добавление ещё одного экземпляра.")
                original_id = str(uuid.UUID(duplicate_of))
                original = db.execute("SELECT * FROM copies WHERE id=?", (original_id,)).fetchone()
                if original is None:
                    raise ValueError("Исходный экземпляр уже удалён.")
                original = self.unpack(original)
                if original["card"]["printing_id"] != printing or (original["printing_id"] is None) != art_only:
                    raise ValueError("Выбранная карта отличается от исходного экземпляра.")
                card = original["card"]
                painting = original["painting_id"]
            if allow_duplicate:
                db.execute("DELETE FROM duplicate_outcomes WHERE id=?", (request_id,))
            else:
                prior = db.execute("SELECT result FROM duplicate_outcomes WHERE id=?", (request_id,)).fetchone()
                if prior:
                    return json.loads(prior[0])
                if check_duplicates:
                    policy = self._duplicate_policy(db)
                    if policy != "all":
                        result = self._duplicate(db, printing, painting, art_only, policy)
                        if result is not None:
                            db.execute("INSERT INTO duplicate_outcomes VALUES (?, ?)",
                                       (request_id, json.dumps(result, ensure_ascii=False)))
                            return result
            copy_id = str(uuid.uuid4())
            values = (copy_id, time.time_ns() // 1_000_000, painting,
                      None if art_only else printing, None if art_only else card.get("language"),
                      json.dumps(card, ensure_ascii=False))
            db.execute("INSERT INTO copies VALUES(?,?,?,?,?,?)", values)
            db.execute("INSERT INTO requests VALUES(?,?)", (request_id, copy_id))
            return self.unpack(db.execute("SELECT * FROM copies WHERE id=?", (copy_id,)).fetchone())

    def _duplicate(self, db, printing, painting, art_only, policy):
        column, value = (CATALOG_PAINTING, painting) if art_only else ("printing_id", printing)
        row = db.execute(f"""
            SELECT copies.*, count(*) OVER () AS duplicate_count
            FROM copies WHERE {column} = ? ORDER BY created DESC, id DESC LIMIT 1
        """, (value,)).fetchone()
        if row is None:
            return None
        existing = self.unpack(row)
        return {
            "disposition": "confirm_duplicate" if policy == "ask" else "skipped",
            "duplicate_count": existing.pop("duplicate_count"),
            "match": "art" if art_only else "printing",
            "existing": existing,
        }

    def remove(self, copy_id):
        with self.db() as db:
            return db.execute("DELETE FROM copies WHERE id=?", (copy_id,)).rowcount

    def change(self, copy_id, *, card=None, group=None):
        with self.db() as db:
            if card is not None:
                db.execute("UPDATE copies SET printing_id=?,language=?,painting_id=?,card=? WHERE id=?",
                           (card["printing_id"], card.get("language"), card.get("painting_id") or "print:" + card["printing_id"], json.dumps(card, ensure_ascii=False), copy_id))
            elif group:
                db.execute("UPDATE copies SET painting_id=? WHERE id=?", (group, copy_id))
            row = db.execute("SELECT * FROM copies WHERE id=?", (copy_id,)).fetchone()
            if not row:
                raise ValueError("Экземпляр уже удалён.")
            return self.unpack(row)

    def resolve_scan(self, copy_id, card):
        """Upgrade this presentation only; a manual edit or deletion always wins."""
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""UPDATE copies SET printing_id=?, language=?, card=?
                          WHERE id=? AND printing_id IS NULL
                          AND json_extract(card, '$.painting_id')=?""",
                       (card["printing_id"], card["language"], json.dumps(card, ensure_ascii=False),
                        copy_id, card.get("painting_id")))
            row = db.execute("SELECT * FROM copies WHERE id=?", (copy_id,)).fetchone()
            return self.unpack(row) if row else None

    @staticmethod
    def _option(db, key, default=None):
        row = db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def option(self, key, default=None):
        with self.db() as db:
            return self._option(db, key, default)

    @staticmethod
    def _put(db, key, value):
        db.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (key, json.dumps(value, ensure_ascii=False)))

    def put(self, key, value):
        with self.db() as db:
            self._put(db, key, value)

    def _duplicate_policy(self, db):
        policy = self._option(db, "duplicate_policy", "all")
        return policy if policy in DUPLICATE_POLICIES else "all"

    def preferences(self, changes=None):
        changes = changes or {}
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE" if changes else "BEGIN")
            preferences = self._option(db, "preferences", {})
            if "split_languages" in changes:
                preferences["split_languages"] = bool(changes["split_languages"])
                self._put(db, "preferences", preferences)
            for key in ("scan_language", "duplicate_policy"):
                if key in changes:
                    self._put(db, key, changes[key])
            return {
                **preferences,
                "scan_language": self._option(db, "scan_language", ""),
                "duplicate_policy": self._duplicate_policy(db),
            }

    def backup(self):
        with self.db() as db:
            db.execute("BEGIN")
            return {"format": "pokelocal", "version": 1,
                    "copies": [self.unpack(r) for r in db.execute("SELECT * FROM copies ORDER BY created,id")],
                    "settings": {r["key"]: json.loads(r["value"]) for r in db.execute("SELECT * FROM settings")}}

    def restore(self, backup):
        if not isinstance(backup, dict) or backup.get("format") != "pokelocal" or backup.get("version") != 1:
            raise ValueError("Нужна резервная копия Pokémon Card Scanner Local версии 1.")
        copies, settings = backup.get("copies"), backup.get("settings")
        if not isinstance(copies, list) or not isinstance(settings, dict):
            raise ValueError("В резервной копии отсутствуют экземпляры или настройки.")
        with self.db() as db:
            db.execute("DELETE FROM copies")
            db.execute("DELETE FROM requests")
            db.execute("DELETE FROM duplicate_outcomes")
            db.execute("DELETE FROM settings")
            for c in copies:
                if not isinstance(c, dict) or not isinstance(c.get("card"), dict) or not isinstance(c["card"].get("printing_id"), str):
                    raise ValueError("Повреждена запись карты.")
                if not isinstance(c.get("painting_id"), str) or not isinstance(c.get("created"), int):
                    raise ValueError("Повреждена запись экземпляра.")
                db.execute("INSERT INTO copies VALUES(?,?,?,?,?,?)", (str(uuid.UUID(c["id"])), c["created"], c["painting_id"], c.get("printing_id"), c.get("language"), json.dumps(c["card"], ensure_ascii=False)))
            for key, value in settings.items():
                db.execute("INSERT INTO settings VALUES(?,?)", (key, json.dumps(value, ensure_ascii=False)))
