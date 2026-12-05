import unittest
from pathlib import Path

from pokelocal.recognition import Recognizer


class Records:
    def __init__(self):
        self.cards = {
            name: {
                "printing_id": name, "painting_id": "same-art", "language": language,
                "set_id": name.rsplit("/", 1)[0], "number": number,
            }
            for name, language, number in [
                ("english/set/025", "en", "025/198"),
                ("japanese/set/026", "ja", "026/198"),
            ]
        }

    def get(self, printing_id):
        return self.cards.get(printing_id)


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

    def test_no_card_is_separate_from_art_match(self):
        result = self.recognizer._interpret({"cards": []}, None, None)
        self.assertEqual(result, {"status": "unknown", "candidates": [], "reason": "no_card"})


if __name__ == "__main__":
    unittest.main()
