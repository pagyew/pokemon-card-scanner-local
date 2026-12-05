"""Local recognition adapter for the pinned CardCorpus models."""

from io import BytesIO
from pathlib import Path
from threading import Lock

from .catalog import CORE_LANGUAGES, normalize_language, normalize_number
from .prepare import model_set_ready

AUTO_LANGUAGES = CORE_LANGUAGES
MAX_BYTES = 16 * 1024 * 1024
MAX_PIXELS = 32_000_000
MIN_SIMILARITY = 0.84
EXACT_SIMILARITY = 0.90
ART_MARGIN = 0.06


class ScannerUnavailable(RuntimeError):
    """The local weights or scanner dependencies are unavailable."""


class _MultipleCards(Exception):
    """Stop the upstream pipeline once the single-card rule has been decided."""


def _result(status, candidates=(), reason=None):
    return {"status": status, "candidates": list(candidates), "reason": reason}


def _printed_number_agrees(record, read):
    if int(read.get("votes") or 0) < 5:
        return False
    number = normalize_number(record["number"])
    code = normalize_number(read.get("code"))
    if code and code == number:
        return True
    if read.get("n") is None or read.get("d") is None:
        return False
    observed = normalize_number(f"{read['n']}/{read['d']}")
    return observed == number


class Recognizer:
    def __init__(self, catalog, data_dir, *, device="auto"):
        self.catalog = catalog
        self.weights = Path(data_dir).expanduser() / "models"
        self.device = device
        self._scanner = None
        self._lock = Lock()

    @property
    def ready(self):
        from importlib.util import find_spec

        return self.catalog.ready and model_set_ready(self.weights) and find_spec("cardcorpus_scanner") is not None

    def warmup(self):
        """Load the model before a collector presents their first card."""
        with self._lock:
            self._engine()

    def _engine(self):
        if self._scanner is not None:
            return self._scanner
        if not self.ready:
            raise ScannerUnavailable("Prepare the local catalog, weights and scanner package first")
        try:
            import numpy as np
            from PIL import Image
            from cardcorpus_scanner.scanner import Scanner, pick_device
            from cardcorpus_scanner.verifier import Pictures

            class CachedPictures(Pictures):
                def get(self, picture):
                    # OpenCV wheels may lack an AVIF decoder. Pillow handles the
                    # mirror format and supplies the same grayscale array.
                    with self.lock:
                        if picture in self.mem:
                            self.mem.move_to_end(picture)
                            return self.mem[picture]
                    data = self._bytes(picture)
                    if data is None:
                        return None
                    try:
                        with Image.open(BytesIO(data)) as source:
                            gray = np.asarray(source.convert("L"))
                    except OSError:
                        return None
                    with self.lock:
                        self.mem[picture] = gray
                        while len(self.mem) > self.keep:
                            self.mem.popitem(last=False)
                    return gray

            class FilteredScanner(Scanner):
                set_filter = None

                def scan_mask(self, catalogs, languages):
                    mask = super().scan_mask(catalogs, languages)
                    if not self.set_filter:
                        return mask
                    rows = self.torch.tensor([
                        self.cards.get(self.stand_in.get(handle, handle), {}).get("set") == self.set_filter
                        for handle in self.index.handles
                    ], dtype=self.torch.bool)
                    return rows if mask is None else mask & rows

            selected_device = pick_device(self.device)
            self._scanner = FilteredScanner.load(
                self.weights, device=selected_device,
                # The upstream verifier only accepts an explicitly offline picture folder
                # if a folder is passed. It then uses our already cached 480 px references.
                mirror=None, picture_folder=self.catalog.image_dir,
                picture_cache=self.catalog.image_dir, picture_width=480,
                # Keep any exported models beside the prepared data instead of using ~/.cache.
                runtime="torch",
            )
            model = self._scanner
            model.verifier.pictures = CachedPictures(base_url=None, cache_dir=self.catalog.image_dir, copy_width=480)
            languages = self.catalog.languages
            positions = np.flatnonzero(np.isin(model.row_language, (*languages, "")))
            if 0 < len(positions) < len(model.index.handles):
                model.matrix = model.matrix[positions].contiguous()
                model.index.embeddings = model.matrix.numpy()
                model.index.handles = [model.index.handles[index] for index in positions]
                model.row_language = model.row_language[positions]
                model.row_catalog = model.row_catalog[positions]
            if selected_device == "cpu":
                self._scanner.use_onnx(folder=self.weights.parent / "onnx")
        except (ImportError, OSError, RuntimeError) as error:
            self._scanner = None
            raise ScannerUnavailable(f"Could not initialize the local scanner: {error}") from error
        return self._scanner

    def scan(self, image_bytes, *, language=None, set_id=None):
        """Recognize one card. The uploaded image stays in memory."""
        from PIL import Image, UnidentifiedImageError

        selected = normalize_language(language)
        if selected and self.catalog.ready and selected not in self.catalog.languages:
            raise ValueError(f"This language is not installed: {selected}")
        if not image_bytes or len(image_bytes) > MAX_BYTES:
            raise ValueError("An image up to 16 MiB is required")
        try:
            with Image.open(BytesIO(image_bytes)) as photo:
                if photo.width * photo.height > MAX_PIXELS:
                    raise ValueError("Use an image with at most 32 megapixels")
                if photo.format not in {"JPEG", "PNG", "WEBP", "AVIF"}:
                    raise ValueError("Use a JPEG, PNG, WebP or AVIF image")
                from PIL import ImageOps

                image = ImageOps.exif_transpose(photo)
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
            raise ValueError("This image could not be decoded") from error
        mask = [selected] if selected else list(AUTO_LANGUAGES)
        with image, self._lock:
            scanner = self._engine()
            scanner.set_filter = set_id
            back_floor = scanner.cfg["rules"]["back_sim"]

            def require_single_card(first):
                # The pinned scanner already dropped edge/junk boxes here.
                # Its final "back" classification depends only on this score.
                fronts = 0
                for card in first["cards"]:
                    score = card.get("back_sim")
                    if not (score is not None and back_floor is not None and score >= back_floor):
                        fronts += 1
                        if fronts > 1:
                            raise _MultipleCards

            try:
                result = scanner.scan(image, languages=mask, on_first=require_single_card)
                decision = self._interpret(result, selected, set_id)
                if selected and not set_id and decision["reason"] == "no_confident_match":
                    result = scanner.scan(image, languages=list(AUTO_LANGUAGES), on_first=require_single_card)
                    return self._localized_art(result, selected, decision)
            except _MultipleCards:
                return _result("unknown", reason="multiple_cards")
        return decision

    def _localized_art(self, result, language, initial):
        # A reference in another language can identify the illustration. It
        # cannot establish which printing is in front of the camera.
        artwork = self._interpret(result, None, None, allow_exact=False)
        if artwork["reason"] == "multiple_cards":
            return artwork
        if artwork["status"] == "art":
            siblings = self.catalog.siblings(artwork["candidates"][0]["painting_id"], language=language)
            if siblings:
                return _result("art", siblings, "printing_unconfirmed")
        return initial

    def _interpret(self, result, language, set_id, *, allow_exact=True):
        cards = [card for card in result.get("cards", ()) if card.get("quality") != "back"]
        if len(cards) != 1:
            if len(cards) > 1:
                return _result("unknown", reason="multiple_cards")
            reason = "card_cut_off" if result.get("cut_off") else "no_card"
            return _result("unknown", reason=reason)
        card = cards[0]
        if card.get("likely_wrong") or card.get("quality") == "likely_wrong":
            return _result("unknown", reason="visual_mismatch")
        candidates = []
        for candidate in card.get("candidates", ()):
            if not candidate.get("print"):
                continue
            record = self.catalog.get(candidate["print"])
            if not record or (language and record["language"] != language) or (set_id and record["set_id"] != set_id):
                continue
            candidates.append({**record, "similarity": float(candidate["sim"])})
        if not candidates or candidates[0]["similarity"] < MIN_SIMILARITY:
            return _result("unknown", reason="no_confident_match")
        best = candidates[0]
        painting = best["painting_id"]
        close = [entry for entry in candidates if best["similarity"] - entry["similarity"] < ART_MARGIN]
        checked = card.get("language_check") or {}
        guess = card.get("language_guess") or {}
        suggested = checked.get("suggested")
        conflict = bool(suggested and suggested != best["language"])
        language_agrees = not conflict and (
            bool(language) or (guess.get("language") == best["language"] and (guess.get("confidence") or 0) >= 0.85)
        )
        if (allow_exact and card.get("quality") == "sure" and best["similarity"] >= EXACT_SIMILARITY
                and language_agrees and _printed_number_agrees(best, card.get("number_read") or {})):
            return _result("exact", candidates)
        if painting and best["similarity"] >= EXACT_SIMILARITY and all(entry["painting_id"] == painting for entry in close):
            return _result("art", candidates, "check_language" if conflict else "printing_unconfirmed")
        return _result("ambiguous", candidates, "check_language" if conflict else "choose_printing")
