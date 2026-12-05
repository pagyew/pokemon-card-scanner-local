"""Optional, local PP-OCRv5 recognizer for card print marks and names."""

from dataclasses import dataclass
from functools import cached_property
from importlib.util import find_spec
import math
from pathlib import Path


MODEL_NAME = "ch_PP-OCRv5_rec_mobile.onnx"
MODEL_URL = (
    "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/"
    f"onnx/PP-OCRv5/rec/{MODEL_NAME}"
)
MODEL_SHA256 = "5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5"
_HEIGHT = 48
_MAX_WIDTH = 384
_FOOTERS = (
    ("left", "upper", (0.13, 0.923, 0.31, 0.961), False),
    ("left", "middle", (0.13, 0.942, 0.32, 0.981), False),
    ("left", "lower", (0.13, 0.959, 0.33, 0.997), False),
    ("left", "upper-wide", (0.08, 0.921, 0.34, 0.967), True),
    ("left", "lower-wide", (0.08, 0.944, 0.34, 0.991), True),
    ("right", "upper", (0.66, 0.923, 0.97, 0.970), False),
    ("right", "lower", (0.66, 0.946, 0.97, 0.994), True),
)


@dataclass(frozen=True)
class Read:
    """Raw OCR and softmax scores. Scores are not calibrated probabilities."""

    text: str
    confidence: float
    region: str = "line"
    variant: str = "raw"
    min_confidence: float = 0.0


def _model_path(data_dir):
    return Path(data_dir).expanduser() / "ocr" / MODEL_NAME


def prepare_local_ocr(data_dir, *, progress=None):
    """Download and verify the optional model; scan-time code never downloads it."""
    from .prepare import _download

    if progress is not None:
        progress("PP-OCRv5 mobile")
    return _download(MODEL_URL, _model_path(data_dir), MODEL_SHA256)


def _decode(probabilities, symbols):
    """Greedy CTC; adjacent repeats collapse unless separated by a blank."""
    rows = probabilities.argmax(axis=1)
    chosen = [
        (symbols[value], float(probabilities[index, value]))
        for index, value in enumerate(rows)
        if value and (index == 0 or value != rows[index - 1])
    ]
    if not chosen:
        return Read("", 0.0)
    characters, scores = zip(*chosen)
    return Read("".join(characters).strip(), sum(scores) / len(scores),
                min_confidence=min(scores))


class LocalOCR:
    def __init__(self, data_dir):
        self.path = _model_path(data_dir)
        self._verified_file = None

    @property
    def ready(self):
        from .prepare import sha256

        try:
            file = self.path.stat()
            identity = (file.st_ino, file.st_size, file.st_mtime_ns)
            if identity != self._verified_file:
                if sha256(self.path) != MODEL_SHA256:
                    return False
                self._verified_file = identity
        except OSError:
            return False
        return find_spec("onnxruntime") is not None

    @cached_property
    def _engine(self):
        import onnxruntime as rt

        if not self.ready:
            raise RuntimeError("The verified PP-OCRv5 model is unavailable")
        rt.disable_telemetry_events()
        options = rt.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        session = rt.InferenceSession(str(self.path), sess_options=options,
                                      providers=["CPUExecutionProvider"])
        dictionary = session.get_modelmeta().custom_metadata_map.get("character")
        # RapidAI embeds the Paddle CTC dictionary without its blank, plus a
        # final ASCII space class that matches PaddleOCR's use_space_char.
        symbols = [""] + dictionary.split("\n") + [" "] if dictionary else []
        if len(symbols) != session.get_outputs()[0].shape[-1]:
            raise RuntimeError("The PP-OCRv5 character dictionary does not match the model")
        return session, session.get_inputs()[0].name, symbols

    def read_lines(self, images):
        """Read individually cropped horizontal lines from PIL images in order."""
        import numpy as np
        from PIL import Image

        session, input_name, symbols = self._engine
        results = []
        for image in images:
            if not image.width or not image.height:
                results.append(Read("", 0.0))
                continue
            width = max(1, min(_MAX_WIDTH, math.ceil(_HEIGHT * image.width / image.height)))
            padded_width = max(32, math.ceil(width / 32) * 32)
            rgb = np.asarray(image.convert("RGB").resize((width, _HEIGHT), Image.Resampling.BILINEAR))
            tensor = np.zeros((1, 3, _HEIGHT, padded_width), dtype=np.float32)
            tensor[0, :, :, :width] = rgb[:, :, ::-1].transpose(2, 0, 1) / 127.5 - 1
            probabilities = session.run(None, {input_name: tensor})[0][0]
            results.append(_decode(probabilities, symbols))
        return results

    def _read_regions(self, image, regions):
        from PIL import ImageOps

        def lines():
            for _, _, (left, top, right, bottom), contrast in regions:
                with image.crop((round(left * image.width), round(top * image.height),
                                 round(right * image.width), round(bottom * image.height))) as crop:
                    if contrast:
                        with ImageOps.autocontrast(crop.convert("L"), cutoff=1) as adjusted:
                            yield adjusted
                    else:
                        yield crop

        return [
            Read(read.text, read.confidence, region, variant, read.min_confidence)
            for (region, variant, _, _), read in zip(regions, self.read_lines(lines()))
            if read.text
        ]

    def read_numbers(self, image):
        """Read independent bands of the two lower corners of an upright card."""
        return self._read_regions(image, _FOOTERS)

    def read_names(self, image):
        """Read the likely title area of an upright card for optional corroboration."""
        return self._read_regions(image, (
            ("title", "tight", (0.10, 0.035, 0.76, 0.105), False),
            ("title", "wide", (0.045, 0.017, 0.80, 0.128), True),
        ))
