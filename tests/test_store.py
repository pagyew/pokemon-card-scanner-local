import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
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

    def test_following_frame_can_resolve_only_the_same_unconfirmed_copy(self):
        created = self.store.add(print_card(), True, str(uuid4()))
        copy_id = created["id"]
        self.store.change(copy_id, group="my-custom-stack")
        localized = print_card("ja/two", "ja")
        other = {**localized, "painting_id": "unrelated-art"}
        self.assertIsNone(self.store.resolve_scan(copy_id, other)["printing_id"])
        self.assertEqual(self.store.resolve_scan(copy_id, localized)["painting_id"], "my-custom-stack")
        self.assertEqual(self.store.resolve_scan(copy_id, print_card())["printing_id"], "ja/two")
        self.assertEqual(len(self.store.all()), 1)
        self.store.remove(copy_id)
        self.assertIsNone(self.store.resolve_scan(copy_id, localized))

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

    def test_ask_confirmation_uses_the_original_request_and_respects_undo(self):
        first = self.store.add(print_card(), False, str(uuid4()), check_duplicates=True)
        self.store.preferences({"duplicate_policy": "ask"})
        request = str(uuid4())
        pending = self.store.add(print_card(), False, request, check_duplicates=True)
        self.assertEqual({"disposition": "confirm_duplicate", "duplicate_count": 1,
                          "match": "printing", "existing": first}, pending)
        self.assertEqual(pending, self.store.add(print_card(), False, request, check_duplicates=True))
        self.assertEqual(1, len(self.store.all()))

        confirmed = self.store.add(print_card(), False, request, check_duplicates=True, allow_duplicate=True)
        self.assertNotEqual(first["id"], confirmed["id"])
        self.assertEqual(confirmed, self.store.add(print_card(), False, request, check_duplicates=True))
        self.assertEqual(2, len(self.store.all()))
        self.store.remove(confirmed["id"])
        self.assertIsNone(self.store.add(print_card(), False, request, allow_duplicate=True))

    def test_art_duplicates_preserve_different_resolved_printings(self):
        self.store.preferences({"duplicate_policy": "skip"})
        loose = self.store.add(print_card(), True, str(uuid4()), check_duplicates=True)
        self.store.change(loose["id"], group="manual:somewhere")
        for printing, language in (("ja/one", "ja"), ("en/two", "en")):
            result = self.store.add(print_card(printing, language), False, str(uuid4()), check_duplicates=True)
            self.assertEqual(printing, result["printing_id"])
        skipped = self.store.add(print_card(), True, str(uuid4()), check_duplicates=True)
        self.assertEqual(("skipped", 3, "art"), (skipped["disposition"], skipped["duplicate_count"], skipped["match"]))
        self.assertEqual(3, len(self.store.all()))

    def test_skipped_request_stays_skipped_after_reopen_and_other_copy_removal(self):
        first = self.store.add(print_card(), False, str(uuid4()))
        self.store.preferences({"duplicate_policy": "skip", "scan_language": "ja"})
        request = str(uuid4())
        skipped = self.store.add(print_card(), False, request, check_duplicates=True)
        reopened = Store(self.store.path.parent)
        reopened.remove(first["id"])
        self.assertEqual(skipped, reopened.add(print_card(), False, request, check_duplicates=True))
        self.assertEqual([], reopened.all())
        backup = reopened.backup()
        reopened.preferences({"duplicate_policy": "ask"})
        reopened.restore(backup)
        self.assertEqual("skip", reopened.preferences()["duplicate_policy"])
        self.assertEqual("ja", reopened.preferences()["scan_language"])

    def test_skip_serializes_simultaneous_new_requests_and_old_clients_still_add(self):
        self.store.preferences({"duplicate_policy": "skip"})
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(
                lambda request: self.store.add(print_card(), False, request, check_duplicates=True),
                [str(uuid4()), str(uuid4())],
            ))
        self.assertEqual([None, "skipped"], sorted(
            (result.get("disposition") for result in results), key=lambda value: value or "",
        ))
        self.assertEqual(1, len(self.store.all()))
        self.store.add(print_card(), False, str(uuid4()))
        self.assertEqual(2, len(self.store.all()))

    def test_explicit_duplicate_inherits_the_source_stack_and_status(self):
        original = self.store.add(print_card(), True, str(uuid4()))
        source_id = original["id"]
        self.store.change(source_id, group="manual:split")
        with self.assertRaises(ValueError):
            self.store.add(print_card("en/two"), True, str(uuid4()), allow_duplicate=True, duplicate_of=source_id)
        with self.assertRaises(ValueError):
            self.store.add(print_card(), False, str(uuid4()), allow_duplicate=True, duplicate_of=source_id)
        request = str(uuid4())
        second = self.store.add(print_card(), True, request, allow_duplicate=True, duplicate_of=source_id)
        self.assertEqual(second["painting_id"], "manual:split")
        self.assertIsNone(second["printing_id"])
        self.assertNotEqual(second["id"], source_id)
        self.store.remove(source_id)
        self.assertEqual(second, self.store.add(print_card(), True, request,
                                                allow_duplicate=True, duplicate_of=source_id))
