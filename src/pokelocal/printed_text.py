"""Read local title and move text as provisional evidence for one printing."""

from contextlib import closing
from functools import cached_property
import json
from pathlib import Path, PurePosixPath
import sqlite3
import tarfile
import tempfile
import unicodedata


INDEX_FILE = "printed-text.sqlite3"
SCHEMA_VERSION = 1
DETECTOR_NAME = "ch_PP-OCRv5_det_mobile.onnx"
DETECTOR_URL = (
    "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/"
    f"onnx/PP-OCRv5/det/{DETECTOR_NAME}"
)
DETECTOR_SHA256 = "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae"


def _normalize(text):
    return " ".join(unicodedata.normalize("NFKC", text or "").casefold().split())


def _moves(card_text):
    return sorted({
        name for field in ("attacks", "abilities") for entry in card_text.get(field, ())
        if (name := _normalize(entry.get("name")))
    })


def _open_index(path):
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)


def _index_ready(path):
    from .prepare import CATALOG_REVISION

    try:
        with closing(_open_index(path)) as db:
            return (
                db.execute("PRAGMA user_version").fetchone() == (SCHEMA_VERSION,)
                and db.execute("SELECT revision FROM source").fetchone() == (CATALOG_REVISION,)
            )
    except sqlite3.DatabaseError:
        return False


def prepare_printed_text_detector(data_dir):
    from .prepare import _download

    return _download(DETECTOR_URL, Path(data_dir) / "ocr" / DETECTOR_NAME, DETECTOR_SHA256)


def build_printed_text_index(data_dir, archive=None):
    """Stream the checksum-pinned CardCorpus snapshot into a local SQLite index."""
    from .prepare import CATALOG_CHECKSUM, CATALOG_REVISION, CATALOG_URL, _download, sha256

    data_dir = Path(data_dir)
    target = data_dir / INDEX_FILE
    if _index_ready(target):
        return target
    data_dir.mkdir(parents=True, exist_ok=True)
    if archive is None:
        archive = _download(CATALOG_URL, data_dir / "sources" / "cardcorpus.tar.gz", CATALOG_CHECKSUM)
    elif sha256(Path(archive)) != CATALOG_CHECKSUM:
        raise ValueError("The CardCorpus archive checksum did not match the pinned snapshot")

    with tempfile.TemporaryDirectory(dir=data_dir) as temp:
        draft = Path(temp) / INDEX_FILE
        with closing(sqlite3.connect(draft)) as db, db:
            db.executescript("""
                CREATE TABLE source(revision TEXT NOT NULL);
                CREATE TABLE art(
                    printing_id TEXT PRIMARY KEY, painting_id TEXT NOT NULL, language TEXT NOT NULL
                ) WITHOUT ROWID;
                CREATE TABLE text(
                    printing_id TEXT PRIMARY KEY, title TEXT NOT NULL, moves TEXT NOT NULL
                ) WITHOUT ROWID;
            """)
            with tarfile.open(archive, "r|gz") as bundle:
                for member in bundle:
                    parts = PurePosixPath(member.name).parts
                    if not member.isfile() or len(parts) != 5 or parts[1] != "v1":
                        continue
                    section, catalog, filename = parts[2:]
                    if section not in ("sets", "text") or not filename.endswith(".json"):
                        continue
                    set_id = f"{catalog}/{filename.removesuffix('.json')}"
                    with bundle.extractfile(member) as file:
                        body = json.load(file)
                    if section == "sets":
                        db.executemany("INSERT INTO art VALUES (?, ?, ?)", (
                            (f"{set_id}/{card['id']}", painting, card.get("language") or body["language"])
                            for card in body["cards"] if (painting := (card.get("painting") or {}).get("id"))
                        ))
                    else:
                        db.executemany("INSERT INTO text VALUES (?, ?, ?)", (
                            (f"{set_id}/{card['id']}", _normalize(text.get("name")),
                             json.dumps(_moves(text), ensure_ascii=False))
                            for card in body["cards"] if (text := card.get("text"))
                        ))
            if not all(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in ("art", "text")):
                raise ValueError("No complete printed-text sections found in the pinned CardCorpus archive")
            db.execute("CREATE INDEX sibling_art ON art(painting_id)")
            db.execute("INSERT INTO source VALUES (?)", (CATALOG_REVISION,))
            db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
        draft.replace(target)
    return target


def _reading(read):
    if read.confidence >= .70 and read.min_confidence >= .30:
        return _normalize(read.text)
    return ""


def _distinctive(term):
    return sum(len(word) >= 2 for word in term.split()) >= 2 or (
        len(term) >= 4 and all("\u3040" <= char <= "\u9fff" for char in term)
    )


def _unique(rows, observed_names, observed_moves, min_moves):
    if not rows or any(not title for _, _, title, _ in rows):
        return None
    # Different localized titles disambiguate even when no moves were transcribed.
    named = [row for row in rows if row[2] in observed_names]
    if len({title for _, _, title, _ in named}) != 1 or any(not moves for _, _, _, moves in named):
        return None
    known_moves = set().union(*(moves for _, _, _, moves in named))
    evidence = known_moves & observed_moves
    if len(evidence) < min_moves or not (len(evidence) >= 2 or any(map(_distinctive, evidence))):
        return None
    eligible = [(key, language) for key, language, _, moves in named if evidence <= moves]
    return eligible[0] if len(eligible) == 1 else None


class PrintedTextReader:
    """Optional CPU reader. A matching frame never becomes an exact result on its own."""

    def __init__(self, data_dir, ocr):
        data_dir = Path(data_dir)
        self.index = data_dir / INDEX_FILE
        self.model = data_dir / "ocr" / DETECTOR_NAME
        self.ocr = ocr
        self._verified_model = None

    @property
    def ready(self):
        from .prepare import sha256

        try:
            file = self.model.stat()
            identity = (file.st_ino, file.st_size, file.st_mtime_ns)
            if identity != self._verified_model:
                if sha256(self.model) != DETECTOR_SHA256:
                    return False
                self.__dict__.pop("_detector", None)
                self._verified_model = identity
        except OSError:
            return False
        return _index_ready(self.index) and self.ocr.ready

    @cached_property
    def _detector(self):
        import onnxruntime as runtime

        options = runtime.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        return runtime.InferenceSession(str(self.model), sess_options=options,
                                        providers=["CPUExecutionProvider"])

    def _body_lines(self, image):
        import cv2
        import numpy as np

        with image.crop((round(image.width * .04), round(image.height * .40),
                         round(image.width * .96), round(image.height * .89))) as body:
            source = np.asarray(body.convert("RGB"))[:, :, ::-1]
            width, height = body.size
            resized_width = 832
            resized_height = max(32, round(resized_width * height / width / 32) * 32)
            pixels = cv2.resize(source, (resized_width, resized_height)).astype(np.float32) / 255
            mean = np.asarray((.485, .456, .406), dtype=np.float32)
            deviation = np.asarray((.229, .224, .225), dtype=np.float32)
            tensor = ((pixels - mean) / deviation).transpose(2, 0, 1)[None]
            detector = self._detector
            mask = detector.run(None, {detector.get_inputs()[0].name: tensor})[0][0, 0]
            contours, _ = cv2.findContours((mask >= .30).astype(np.uint8),
                                            cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
            boxes = []
            for contour in contours:
                x, y, box_width, box_height = cv2.boundingRect(contour)
                if box_width < 12 or box_height < 4 or box_width < box_height * 1.35:
                    continue
                if mask[y:y + box_height, x:x + box_width].max() < .58:
                    continue
                dx, dy = max(box_height * .60, 5), max(box_height * .40, 5)
                left = max(0, round((x - dx) * width / resized_width))
                right = min(width, round((x + box_width + dx) * width / resized_width))
                top = max(0, round((y - dy) * height / resized_height))
                bottom = min(height, round((y + box_height + dy) * height / resized_height))
                if left / width <= .73 and (right - left) / width <= .80 and right > left and bottom > top:
                    boxes.append((left, top, right, bottom))

            def crops():
                for box in sorted(boxes, key=lambda box: (box[1], box[0]))[:24]:
                    with body.crop(box) as line:
                        yield line

            return self.ocr.read_lines(crops())

    def evidence(self, upright, painting_id, selected_language=None, observed_language=None, *, min_moves=1):
        """Return at most one printing ID after complete same-art group comparison."""
        if not painting_id or not self.ready:
            return None
        try:
            with closing(_open_index(self.index)) as db:
                records = db.execute("""
                    SELECT art.printing_id, art.language, text.title, text.moves
                    FROM art LEFT JOIN text USING (printing_id) WHERE painting_id = ?
                """, (painting_id,)).fetchall()
            rows = [(key, lang, name, set(json.loads(moves)) if moves else set())
                    for key, lang, name, moves in records]
        except (sqlite3.DatabaseError, ValueError):
            return None
        if not rows or any(not title for _, _, title, _ in rows):
            return None
        observed_names = {_reading(read) for read in self.ocr.read_names(upright)} - {""}
        if not any(title in observed_names for _, _, title, _ in rows):
            return None
        observed_moves = {_reading(read) for read in self._body_lines(upright)} - {""}
        matched = _unique(rows, observed_names, observed_moves, min_moves)
        if matched is None:
            return None
        key, language = matched
        if language != (selected_language or language) or language != (observed_language or language):
            return None
        return key
