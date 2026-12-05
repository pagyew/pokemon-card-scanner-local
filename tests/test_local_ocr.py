import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pokelocal.local_ocr import (
    MODEL_NAME, MODEL_SHA256, MODEL_URL, LocalOCR, _decode, prepare_local_ocr,
)


class OCRTest(unittest.TestCase):
    def test_prepare_pins_model_and_keeps_it_under_data_dir(self):
        data_dir = Path("example-data")
        with patch("pokelocal.prepare._download", side_effect=lambda url, target, digest: target) as download:
            target = prepare_local_ocr(data_dir)
        self.assertEqual(target, data_dir / "ocr" / MODEL_NAME)
        download.assert_called_once_with(MODEL_URL, target, MODEL_SHA256)

    def test_unverified_model_is_unavailable(self):
        with tempfile.TemporaryDirectory() as temporary:
            reader = LocalOCR(temporary)
            self.assertFalse(reader.ready)
            reader.path.parent.mkdir()
            reader.path.write_bytes(b"not an ONNX model")
            self.assertFalse(reader.ready)

    def test_visible_moves_must_distinguish_reprints_and_missing_transcripts(self):
        from pokelocal.printed_text import _unique

        first = ("a", "en", "eevee", {"gnaw", "tail whap"})
        second = ("b", "en", "eevee", {"gnaw", "quick attack"})
        observed = {"gnaw", "tail whap"}
        self.assertEqual(("a", "en"), _unique([first, second], {"eevee"}, observed, 2))
        self.assertIsNone(_unique([first, second], {"eevee"}, {"gnaw"}, 1))
        self.assertIsNone(_unique([first, ("c", "en", "eevee", first[3])], {"eevee"}, observed, 2))
        self.assertIsNone(_unique([first, ("c", "en", "eevee", set())], {"eevee"}, observed, 2))

    def test_ctc_keeps_repeated_digit_across_blank(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("NumPy is installed with the optional scanner extra")
        scores = np.array([
            [0.02, 0.96, 0.02],
            [0.08, 0.86, 0.06],
            [0.90, 0.05, 0.05],
            [0.10, 0.85, 0.05],
            [0.06, 0.15, 0.79],
        ])
        read = _decode(scores, ["", "1", "/"])
        self.assertEqual(read.text, "11/")
        self.assertAlmostEqual(read.confidence, (0.96 + 0.85 + 0.79) / 3)
        self.assertAlmostEqual(read.min_confidence, 0.79)
