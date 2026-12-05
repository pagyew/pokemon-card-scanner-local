import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from pokelocal.album_state import address_copies, binder_view, plan, preview_key, slots
from pokelocal.catalog import build_catalog
from pokelocal.pokedex import get_dex_state
from pokelocal.store import Store


class AlbumStateTest(unittest.TestCase):
    def test_group_order_and_species_exclusions_survive_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            catalog = [
                (50, 22, None), (51, 22, 50), (52, 23, None),
                (960, 475, None), (961, 475, 960),
            ]
            species = [
                {"species_id": number, "dex_number": number, "name": str(number), "family": family,
                 "stage": int(parent is not None), "parent": parent, "generation": 1, "types": [],
                 "forms": [], "form_cards": {}, "card_ids": [str(number)]}
                for number, family, parent in catalog
            ]
            (directory / "dex.json").write_text(json.dumps({
                "catalog_mapped": True, "unmapped_cards": 0, "species": species,
            }))
            store = Store(directory)
            store.put("dex", {"display_order":"thematic", "excluded_species":[51]})
            store.restore(store.backup())
            restored = get_dex_state(directory, store.option("dex"))
            self.assertEqual([50,51,960,961,52], [s["species_id"] for s in restored["species"]])
            self.assertNotIn(51, {t["species_id"] for t in restored["targets"]})
            default = get_dex_state(directory)
            self.assertEqual([50,51,52,960,961], [s["species_id"] for s in default["species"]])
            self.assertEqual(5, len(default["targets"]))

    def test_selected_art_uses_painting_across_languages_in_the_saved_pocket(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            store = Store(directory)
            preferred_id = "english/fixture/selected"
            target_id = "species:1"
            source = directory / "fixture.json"
            source.write_text(json.dumps({
                "id": "english/fixture", "language": "en",
                "cards": [{"id": "selected", "name": "Bulbasaur", "painting": {"id": "chosen-art"}}],
            }), encoding="utf-8")
            build_catalog(directory, [source], "fixture")
            (directory / "dex.json").write_text(json.dumps({
                "catalog_mapped": True, "unmapped_cards": 0,
                "species": [{
                    "species_id": 1, "dex_number": 1, "name": "Bulbasaur", "family": 1,
                    "stage": 0, "parent": None, "generation": 1, "types": ["grass"],
                    "forms": [], "form_cards": {}, "card_ids": [preferred_id, "english/fixture/other"],
                }],
            }), encoding="utf-8")

            def dex_state(settings=None):
                return get_dex_state(directory, settings, store.all())

            app = SimpleNamespace(store=store, dex_state=dex_state)
            store.put("binder", plan(dex_state(), [{"id": "main", "name": "Мой альбом", "sheet_count": 1}], "family"))
            other = store.add({
                "printing_id": "english/fixture/other", "painting_id": "other-art",
                "name": "Bulbasaur", "language": "en",
            }, False, str(uuid4()))
            location = address_copies(app, [other])[0]["address"]
            store.change(other["id"], group="chosen-art")
            store.put("dex", {"preferred_prints": {target_id: preferred_id}})

            def pocket():
                return next(slot["target"] for _, _, slot in slots(binder_view(app, store.option("binder"))["layout"])
                            if slot["target"])

            self.assertEqual(preferred_id, pocket()["printing_id"])
            self.assertFalse(pocket()["collected"])
            self.assertNotIn("address", address_copies(app, store.all())[0])
            self.assertNotIn("address", address_copies(app, [other])[0])

            japanese = store.add({
                "printing_id": "japanese/fixture/same", "painting_id": "chosen-art",
                "name": "フシギダネ", "language": "ja",
            }, False, str(uuid4()))
            store.restore(store.backup())
            self.assertTrue(pocket()["collected"])
            copies = {copy["id"]: copy for copy in address_copies(app, store.all())}
            self.assertEqual(location, copies[japanese["id"]]["address"])
            self.assertNotIn("address", copies[other["id"]])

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
