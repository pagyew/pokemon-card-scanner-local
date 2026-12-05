from io import BytesIO
import unittest
from pathlib import Path
from types import SimpleNamespace

from PIL import Image

from pokelocal.recognition import Recognizer


class Records:
    ready = True
    languages = ("en", "ja", "zh-Hans")

    def __init__(self):
        self.cards = {
            name: {
                "printing_id": name, "painting_id": "same-art", "language": language,
                "set_id": name.rsplit("/", 1)[0], "number": number,
            }
            for name, language, number in [
                ("english/set/025", "en", "025/198"),
                ("japanese/set/026", "ja", "026/198"),
                ("zh-hans/set/145", "zh-Hans", "145/151"),
            ]
        }

    def get(self, printing_id):
        return self.cards.get(printing_id)

    def siblings(self, painting_id, *, language):
        return [card for card in self.cards.values()
                if card["painting_id"] == painting_id and card["language"] == language]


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


if __name__ == "__main__":
    unittest.main()
