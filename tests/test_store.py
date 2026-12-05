import sqlite3
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from pokelocal.store import Store


def print_card(identifier="ja/one", language="ja"):
    return {"printing_id": identifier, "painting_id": "shared", "name": "ピカチュウ", "language": language}


class CollectionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name))

    def test_art_resolution_does_not_add_copy(self):
        record = self.store.add(print_card(), True, str(uuid4()))
        self.assertIsNone(record["printing_id"])
        self.assertIsNone(record["language"])
        changed = self.store.change(record["id"], card=print_card("en/one", "en"))
        self.assertEqual(changed["language"], "en")
        self.assertEqual(len(self.store.all()), 1)

    def test_retry_after_undo_and_genuine_duplicate(self):
        request = str(uuid4())
        a = self.store.add(print_card(), False, request)
        self.assertEqual(a["id"], self.store.add(print_card(), False, request)["id"])
        self.store.add(print_card(), False, str(uuid4()))
        self.store.remove(a["id"])
        self.assertIsNone(self.store.add(print_card(), False, request))
        self.assertEqual(len(self.store.all()), 1)

    def test_backup_is_atomic_and_roundtrips_group_override(self):
        c = self.store.add(print_card(), False, str(uuid4()))
        self.store.change(c["id"], group="manual:split")
        self.store.put("dex", {"preferred_prints": {"species:25": "ja/one"}})
        backup = self.store.backup()
        with self.assertRaises((ValueError, sqlite3.IntegrityError)):
            self.store.restore({**backup, "copies": backup["copies"] * 2})
        self.assertEqual(self.store.backup(), backup)
        self.store.remove(c["id"])
        self.store.restore(backup)
        self.assertEqual(self.store.backup(), backup)
