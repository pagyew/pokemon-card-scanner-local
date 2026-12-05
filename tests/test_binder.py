import unittest

from pokelocal.binder import generate_layout, normalize_albums


def album(identifier="a", sheets=2, sides=2, rows=3, cols=3):
    return {"id": identifier, "name": identifier, "sheet_count": sheets, "sides": sides, "rows": rows, "cols": cols}


def target(number, *, family=None, stage=0, parent=None, group=None, form=None, order=0):
    return {
        "id": f"{number}:{form or 'base'}",
        "species_id": number,
        "family": family,
        "stage": stage,
        "parent": parent,
        "group_id": group,
        "form_id": form,
        "order": order,
        "name": str(number),
    }


def pockets(layout):
    return [
        slot["target"]
        for item in layout["albums"]
        for page in item["pages"]
        for slot in page["slots"]
    ]


def placed_ids(layout):
    return [item["id"] for item in pockets(layout) if item]


class BinderLayoutTest(unittest.TestCase):
    def test_book_spreads_keep_first_and_last_page_available(self):
        layout = generate_layout([target(n) for n in range(1, 25)], [
            album("two-sided", rows=2, cols=2),
            album("one-sided", sheets=2, sides=1, rows=1, cols=3),
        ], "dex")
        first, second = layout["albums"]
        self.assertEqual([[1], [2, 3], [4]], [s["pages"] for s in first["spreads"]])
        self.assertEqual(["right", "left", "right", "left"], [p["side"] for p in first["pages"]])
        self.assertEqual([1, 1, 2, 2], [p["sheet"] for p in first["pages"]])
        self.assertEqual([[1], [2]], [s["pages"] for s in second["spreads"]])
        self.assertEqual([4, 4, 4, 4], [len(p["slots"]) for p in first["pages"]])
        self.assertEqual([3, 3], [len(p["slots"]) for p in second["pages"]])
        self.assertEqual(layout["counts"], {"targets": 24, "placed": 22, "capacity": 22})
        self.assertEqual([23, 24], [item["species_id"] for item in layout["overflow"]])

    def test_dex_uses_species_and_keeps_forms_in_selected_order(self):
        selected = [
            target(25, family=10, stage=1),
            target(10, family=10),
            target(11),
            target(25, family=10, stage=1, form="first", order=-1),
        ]
        config = [album("a", sheets=1, rows=1, cols=2)]
        result = generate_layout(selected, config, "dex")
        self.assertEqual(["10:base", "11:base", "25:first", "25:base"], placed_ids(result))
        self.assertEqual(result, generate_layout(reversed(selected), config, "dex"))

    def test_chain_turns_vertical_at_page_edge_and_uses_future_singles(self):
        selected = [
            target(1),
            target(2, family=20),
            target(3, family=20, stage=1, parent=2),
            target(4, family=20, stage=2, parent=3),
            target(5),
            target(6),
        ]
        result = generate_layout(selected, [album()])
        first = [item["species_id"] if item else None for item in pockets(result)[:9]]
        self.assertEqual([1, 2, 5, 6, 3, None, None, 4, None], first)

    def test_chain_crosses_gutter_on_same_row(self):
        selected = [target(n) for n in range(1, 12)] + [
            target(12, family=61),
            target(13, family=61, stage=1, parent=12),
            target(14, family=61, stage=2, parent=13),
        ]
        result = generate_layout(selected, [album()])
        pages = result["albums"][0]["pages"]
        self.assertEqual(12, pages[1]["slots"][2]["target"]["species_id"])
        self.assertEqual([13, 14], [slot["target"]["species_id"] for slot in pages[2]["slots"][:2]])

    def test_filtered_single_species_does_not_fill_earlier_evolution_gaps(self):
        selected = [
            target(2, family=20),
            target(3, family=20, stage=1, parent=2),
            target(4, family=20, stage=1, parent=2),
            target(5, family=20, stage=1, parent=2),
            {**target(6), "family_species_count": 2},
            target(7),
        ]
        result = generate_layout(selected, [album()])
        first = [item["species_id"] if item else None for item in pockets(result)[:9]]
        self.assertEqual([7, 2, 6, 3, 4, 5, None, None, None], first)

    def test_compact_branch_accounts_for_form_specific_evolution(self):
        selected = [
            target(744, family=383),
            target(745, family=383, stage=1, parent=744, form="midday"),
            target(745, family=383, stage=1, parent=744, form="midnight"),
            target(745, family=383, stage=1, parent=744, form="dusk"),
        ]
        page = generate_layout(selected, [album()])["albums"][0]["pages"][0]
        self.assertEqual("744:base", page["slots"][1]["target"]["id"])
        self.assertEqual({"745:midday", "745:midnight", "745:dusk"},
                         {slot["target"]["id"] for slot in page["slots"][3:6]})

    def test_eevee_uses_the_centre_pocket_in_a_three_by_three_page(self):
        children = [134, 135, 136, 196, 197, 470, 471, 700]
        selected = [target(133, family=67), *(target(n, family=67, stage=1, parent=133) for n in children)]
        result = generate_layout(selected, [album()])
        placed = [item["species_id"] for item in pockets(result)[:9]]
        self.assertEqual(133, placed[4])
        self.assertEqual(children, placed[:4] + placed[5:])

    def test_theme_groups_keep_separate_species_without_form_replacement(self):
        selected = [
            target(50, family=22, group="eels"),
            target(51, family=22, stage=1, parent=50),
            target(52),
            target(960, family=475, group="eels"),
            target(961, family=475, stage=1, parent=960),
        ]
        pure = generate_layout(selected, [album()], "family")
        themed = generate_layout(selected, [album()], "thematic")
        self.assertEqual(["50:base", "51:base", "52:base", "960:base", "961:base"], placed_ids(pure))
        page = themed["albums"][0]["pages"][0]
        self.assertEqual([50, 51, 960], [slot["target"]["species_id"] for slot in page["slots"][:3]])
        self.assertEqual(961, page["slots"][5]["target"]["species_id"])
        self.assertEqual(themed, generate_layout(reversed(selected), [album()], "thematic"))

    def test_large_form_set_spans_pages_without_losing_forms(self):
        selected = [target(666, form=f"pattern-{n:02}") for n in range(20)]
        result = generate_layout(selected, [album()])
        self.assertFalse(result["overflow"])
        self.assertEqual({item["id"] for item in selected}, set(placed_ids(result)))
        self.assertEqual(16, pockets(result).count(None))

    def test_chain_that_does_not_fit_is_reported_whole(self):
        selected = [target(1)] + [target(n, family=10, stage=n - 2, parent=n - 1) for n in range(2, 8)]
        result = generate_layout(selected, [album(sheets=3, sides=1, rows=1, cols=2)])
        self.assertEqual(1, result["counts"]["placed"])
        self.assertEqual([f"{n}:base" for n in range(2, 8)], [item["id"] for item in result["overflow"]])

    def test_oversized_tree_splits_into_intact_branches(self):
        selected = [
            target(10, family=10),
            target(11, family=10, stage=1, parent=10),
            target(12, family=10, stage=1, parent=10),
            target(13, family=10, stage=2, parent=11),
            target(14, family=10, stage=2, parent=12),
        ]
        result = generate_layout(selected, [album(sheets=2, sides=1, rows=1, cols=3)])
        self.assertEqual(["10:base", "11:base", "13:base", "12:base", "14:base"], placed_ids(result))
        self.assertFalse(result["overflow"])

    def test_long_chain_overflow_does_not_prevent_centered_eevee(self):
        children = [134, 135, 136, 196, 197, 470, 471, 700]
        selected = [target(n, family=10, stage=n - 1, parent=n - 1 if n > 1 else None) for n in range(1, 5)]
        selected += [target(133, family=67), *(target(n, family=67, stage=1, parent=133) for n in children)]
        result = generate_layout(selected, [album(sheets=1, sides=1)])
        self.assertEqual(133, pockets(result)[4]["species_id"])
        self.assertEqual([1, 2, 3, 4], [item["species_id"] for item in result["overflow"]])

    def test_three_albums_leave_last_180_pockets_as_reserve_after_900_targets(self):
        configured = [album(str(n), sheets=20) for n in range(1, 4)]
        selected = [target(n) for n in range(1, 901)]
        result = generate_layout(selected, configured, "dex")
        self.assertEqual({"targets": 900, "placed": 900, "capacity": 1080}, result["counts"])
        self.assertEqual(900, pockets(result)[899]["species_id"])
        self.assertEqual([None] * 180, pockets(result)[900:])
        self.assertFalse(result["overflow"])

    def test_family_layout_keeps_a_180_pocket_tail_after_900_targets(self):
        eeveelutions = [134, 135, 136, 196, 197, 470, 471, 700]
        families = [
            {**target(1, family=1), "name": "Bulbasaur"},
            {**target(2, family=1, stage=1, parent=1), "name": "Ivysaur"},
            {**target(3, family=1, stage=2, parent=2), "name": "Venusaur"},
            {**target(133, family=133), "name": "Eevee"},
            *(target(n, family=133, stage=1, parent=133) for n in eeveelutions),
        ]
        fixed_ids = {item["species_id"] for item in families}
        selected = families + [target(n) for n in range(1, 901) if n not in fixed_ids]
        result = generate_layout(selected, [album(str(n), sheets=20) for n in range(1, 4)], "family")
        pages = [page for book in result["albums"] for page in book["pages"]]
        self.assertEqual(["Bulbasaur", "Ivysaur", "Venusaur"],
                         [slot["target"]["name"] for slot in pages[0]["slots"][:3]])
        eevee_page = next(page for page in pages if any(
            (slot["target"] or {}).get("species_id") == 133 for slot in page["slots"]
        ))
        self.assertEqual(133, eevee_page["slots"][4]["target"]["species_id"])
        self.assertEqual({133, *eeveelutions},
                         {slot["target"]["species_id"] for slot in eevee_page["slots"]})
        self.assertEqual({"targets": 900, "placed": 900, "capacity": 1080}, result["counts"])
        occupied = pockets(result)
        self.assertTrue(all(occupied[:900]))
        self.assertEqual([None] * 180, occupied[900:])
        self.assertFalse(result["overflow"])

    def test_invalid_mode_or_dimensions_raise(self):
        with self.assertRaises(ValueError):
            normalize_albums([album(rows=0)])
        with self.assertRaises(ValueError):
            generate_layout([], [], "typo")
        with self.assertRaises(ValueError):
            generate_layout([target(1), target(1)], [album()])


if __name__ == "__main__":
    unittest.main()
