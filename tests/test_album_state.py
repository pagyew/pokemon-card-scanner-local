import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from pokelocal.album_state import address_copies, binder_view, plan, preview_key, slots
from pokelocal.pokedex import get_dex_state
from pokelocal.store import Store


class AlbumStateTest(unittest.TestCase):
    def test_new_printing_fills_the_saved_pocket_and_returns_its_address(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            store = Store(directory)
            printing = {"printing_id": "test/bulbasaur", "name": "Bulbasaur", "language": "en"}
            (directory / "dex.json").write_text(json.dumps({
                "catalog_mapped": True, "unmapped_cards": 0,
                "species": [{
                    "species_id": 1, "dex_number": 1, "name": "Bulbasaur", "family": 1,
                    "stage": 0, "parent": None, "generation": 1, "types": ["grass"],
                    "forms": [], "form_cards": {}, "card_ids": [printing["printing_id"]],
                }],
            }), encoding="utf-8")

            def dex_state(settings=None):
                return get_dex_state(directory, settings, store.all())

            app = SimpleNamespace(store=store, dex_state=dex_state)
            saved = plan(dex_state(), [{"id": "main", "name": "Мой альбом", "sheet_count": 1}], "family")
            store.put("binder", saved)
            before = list(slots(binder_view(app, store.option("binder"))["layout"]))
            self.assertFalse(before[0][2]["target"]["collected"])

            copy = store.add(printing, False, str(uuid4()))
            addressed = address_copies(app, [copy])[0]
            self.assertEqual("Мой альбом · страница 1 · ряд 1, карман 1", addressed["address"])
            self.assertEqual(addressed["address"], address_copies(app, store.all())[0]["address"])

            after = list(slots(binder_view(app, store.option("binder"))["layout"]))
            def position(cell):
                album, page, slot = cell
                return album["id"], page["number"], slot["row"], slot["col"]

            self.assertEqual(position(before[0]), position(after[0]))
            self.assertTrue(after[0][2]["target"]["collected"])
            self.assertEqual(printing["printing_id"], after[0][2]["target"]["printing_id"])
            self.assertEqual(preview_key(saved), preview_key(plan(dex_state(), saved["albums"], "family")))
