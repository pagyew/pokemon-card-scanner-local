from io import BytesIO
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image

from pokelocal.catalog import normalize_number
from pokelocal.recognition import Recognizer, _collector_number, _has_localized_title, _isolated_center, _read_full_number


class Records:
    ready = True
    languages = ("en", "ja", "zh-Hans")

    def __init__(self):
        self.cards = {
            name: {
                "printing_id": name, "painting_id": "same-art", "language": language,
                "set_id": name.rsplit("/", 1)[0], "number": number, "name": "Example",
            }
            for name, language, number in [
                ("english/set/025", "en", "025/198"),
                ("japanese/set/026", "ja", "026/198"),
                ("zh-hans/set/145", "zh-Hans", "145/151"),
            ]
        }

    def get(self, printing_id):
        return self.cards.get(printing_id)

    def siblings(self, painting_id, *, language, limit=20):
        return [card for card in self.cards.values()
                if card["painting_id"] == painting_id and card["language"] == language][:limit]

    def search(self, *, language, number, painting_id=None, set_id=None, limit=20):
        return [card for card in self.cards.values() if card["language"] == language
                and normalize_number(card["number"]) == number
                and (not painting_id or card["painting_id"] == painting_id)
                and (not set_id or card["set_id"] == set_id)][:limit]


class RecognitionDecisionTests(unittest.TestCase):
    def setUp(self):
        self.recognizer = Recognizer(Records(), Path("unused"))
        self.card = {
            "quality": "sure",
            "candidates": [
                {"print": "english/set/025", "sim": 0.965},
                {"print": "japanese/set/026", "sim": 0.940},
            ],
            "number_read": {"n": 25, "d": 198, "votes": 15},
            "language_guess": {"language": "en", "confidence": 0.98},
        }

    def test_art_without_number_is_not_a_confirmed_printing(self):
        self.card.pop("number_read")
        result = self.recognizer._interpret({"cards": [self.card]}, None, None)
        self.assertEqual(result["status"], "art")
        self.assertEqual(result["reason"], "printing_unconfirmed")

    def test_different_plausible_art_stays_ambiguous(self):
        self.card.pop("number_read")
        self.recognizer.catalog.cards["japanese/set/026"]["painting_id"] = "different-art"
        result = self.recognizer._interpret({"cards": [self.card]}, None, None)
        self.assertEqual(result["status"], "ambiguous")

    def test_number_with_leading_zero_and_language_concur(self):
        result = self.recognizer._interpret({"cards": [self.card]}, None, None)
        self.assertEqual(result["status"], "exact")
        self.assertEqual(result["candidates"][0]["printing_id"], "english/set/025")

    def test_language_conflict_cannot_confirm_printing(self):
        self.card["language_check"] = {"suggested": "ja"}
        result = self.recognizer._interpret({"cards": [self.card]}, None, None)
        self.assertEqual(result["status"], "art")
        self.assertEqual(result["reason"], "check_language")

    def _scan_first_cards(self, initial_cards, final_cards):
        processing = []

        def scan(_image, *, languages, on_first):
            on_first({"cards": initial_cards})
            processing.append("classified")
            return {"cards": final_cards}

        self.recognizer._scanner = SimpleNamespace(
            cfg={"rules": {"back_sim": 0.6}}, scan=scan,
        )
        with BytesIO() as data:
            with Image.new("RGB", (4, 4)) as image:
                image.save(data, format="JPEG")
            return self.recognizer.scan(data.getvalue()), processing

    def test_multiple_fronts_skip_late_recognition(self):
        result, processing = self._scan_first_cards([
            {"back_sim": 0.2}, {"back_sim": 0.4},
        ], [self.card, self.card])
        self.assertEqual(self.recognizer._interpret({"cards": [self.card, self.card]}, None, None), result)
        self.assertEqual([], processing)

    def test_one_front_and_one_back_run_late_recognition(self):
        result, processing = self._scan_first_cards([
            {}, {"back_sim": 0.6},
        ], [self.card, {"quality": "back"}])
        self.assertEqual("exact", result["status"])
        self.assertEqual(["classified"], processing)

    def test_no_card_is_separate_from_art_match(self):
        result = self.recognizer._interpret({"cards": []}, None, None)
        self.assertEqual(result, {"status": "unknown", "candidates": [], "reason": "no_card"})

    def _localized_scan(self, primary_cards, *, language="zh-Hans", set_id=None, secondary_cards=None):
        passes = []
        if secondary_cards is None:
            secondary_cards = [self.card]

        def scan(_image, *, languages, on_first):
            passes.append((languages, self.recognizer._scanner.set_filter))
            cards = primary_cards if len(passes) == 1 else secondary_cards
            on_first({"cards": cards})
            return {"cards": cards}

        self.recognizer._scanner = SimpleNamespace(cfg={"rules": {"back_sim": 0.6}}, scan=scan)
        with BytesIO() as data:
            with Image.new("RGB", (4, 4)) as image:
                image.save(data, format="JPEG")
            return self.recognizer.scan(data.getvalue(), language=language, set_id=set_id), passes

    def test_artwork_fallback_returns_only_localized_siblings_and_never_exact(self):
        primary = {"quality": "sure", "candidates": [{"print": "zh-hans/set/145", "sim": 0.70}]}
        result, passes = self._localized_scan([primary], language="zh-CN")
        self.assertEqual(result, {
            "status": "art",
            "candidates": [self.recognizer.catalog.get("zh-hans/set/145")],
            "reason": "printing_unconfirmed",
        })
        self.assertEqual(passes, [(["zh-Hans"], None), (["en", "ja", "zh-Hans"], None)])

    def test_artwork_fallback_requires_confirmed_local_sibling(self):
        self.recognizer.catalog.cards["zh-hans/set/145"]["painting_id"] = "different-art"
        result, _ = self._localized_scan([{}])
        self.assertEqual(result["reason"], "no_confident_match")

    def test_artwork_fallback_rejects_competing_art_even_if_number_matches_best(self):
        self.recognizer.catalog.cards["japanese/set/026"]["painting_id"] = "different-art"
        result, _ = self._localized_scan([{}])
        self.assertEqual(result["reason"], "no_confident_match")

    def test_artwork_fallback_preserves_primary_decisions_and_set_filter(self):
        plausible = {"candidates": [{"print": "zh-hans/set/145", "sim": 0.88}]}
        cases = [
            ([], None, "no_card"),
            ([{}, {}], None, "multiple_cards"),
            ([{"likely_wrong": True}], None, "visual_mismatch"),
            ([plausible], None, "choose_printing"),
            ([{}], "zh-hans/set", "no_confident_match"),
        ]
        for cards, set_id, reason in cases:
            with self.subTest(reason=reason, set_id=set_id):
                result, passes = self._localized_scan(cards, set_id=set_id)
                self.assertEqual(result["reason"], reason)
                self.assertEqual(passes, [(["zh-Hans"], set_id)])

    def test_artwork_fallback_rejects_multiple_fronts_and_visual_mismatch(self):
        result, _ = self._localized_scan([{}], secondary_cards=[self.card, self.card])
        self.assertEqual(result["reason"], "multiple_cards")
        result, _ = self._localized_scan([{}], secondary_cards=[{**self.card, "likely_wrong": True}])
        self.assertEqual(result["reason"], "no_confident_match")

    def test_corner_votes_ignore_wide_mid_card_windows(self):
        class FakeLogits:
            def argmax(self, _axis):
                return self

            def tolist(self):
                def encoded(text):
                    return [value for symbol in text for value in (0, charset.index(symbol) + 1)]

                return [encoded("032/188")] * 12 + [encoded("2/123")] * 12

        charset = "0123456789/"
        reader = SimpleNamespace(charset=charset, slots=[{"cx": 0.22, "w": 0.18},
                                                       {"cx": 0.72, "w": 0.37}])
        self.assertEqual(_collector_number(reader, FakeLogits()), "32/188")

    def test_second_reader_requires_agreement_without_inventing_a_digit(self):
        high = lambda text, variant="tight": SimpleNamespace(text=text, confidence=0.98,
                                                                min_confidence=0.85, region="left", variant=variant)
        self.assertIsNone(_read_full_number([high("032/188")], None))
        self.assertIsNone(_read_full_number([high("032/188"), high("032/186")], "32/188"))
        self.assertIsNone(_read_full_number([high("032/18B"), high("032/18B")], None))
        self.assertIsNone(_read_full_number([high("032/188"), high("032/188")], None))
        self.assertEqual(_read_full_number([high("032/188")], "32/188"), "32/188")
        self.assertEqual(_read_full_number([high("０３２／１８８"), high("032 / 188", "wide")], None), "32/188")

    def test_corner_number_can_confirm_a_localized_print_outside_visual_shortlist(self):
        card = {**self.card, "corner_number": "145/151",
                "language_guess": {"language": "zh-Hans", "confidence": 0.97}}
        # The visual model sees the English/Japanese artwork. The independent
        # collector number and observed language uniquely identify its local print.
        result, _ = self._localized_scan([{}], secondary_cards=[card])
        self.assertEqual(result["status"], "exact")
        self.assertEqual(result["candidates"][0]["printing_id"], "zh-hans/set/145")

    def test_selected_language_alone_cannot_confirm_exact_print(self):
        card = {**self.card, "language_guess": {"language": "ja", "confidence": 0.40}}
        result = self.recognizer._interpret({"cards": [card]}, "en", None)
        self.assertEqual(result["status"], "art")

    def test_shared_number_for_multiple_reprints_is_not_exact(self):
        cards = self.recognizer.catalog.cards
        cards["zh-hans/reprint/145"] = {**cards["zh-hans/set/145"], "printing_id": "zh-hans/reprint/145"}
        card = {**self.card, "corner_number": "145/151",
                "language_guess": {"language": "zh-Hans", "confidence": 0.97}}
        result, _ = self._localized_scan([{}], secondary_cards=[card])
        self.assertEqual(result["status"], "art")

    def test_numerical_promo_requires_an_observed_set_code_and_language(self):
        cards = self.recognizer.catalog.cards
        cards["english/set/025"]["number"] = "025"
        engine = SimpleNamespace(corner_reader=SimpleNamespace(
            codes={"english/set": "NEW EN"}, marks={"EN": "en"}, joined_marks={"C": "zh-Hans"},
        ))
        card = {**self.card, "corner_number": "25", "language_guess": {"language": "fr", "confidence": 0.50}}
        raw = {"cards": [card]}
        initial = self.recognizer._interpret(raw, None, None)
        for observed, expected in [(('OLD EN', 'en', None), None), (('NEW', None, None), None),
                                   (('NEW', None, 'en'), 'exact')]:
            with self.subTest(observed=observed), patch("pokelocal.recognition._read_set_code", return_value=observed):
                result = self.recognizer._verified_print(raw, None, None, engine, None, initial)
                self.assertEqual(result and result["status"], expected)

    def test_artwork_print_evidence_requires_a_direct_visual_match_and_a_printed_title(self):
        reader = SimpleNamespace(read_names=lambda _: [SimpleNamespace(
            text="Example", confidence=0.98, min_confidence=0.84,
        )])
        card = {**self.card, "number_read": None, "quad": [[0, 0], [3, 0], [3, 3], [0, 3]]}
        raw = {"cards": [card]}
        initial = self.recognizer._interpret(raw, None, None)
        with patch.object(self.recognizer, "_print_reader", return_value=reader), \
                patch("pokelocal.recognition._upright_card", side_effect=lambda *args: Image.new("RGB", (4, 4))):
            result = self.recognizer._with_print_evidence(raw, initial, None, None, None, None)
            self.assertEqual(result["status"], "art")
            self.assertEqual(result["print_evidence"], "english/set/025")

            card["corner_number"] = "25/99"
            self.assertNotIn("print_evidence", self.recognizer._with_print_evidence(raw, initial, None, None, None, None))
            del card["corner_number"]

            cards = self.recognizer.catalog.cards
            cards["english/reprint/025"] = {**cards["english/set/025"], "printing_id": "english/reprint/025"}
            self.assertNotIn("print_evidence", self.recognizer._with_print_evidence(raw, initial, None, None, None, None))

    def test_title_can_be_corroborated_by_distinct_ocr_windows(self):
        record = self.recognizer.catalog.get("english/set/025")
        tight = SimpleNamespace(text="Example", variant="tight", confidence=0.93, min_confidence=0.51)
        wide = SimpleNamespace(text="Example", variant="wide", confidence=0.77, min_confidence=0.34)
        wrong = SimpleNamespace(text="Another", variant="wide", confidence=0.97, min_confidence=0.93)
        self.assertFalse(_has_localized_title([tight, tight], record))
        self.assertTrue(_has_localized_title([tight, wide], record))
        self.assertFalse(_has_localized_title([tight, wide, wrong], record))

    def test_center_selection_ignores_only_small_off_center_backgrounds(self):
        def detected(x, y, w, h):
            return {"quad": [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], "conf": 0.78,
                    "candidates": [{"print": "english/set/025", "sim": 0.96}]}

        center = detected(140, 80, 220, 320)
        background = detected(371, 12, 87, 130)
        first = {"width": 500, "height": 500, "cards": [center, background], "cut_off": []}
        crop, printing_id = _isolated_center(first, (1000, 1000), 0.60)
        self.assertEqual(crop, (236, 96, 764, 864))
        self.assertEqual(printing_id, "english/set/025")
        first["cards"][1] = detected(263, 100, 220, 320)
        self.assertIsNone(_isolated_center(first, (1000, 1000), 0.60))
        first["cards"][1] = background
        first["cut_off"] = [background]
        self.assertIsNone(_isolated_center(first, (1000, 1000), 0.60))

    def test_exact_print_text_stays_temporal_and_requires_two_moves_for_moderate_visual_confidence(self):
        card = {**self.card, "quality": "unsure", "conf": 0.78, "number_read": None,
                "quad": [[0, 0], [3, 0], [3, 3], [0, 3]],
                "candidates": [{"print": "english/set/025", "sim": 0.828}]}
        raw = {"cards": [card]}
        initial = self.recognizer._interpret(raw, None, None)
        evidence = Mock(return_value="english/set/025")
        self.recognizer._text = SimpleNamespace(ready=True, evidence=evidence)
        with patch.object(self.recognizer, "_print_reader", return_value=object()), \
                patch("pokelocal.recognition._upright_card", side_effect=lambda *args: Image.new("RGB", (4, 4))):
            filtered = self.recognizer._with_readable_printed_text(raw, initial, None, None, None, "set")
            self.assertEqual(filtered, initial)
            evidence.assert_not_called()

            result = self.recognizer._with_readable_printed_text(raw, initial, None, None, None, None)
            self.assertEqual(result["status"], "art")
            self.assertEqual(result["print_evidence"], "english/set/025")
            self.assertEqual(result["candidates"][0]["printing_id"], result["print_evidence"])
            self.assertEqual(evidence.call_args.kwargs["min_moves"], 2)

            card["corner_number"] = "12/198"
            contradiction = self.recognizer._with_readable_printed_text(raw, initial, None, None, None, None)
            self.assertEqual(contradiction, initial)

            card["corner_number"] = "25/198"
            evidence.return_value = "japanese/set/026"
            no_direct_match = self.recognizer._with_readable_printed_text(raw, initial, None, None, None, None)
            self.assertEqual(no_direct_match, initial)


if __name__ == "__main__":
    unittest.main()
