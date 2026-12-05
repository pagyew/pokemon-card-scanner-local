"""Local CardCorpus records and optional reference-image cache."""

import json
from pathlib import Path
import re
import sqlite3
import tempfile
import unicodedata
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

IMAGE_MIRROR = "https://img.cardcorpus.com"
IMAGE_ID = re.compile(r"[a-f0-9]{32}\Z")
CORE_LANGUAGES = ("en", "ja", "zh-Hans")
LANGUAGES = (
    "en", "ja", "zh-Hans", "zh-Hant", "ko", "th", "id", "fr", "de",
    "it", "es", "pt", "es-419", "nl", "ru", "pl",
)
LANGUAGE_ALIASES = {value.casefold(): value for value in LANGUAGES}
LANGUAGE_ALIASES.update({"zh-cn": "zh-Hans", "zh-tw": "zh-Hant", "zh-hk": "zh-Hant"})

# Pokémon China names the four cards in the Connected Quartet gift box.
PRINT_NAME_OVERRIDES = {
    f"zh-hans/swsh-chinese-promos/{number}": (
        "皮卡丘V-UNION", "Pikachu V-UNION", "https://www.pokemon.cn/tcg/product/15977.html",
    )
    for number in range(109, 113)
}


def normalize_language(value):
    if value is None or value.strip().casefold() in {"", "auto", "all", "any"}:
        return None
    try:
        return LANGUAGE_ALIASES[value.strip().casefold()]
    except KeyError:
        raise ValueError(f"Unsupported language: {value}") from None


def _fold(value):
    return unicodedata.normalize("NFKC", str(value or "")).casefold().strip()


def normalize_number(value):
    compact = "".join(_fold(value).split())
    return re.sub(r"(?:^|(?<=/))0+(?=[0-9])", "", compact)


def _picture(value):
    image_id = ((value.get("picture") or {}).get("front") or {}).get("image")
    return image_id if isinstance(image_id, str) and IMAGE_ID.fullmatch(image_id) else None


def _image_url(printing_id, variant_id=None):
    params = {"printing_id": printing_id}
    if variant_id is not None:
        params["variant_id"] = variant_id
    return "/api/catalog/image?" + urlencode(params)


def display_card(record):
    """Resolve the printed name for both freshly imported and stored records."""
    original = record.get("original_name")
    if isinstance(original, str) and original.strip():
        return {**record, "name": original.strip()}

    override = PRINT_NAME_OVERRIDES.get(record.get("printing_id"))
    if override is not None:
        local, english, source = override
        if not record.get("name") or _fold(record["name"]) == _fold(english):
            return {**record, "name": local, "english_name": record.get("english_name") or english,
                    "name_source": source}
    return record


def _records(set_data):
    set_id = set_data["id"]
    for card in set_data["cards"]:
        printing_id = f"{set_id}/{card['id']}"
        image_id = _picture(card)
        variants = []
        for variant in card.get("variants") or []:
            variant_image = _picture(variant)
            variants.append({
                "id": variant["id"],
                "name": variant.get("name") or variant["id"],
                "finish": variant.get("finish"),
                "role": variant.get("role"),
                "image_id": variant_image,
                "image_url": _image_url(printing_id, variant["id"]) if variant_image else None,
            })
        species = card.get("species") or []
        number = card.get("number") or {}
        record = {
            "printing_id": printing_id,
            "painting_id": (card.get("painting") or {}).get("id"),
            "name": card.get("name") or card.get("englishName") or str(card["id"]),
            "english_name": card.get("englishName"),
            "set_id": set_id,
            "set_name": set_data.get("name") or set_id,
            "set_code": set_data.get("printedCode") or set_data.get("code"),
            "set_english_name": set_data.get("englishName"),
            "number": str(number.get("printed") or number.get("short") or card["id"]),
            "number_short": str(number.get("short") or card["id"]),
            "language": card.get("language") or set_data.get("language"),
            "illustrator": card.get("credit") or ", ".join(a["name"] for a in card.get("artists") or []),
            "rarity": card.get("rarity"),
            "card_type": card.get("cardType"),
            "species_ids": [entry["id"] for entry in species if isinstance(entry.get("id"), int)],
            "species_forms": [form["id"] for entry in species for form in entry.get("forms") or []],
            "source_character_ids": [entry["id"] for entry in card.get("characters") or []],
            "image_id": image_id,
            "image_url": _image_url(printing_id) if image_id else None,
            "default_variant_id": card.get("defaultVariant"),
            "variants": variants,
        }
        original = card.get("originalName")
        if isinstance(original, str) and original.strip():
            record["original_name"] = original.strip()
        yield display_card(record)


def build_catalog(data_dir, sources, revision, *, languages=None):
    """Build then atomically replace the search DB; preserve it on import failure."""
    catalog = Catalog(data_dir)
    catalog.path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=catalog.path.parent) as temp:
        path = Path(temp) / "catalog.sqlite3"
        db = sqlite3.connect(path)
        try:
            db.executescript("""
                CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE cards (
                    printing_id TEXT PRIMARY KEY,
                    language TEXT NOT NULL,
                    set_id TEXT NOT NULL,
                    painting_id TEXT,
                    number TEXT NOT NULL,
                    number_short TEXT NOT NULL,
                    search_text TEXT NOT NULL,
                    record TEXT NOT NULL
                );
                CREATE INDEX cards_language_set ON cards(language, set_id, number_short);
                CREATE INDEX cards_set ON cards(set_id, number_short);
                CREATE INDEX cards_number ON cards(number_short, number);
                CREATE INDEX cards_painting ON cards(painting_id);
            """)
            count = 0
            for source in sorted(sources):
                data = json.loads(source.read_text())
                rows = []
                for record in _records(data):
                    if languages and record["language"] not in languages:
                        continue
                    search_text = " ".join(_fold(record.get(key)) for key in (
                        "printing_id", "name", "english_name", "number", "number_short",
                        "set_name", "set_english_name", "set_code", "illustrator",
                    ))
                    rows.append((
                        record["printing_id"], record["language"], record["set_id"], record["painting_id"],
                        normalize_number(record["number"]), normalize_number(record["number_short"]),
                        search_text, json.dumps(record, ensure_ascii=False, separators=(",", ":")),
                    ))
                db.executemany("INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?)", rows)
                count += len(rows)
            if not count:
                raise ValueError("The CardCorpus snapshot contains no cards")
            db.executemany("INSERT INTO metadata VALUES (?, ?)", [("revision", revision), ("count", str(count))])
            db.commit()
        finally:
            db.close()
        path.replace(catalog.path)
    return count


class Catalog:
    def __init__(self, data_dir):
        self.data_dir = Path(data_dir).expanduser().resolve()
        self.path = self.data_dir / "catalog.sqlite3"
        self.image_dir = self.data_dir / "images"

    @property
    def ready(self):
        return self.path.is_file()

    def _records(self, sql, values=()):
        if not self.ready:
            return
        db = sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True)
        try:
            for (record,) in db.execute(sql, values):
                yield display_card(json.loads(record))
        finally:
            db.close()

    @property
    def languages(self):
        if not self.ready:
            return ()
        db = sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True)
        try:
            return tuple(language for (language,) in db.execute("SELECT DISTINCT language FROM cards"))
        finally:
            db.close()

    def get(self, printing_id):
        return next(self._records("SELECT record FROM cards WHERE printing_id = ?", (printing_id,)), None)

    def iter_cards(self):
        return self._records("SELECT record FROM cards ORDER BY printing_id")

    def siblings(self, painting_id, *, language=None, set_id=None, limit=20):
        if not painting_id:
            return []
        return self.search(language=language, set_id=set_id, painting_id=painting_id, limit=limit)

    def search(self, query="", *, language=None, set_id=None, number=None, painting_id=None,
               printing_ids=None, limit=20, offset=0):
        clauses, values = [], []
        if printing_ids is not None:
            clauses.append("printing_id IN (SELECT value FROM json_each(?))")
            values.append(json.dumps(printing_ids))
        for column, value in (("language", normalize_language(language)), ("set_id", set_id), ("painting_id", painting_id)):
            if value:
                clauses.append(f"{column} = ?")
                values.append(value)
        if number:
            key = normalize_number(number)
            clauses.append("(number = ? OR number_short = ?)")
            values.extend((key, key))
        for term in _fold(query)[:150].split()[:8]:
            aliases = [
                printing_id for printing_id, (local, _, _) in PRINT_NAME_OVERRIDES.items()
                if term in _fold(local)
            ]
            if aliases:
                # The older DB's search_text predates the verified local names.
                placeholders = ", ".join("?" for _ in aliases)
                clauses.append(f"(instr(search_text, ?) > 0 OR printing_id IN ({placeholders}))")
            else:
                clauses.append("instr(search_text, ?) > 0")
            values.append(term)
            values.extend(aliases)
        where = " AND ".join(clauses) or "1"
        values.extend((_fold(query), max(1, min(int(limit), 100)), max(0, int(offset))))
        return list(self._records(
            f"SELECT record FROM cards WHERE {where} ORDER BY printing_id != ?, printing_id LIMIT ? OFFSET ?", values,
        ))

    def image(self, printing_id, *, allow_download=False, variant_id=None):
        card = self.get(printing_id)
        if card is None:
            return None
        if variant_id is not None:
            variant = next((entry for entry in card["variants"] if entry["id"] == variant_id), None)
            if variant is None:
                return None
            return self.image_by_id(variant["image_id"], allow_download=allow_download)
        return self.image_by_id(card["image_id"], allow_download=allow_download)

    def image_by_id(self, image_id, *, allow_download=False, width=480):
        if not image_id or not IMAGE_ID.fullmatch(image_id) or width not in (240, 480, 960):
            return None
        target = self.image_dir / f"s1_{width}_{image_id}.avif"
        if target.is_file() or not allow_download:
            return target if target.is_file() else None
        request = Request(f"{IMAGE_MIRROR}/s1/{width}/{image_id}.avif", headers={"User-Agent": "Pokelocal/0.1"})
        try:
            with urlopen(request, timeout=8) as response:
                payload = response.read(4 * 1024 * 1024 + 1)
            if len(payload) > 4 * 1024 * 1024 or payload[4:8] != b"ftyp" or payload[8:12] not in {b"avif", b"avis"}:
                return None
        except (URLError, TimeoutError):
            return None
        self.image_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.image_dir) as temp:
            partial = Path(temp) / target.name
            partial.write_bytes(payload)
            partial.replace(target)
        return target
