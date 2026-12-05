"""Local recognition adapter for the pinned CardCorpus models."""

from collections import Counter
from io import BytesIO
from pathlib import Path
import re
from threading import Lock
import unicodedata

from .catalog import CORE_LANGUAGES, normalize_language, normalize_number
from .prepare import model_set_ready

AUTO_LANGUAGES = CORE_LANGUAGES
MAX_BYTES = 16 * 1024 * 1024
MAX_PIXELS = 32_000_000
MIN_SIMILARITY = 0.84
EXACT_SIMILARITY = 0.90
ART_MARGIN = 0.06
LANGUAGE_CONFIDENCE = 0.85
ART_LANGUAGE_CONFIDENCE = 0.80
FULL_NUMBER = re.compile(r"\d{1,3}/\d{1,3}\Z")
SHORT_NUMBER = re.compile(r"\d{3}\Z")
OCR_NUMBER = re.compile(r"(?<!\w)\d{1,3}\s*/\s*\d{1,3}(?!\w)")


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


def _collector_number(reader, logits):
    """Free OCR votes in the two physical corners where numbers are printed."""
    rows = logits.argmax(-1).tolist()
    per_slot, remainder = divmod(len(rows), len(reader.slots))
    if not per_slot or remainder:
        return None
    votes = {"left": Counter(), "right": Counter()}
    for i, slot in enumerate(reader.slots):
        x = slot["cx"]
        if slot["w"] >= 0.25 or not (x < 0.36 or x > 0.75):
            continue
        side = votes["left" if x < 0.36 else "right"]
        for row in rows[i * per_slot:(i + 1) * per_slot]:
            text = "".join(reader.charset[value - 1] for j, value in enumerate(row)
                           if value and (j == 0 or value != row[j - 1]))
            if FULL_NUMBER.fullmatch(text) or SHORT_NUMBER.fullmatch(text):
                side[normalize_number(text)] += 1
    winners = []
    for side in votes.values():
        entries = side.most_common(2)
        if entries and entries[0][1] >= 10 and (len(entries) == 1 or entries[0][1] >= 2 * entries[1][1]):
            winners.append(entries[0][0])
    return winners[0] if winners and len(set(winners)) == 1 else None


def _read_set_code(scanner, result, card, image):
    reader = getattr(scanner, "corner_reader", None)
    if reader is None or not card.get("quad"):
        return None, None, None
    from cardcorpus_scanner.corner import mark_language
    from PIL import ImageOps

    with _upright_card(scanner, result, card, image) as crop:
        first = reader.read(crop)
        second = reader.read(ImageOps.autocontrast(crop.convert("L"), cutoff=1))
        if first["text"] != second["text"] or min(first["votes"], second["votes"]) < reader.min_votes:
            return None, None, None
        if max(first["votes"], second["votes"]) < 2 * reader.min_votes:
            return None, None, None
        text = first["text"]
        marked = mark_language(text, reader.marks, reader.joined_marks)
        classifier = scanner.language_classifier
        if classifier is None:
            return text, marked, None
        w, h = crop.size
        # A small detector offset can move the set/language mark out of the
        # classifier's footer crop. Require agreement across two crop views.
        regions = [(0, round(h * 0.025), w, round(h * 1.025)),
                   (round(w * 0.02), round(h * 0.01), round(w * 0.99), round(h * 0.99)),
                   (0, round(-h * 0.025), w, round(h * 0.975))]
        guesses = [classifier.guess(crop.crop(region)) for region in regions]
    strong = [language for language, confidence in guesses if confidence >= LANGUAGE_CONFIDENCE]
    language = strong[0] if len(strong) >= 2 and len(set(strong)) == 1 else None
    return text, marked, language


def _upright_card(scanner, result, card, image):
    width, height = image.size
    quad = [(x * width / result["width"], y * height / result["height"]) for x, y in card["quad"]]
    with image.convert("RGB") as rgb:
        return scanner.hires(rgb, quad)


def _read_full_number(readings, corroboration):
    votes = {}
    for read in readings:
        if read.confidence < 0.90 or read.min_confidence < 0.55:
            continue
        text = unicodedata.normalize("NFKC", read.text)
        numbers = OCR_NUMBER.findall(text)
        if len(numbers) == 1:
            votes.setdefault(normalize_number(numbers[0]), set()).add((read.region, read.variant))
    if len(votes) != 1:
        return None
    number, regions = next(iter(votes.items()))
    return number if len(regions) >= 2 or number == corroboration else None


def _title_key(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text or "").casefold() if c.isalnum())


def _has_localized_title(readings, record):
    name = _title_key(record["name"])
    if len(name) < 2 or record["language"] != "en" and name.isascii():
        return False
    reliable = {_title_key(read.text) for read in readings if read.confidence >= 0.90 and read.min_confidence >= 0.75}
    if reliable:
        return reliable == {name}
    matched = [read for read in readings if _title_key(read.text) == name and read.confidence >= 0.75]
    return len({read.variant for read in matched}) >= 2 and max(read.confidence for read in matched) >= 0.90


def _isolated_center(first, image_size, back_floor):
    """Find one close card in the center while preserving multi-card scenes."""
    if not first or first.get("cut_off") or not first.get("width") or not first.get("height"):
        return None
    width, height = first["width"], first["height"]

    def area(card):
        quad = card["quad"]
        return abs(sum(a[0] * b[1] - a[1] * b[0] for a, b in zip(quad, quad[1:] + quad[:1]))) / 2

    def distance(card):
        x, y = zip(*card["quad"])
        return ((sum(x) / (4 * width) - 0.5) ** 2 + (sum(y) / (4 * height) - 0.5) ** 2) ** 0.5

    fronts = [card for card in first["cards"] if card.get("quad") and (card.get("back_sim") is None
              or back_floor is None or card["back_sim"] < back_floor)]
    if not fronts:
        return None
    main, *others = sorted(fronts, key=area, reverse=True)
    if not others or main["conf"] < 0.55 or distance(main) > 0.16 or not main["candidates"]:
        return None
    candidate = main["candidates"][0]
    if candidate["sim"] < MIN_SIMILARITY or any(distance(card) < 0.22 or 1.65 * area(card) >= area(main) for card in others):
        return None
    x, y = zip(*main["quad"])
    left, top, right, bottom = min(x), min(y), max(x), max(y)
    if left < 4 or top < 4 or right > width - 4 or bottom > height - 4:
        return None
    dx, dy = 0.10 * (right - left), 0.10 * (bottom - top)
    w, h = image_size
    crop = (round(max(0, left - dx) * w / width), round(max(0, top - dy) * h / height),
            round(min(width, right + dx) * w / width), round(min(height, bottom + dy) * h / height))
    return crop, candidate["print"]


class _NumberFit(dict):
    """Preserve the upstream scores and carry the free corner read separately."""

    def __init__(self, scores, printed_number):
        super().__init__(scores or {})
        self.printed_number = printed_number


class Recognizer:
    def __init__(self, catalog, data_dir, *, device="auto"):
        self.catalog = catalog
        self.data_dir = Path(data_dir).expanduser()
        self.weights = self.data_dir / "models"
        self.device = device
        self._scanner = None
        self._ocr = None
        self._text = None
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

                def number_fit(self, strip, cands, nr=None):
                    scores = super().number_fit(strip, cands, nr)
                    if strip is None or not cands or max(c["sim"] for c in cands) < MIN_SIMILARITY:
                        return scores
                    return _NumberFit(scores, _collector_number(self.reader, strip))

                def settle(self, d, ordered, feats, scores, ver, prep, rules, read=None):
                    ordered, evidence = super().settle(d, ordered, feats, scores, ver, prep, rules, read)
                    number = getattr(d["nfit"], "printed_number", None)
                    if number:
                        evidence["corner_number"] = number
                    return ordered, evidence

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
            input_boxes = None

            def require_single_card(first):
                nonlocal input_boxes
                input_boxes = first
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
                exact = self._verified_print(result, selected, set_id, scanner, image, decision)
                if exact:
                    return exact
                supported = self._title_supported_art(result, selected, set_id, scanner, image, decision)
                if supported:
                    decision = supported
                if selected and not set_id and decision["reason"] == "no_confident_match":
                    result = scanner.scan(image, languages=list(AUTO_LANGUAGES), on_first=require_single_card)
                    exact = self._verified_print(result, selected, None, scanner, image, decision)
                    if exact:
                        return exact
                    decision = self._localized_art(result, selected, decision)
                decision = self._with_print_evidence(result, decision, scanner, image, selected, set_id)
                return self._with_readable_printed_text(result, decision, scanner, image, selected, set_id)
            except _MultipleCards:
                return self._recover_center(input_boxes, scanner, image, mask, selected, set_id, require_single_card)

    def _recover_center(self, first, scanner, image, mask, language, set_id, check_single):
        original = _result("unknown", reason="multiple_cards")
        focused = _isolated_center(first, image.size, scanner.cfg["rules"]["back_sim"])
        if not focused:
            return original
        bounds, printing_id = focused
        initial = self.catalog.get(printing_id) or {}
        painting = initial.get("painting_id")
        if not painting:
            return original
        with image.crop(bounds) as crop:
            try:
                result = scanner.scan(crop, languages=mask, on_first=check_single)
            except _MultipleCards:
                return original
            decision = self._interpret(result, language, set_id, allow_exact=False)
            if decision["status"] != "art" or decision["candidates"][0]["painting_id"] != painting:
                return original
            return self._with_print_evidence(result, decision, scanner, crop, language, set_id)

    def _title_supported_art(self, result, selected, set_id, scanner, image, initial):
        """A visible title can independently corroborate a borderline artwork."""
        if initial["reason"] not in {"no_confident_match", "choose_printing"}:
            return None
        card = next((card for card in result.get("cards", ()) if card.get("quality") != "back"), None)
        if not card or not card.get("quad") or card["conf"] < 0.60:
            return None
        ranked = sorted(self._candidates(card, None, set_id), key=lambda candidate: -candidate["similarity"])
        if not ranked:
            return None
        best = ranked[0]
        painting, similarity = best["painting_id"], best["similarity"]
        guess = card.get("language_guess") or {}
        language = best["language"]
        if not painting or similarity < 0.78 or language != guess.get("language") or guess.get("confidence", 0) < 0.90:
            return None
        if selected and selected != language or any(candidate["painting_id"] != painting and
                                                    similarity - candidate["similarity"] < 0.085 for candidate in ranked[1:]):
            return None
        reader = self._print_reader()
        if reader is not None:
            with _upright_card(scanner, result, card, image) as crop:
                if _has_localized_title(reader.read_names(crop), best):
                    return _result("art", [candidate for candidate in ranked if candidate["language"] == language],
                                   "printing_unconfirmed")
        return None

    def _print_reader(self):
        if not (self.data_dir / "ocr").is_dir():
            return None
        if self._ocr is None:
            from .local_ocr import LocalOCR

            self._ocr = LocalOCR(self.data_dir)
        return self._ocr if self._ocr.ready else None

    def _with_readable_printed_text(self, result, decision, scanner, image, selected, set_id):
        """Use independently read printed lines to supplement one visual match."""
        # A set-filtered visual shortlist cannot establish a gap to other artwork.
        if set_id or decision.get("print_evidence") or decision["reason"] not in {
                "no_confident_match", "printing_unconfirmed", "check_language", "choose_printing"}:
            return decision
        cards = [card for card in result.get("cards", ()) if card.get("quality") != "back"]
        if len(cards) != 1:
            return decision
        card = cards[0]
        if not card.get("quad") or card.get("likely_wrong") or card.get("quality") == "likely_wrong":
            return decision
        ranked = sorted(self._candidates(card, None, None), key=lambda candidate: -candidate["similarity"])
        if not ranked or not ranked[0]["painting_id"]:
            return decision
        best = ranked[0]
        painting, similarity = best["painting_id"], best["similarity"]
        rival = max((candidate["similarity"] for candidate in ranked[1:] if candidate["painting_id"] != painting),
                    default=0.0)
        strong = card.get("quality") == "sure" and similarity >= MIN_SIMILARITY and similarity - rival >= ART_MARGIN
        if not strong and (similarity < 0.82 or similarity - rival < 0.15 or card["conf"] < 0.65):
            return decision
        ocr = self._print_reader()
        if ocr is None:
            return decision
        if self._text is None:
            from .printed_text import PrintedTextReader

            self._text = PrintedTextReader(self.data_dir, ocr)
        if not self._text.ready:
            return decision
        guess = card.get("language_guess") or {}
        observed = guess.get("language") if (guess.get("confidence") or 0) >= LANGUAGE_CONFIDENCE else None
        with _upright_card(scanner, result, card, image) as crop:
            resolved = self._text.evidence(crop, painting, selected_language=selected,
                                           observed_language=observed, min_moves=1 if strong else 2)
        direct = next((candidate for candidate in ranked if candidate["painting_id"] == painting
                       and candidate["printing_id"] == resolved and similarity - candidate["similarity"] < ART_MARGIN), None)
        if not direct:
            return decision
        expected = normalize_number(direct["number"])
        number = card.get("corner_number")
        if number and number != expected:
            # A different established number is a conflict. An unlisted
            # denominator can be a truncated read of the same visible number.
            if (number.split("/", 1)[0] != expected.split("/", 1)[0]
                    or self.catalog.search(language=direct["language"], number=number, limit=1)):
                return decision
        alternatives = [candidate for candidate in ranked if candidate is not direct
                        and candidate["language"] == direct["language"]]
        return {**_result("art", [direct, *alternatives], "printing_unconfirmed"), "print_evidence": resolved}

    def _with_print_evidence(self, result, decision, scanner, image, selected, set_id):
        """Expose possible exact identity for a later independent camera frame."""
        if decision["status"] != "art":
            return decision
        card = next(card for card in result["cards"] if card.get("quality") != "back")
        observation = card.get("language_guess") or {}
        language = observation.get("language")
        if language not in CORE_LANGUAGES or (observation.get("confidence") or 0) < ART_LANGUAGE_CONFIDENCE:
            return decision
        if selected and selected != language or not card.get("quad"):
            return decision
        painting = decision["candidates"][0]["painting_id"]
        siblings = self.catalog.siblings(painting, language=language, limit=2)
        if len(siblings) != 1:
            return decision
        printing = siblings[0]
        if set_id and printing["set_id"] != set_id:
            return decision
        physical_number = card.get("corner_number")
        if physical_number and physical_number != normalize_number(printing["number"]):
            return decision
        direct = next((candidate for candidate in decision["candidates"]
                       if candidate["printing_id"] == printing["printing_id"]), None)
        if not direct or direct.get("similarity", 0) < EXACT_SIMILARITY:
            return decision
        reader = self._print_reader()
        if reader is not None:
            with _upright_card(scanner, result, card, image) as crop:
                if _has_localized_title(reader.read_names(crop), printing):
                    return {**decision, "print_evidence": printing["printing_id"]}
        return decision

    def _verified_print(self, result, selected, set_id, scanner, image, initial):
        """Identify a print from a visual shortlist and independently read print marks."""
        if initial["status"] == "exact" or initial["reason"] not in {
                "no_confident_match", "printing_unconfirmed", "check_language", "choose_printing"}:
            return None
        cards = [card for card in result.get("cards", ()) if card.get("quality") != "back"]
        if len(cards) != 1:
            return None
        card = cards[0]
        if card.get("likely_wrong") or card.get("quality") == "likely_wrong":
            return None
        ranked = sorted(self._candidates(card, None, None), key=lambda candidate: -candidate["similarity"])
        if not ranked or ranked[0]["similarity"] < MIN_SIMILARITY:
            return None
        number = card.get("corner_number")
        if number:
            result_from_number = self._match_print(number, card, ranked, selected, set_id, scanner, result, image)
            if result_from_number:
                return result_from_number
        reader = self._print_reader() if card.get("quad") else None
        if reader is None:
            return None
        with _upright_card(scanner, result, card, image) as crop:
            observed = _read_full_number(reader.read_numbers(crop), number)
        if not observed or observed == number:
            return None
        return self._match_print(observed, card, ranked, selected, set_id, scanner, result, image)

    def _match_print(self, number, card, ranked, selected, set_id, scanner, result, image):
        """Use a free number read without filling in missing or uncertain digits."""
        guess = card.get("language_guess") or {}
        language = guess.get("language")
        known_language = (guess.get("confidence") or 0) >= LANGUAGE_CONFIDENCE
        code = None
        if "/" not in number:
            if not any(n["similarity"] >= MIN_SIMILARITY and normalize_number(n["number"]) == number for n in ranked):
                return None
            code, marked_language, refined_language = _read_set_code(scanner, result, card, image)
            if not code:
                return None
            if known_language:
                if (marked_language and marked_language != language
                        or refined_language and refined_language != language):
                    return None
            else:
                if marked_language and refined_language and marked_language != refined_language:
                    return None
                language = marked_language or refined_language
                known_language = bool(language)
        if not known_language or language not in CORE_LANGUAGES:
            return None
        if selected and language != selected:
            return None

        anchor = ranked[0]
        painting = anchor["painting_id"]
        near = [candidate for candidate in ranked
                if anchor["similarity"] - candidate["similarity"] < ART_MARGIN]
        direct = [candidate for candidate in near if candidate["similarity"] >= MIN_SIMILARITY
                  and candidate["language"] == language and (not set_id or candidate["set_id"] == set_id)
                  and normalize_number(candidate["number"]) == number]
        if code:
            # A bare code such as a promo-series abbreviation proves the
            # set only. The language still needs its own observation.
            if len(direct) != 1:
                return None
            current_set = direct[0]["set_id"]
            catalog_name = current_set.split("/", 1)[0]
            possible_sets = [key for key, printed in scanner.corner_reader.codes.items()
                             if key.startswith(f"{catalog_name}/") and code in {printed, printed.split(" ", 1)[0]}]
            if possible_sets != [current_set]:
                return None
            set_id = current_set
        same_art = painting and all(candidate["painting_id"] == painting for candidate in near)
        if len(direct) == 1:
            target = direct[0]
        elif not direct and same_art and anchor["similarity"] >= EXACT_SIMILARITY and not set_id:
            target = None
        else:
            return None
        identity = target["painting_id"] if target else painting
        eligible = self.catalog.search(language=language, number=number, painting_id=identity,
                                       set_id=set_id, limit=2)
        if len(eligible) != 1:
            return None
        confirmed = eligible[0]
        if target and target["printing_id"] != confirmed["printing_id"]:
            return None
        suggestions = [record for record in ranked if record["language"] == language
                       and (not set_id or record["set_id"] == set_id)
                       and record["printing_id"] != confirmed["printing_id"]]
        return _result("exact", [target or confirmed, *suggestions])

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
        candidates = self._candidates(card, language, set_id)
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
            guess.get("language") == best["language"] and (guess.get("confidence") or 0) >= LANGUAGE_CONFIDENCE
        )
        if (allow_exact and card.get("quality") == "sure" and best["similarity"] >= EXACT_SIMILARITY
                and language_agrees and _printed_number_agrees(best, card.get("number_read") or {})):
            return _result("exact", candidates)
        if painting and best["similarity"] >= EXACT_SIMILARITY and all(entry["painting_id"] == painting for entry in close):
            return _result("art", candidates, "check_language" if conflict else "printing_unconfirmed")
        return _result("ambiguous", candidates, "check_language" if conflict else "choose_printing")

    def _candidates(self, card, language, set_id):
        candidates = []
        for candidate in card.get("candidates", ()):
            if not candidate.get("print"):
                continue
            record = self.catalog.get(candidate["print"])
            if not record or (language and record["language"] != language) or (set_id and record["set_id"] != set_id):
                continue
            candidates.append({**record, "similarity": float(candidate["sim"])})
        return candidates
