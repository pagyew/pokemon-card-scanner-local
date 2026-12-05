"""Durable user data. Catalog refreshes never replace this database."""
import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from .catalog import display_card


class Store:
    def __init__(self, directory: Path):
        directory.mkdir(parents=True, exist_ok=True)
        self.path = directory / "collection.sqlite3"
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS copies(
                    id TEXT PRIMARY KEY, created INTEGER NOT NULL, painting_id TEXT NOT NULL,
                    printing_id TEXT, language TEXT, card TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, copy_id TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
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

    def add(self, card, art_only, request_id):
        # A retry cannot re-add a copy, even if the original addition was undone.
        request_id = str(uuid.UUID(request_id))
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            prior = db.execute("SELECT copy_id FROM requests WHERE id=?", (request_id,)).fetchone()
            if prior:
                row = db.execute("SELECT * FROM copies WHERE id=?", (prior[0],)).fetchone()
                return self.unpack(row) if row else None
            copy_id = str(uuid.uuid4())
            printing = card["printing_id"]
            painting = card.get("painting_id") or "print:" + printing
            values = (copy_id, time.time_ns() // 1_000_000, painting,
                      None if art_only else printing, None if art_only else card.get("language"),
                      json.dumps(card, ensure_ascii=False))
            db.execute("INSERT INTO copies VALUES(?,?,?,?,?,?)", values)
            db.execute("INSERT INTO requests VALUES(?,?)", (request_id, copy_id))
            return self.unpack(db.execute("SELECT * FROM copies WHERE id=?", (copy_id,)).fetchone())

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

    def option(self, key, default=None):
        with self.db() as db:
            row = db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
            return json.loads(row[0]) if row else default

    def put(self, key, value):
        with self.db() as db:
            db.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (key, json.dumps(value, ensure_ascii=False)))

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
            db.execute("DELETE FROM settings")
            for c in copies:
                if not isinstance(c, dict) or not isinstance(c.get("card"), dict) or not isinstance(c["card"].get("printing_id"), str):
                    raise ValueError("Повреждена запись карты.")
                if not isinstance(c.get("painting_id"), str) or not isinstance(c.get("created"), int):
                    raise ValueError("Повреждена запись экземпляра.")
                db.execute("INSERT INTO copies VALUES(?,?,?,?,?,?)", (str(uuid.UUID(c["id"])), c["created"], c["painting_id"], c.get("printing_id"), c.get("language"), json.dumps(c["card"], ensure_ascii=False)))
            for key, value in settings.items():
                db.execute("INSERT INTO settings VALUES(?,?)", (key, json.dumps(value, ensure_ascii=False)))
