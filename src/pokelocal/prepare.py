"""Explicit, version-pinned preparation of the offline scanner data."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import tarfile
import tempfile
from urllib.request import Request, urlopen
import zipfile

from .catalog import CORE_LANGUAGES, Catalog, build_catalog, normalize_language
from .dex_prepare import prepare_dex_from_sources

SCANNER_REVISION = "f5363cb51363078b3e58a568ddededacec24a820"
CATALOG_REVISION = "28ee9506f4c291c3f219600c0231a0724744f6b3"
MODEL_REVISION = "7023a525f30e7f5c09a7d0f74a0aeabc3a0167be"
MODEL_BASE = f"https://huggingface.co/cardcorpus/pokemon-card-scanner/resolve/{MODEL_REVISION}/"
MODEL_CHECKSUM = "1027e930313a470ed4c5e5de9872af243f70adaaa3897f29c670083a52170d7c"
CATALOG_URL = f"https://codeload.github.com/cardcorpus/pokemon-card-dataset/tar.gz/{CATALOG_REVISION}"
CATALOG_CHECKSUM = "477fb8e08b71c5a543f79fba8887aaf3bfaadcc4d066e30f648dbd82b4a4333b"
INDEX_NAME = "cardcorpus-index-2026-11-27.zip"


def default_data_dir():
    return Path(os.environ.get("POKELOCAL_DATA", Path.home() / ".local/share/pokelocal")).expanduser()


def cardcorpus_source(data_dir):
    return data_dir / "sources" / f"cardcorpus-{CATALOG_REVISION}" / "v1"


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def _download(url, path, checksum=None):
    if path.is_file() and (checksum is None or sha256(path) == checksum):
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    request = Request(url, headers={"User-Agent": "Pokelocal/0.1"})
    with tempfile.TemporaryDirectory(dir=path.parent) as temp:
        partial = Path(temp) / path.name
        for attempt in range(3):
            try:
                with urlopen(request, timeout=60) as response, partial.open("wb") as file:
                    shutil.copyfileobj(response, file, 1 << 20)
                if checksum is not None and sha256(partial) != checksum:
                    raise ValueError(f"Checksum mismatch: {path.name}")
                partial.replace(path)
                return path
            except (OSError, ValueError):
                if attempt == 2:
                    raise


def manifest(path):
    files = {}
    for line in path.read_text().splitlines():
        checksum, name = line.split(maxsplit=1)
        parts = PurePosixPath(name).parts
        if not parts or parts[0] == "/" or ".." in parts:
            raise ValueError(f"Invalid model manifest path: {name}")
        files[name] = checksum
    return files


def model_set_ready(folder):
    checksums = folder / "SHA256SUMS"
    return checksums.is_file() and sha256(checksums) == MODEL_CHECKSUM and all(
        (folder / name).is_file() for name in manifest(checksums)
    )


def prepare_models(folder, index_archive=None):
    # The scanner sees a complete local directory only after every pinned asset has been verified.
    installed = folder / "SHA256SUMS"
    checksums = installed
    if not installed.is_file() or sha256(installed) != MODEL_CHECKSUM:
        checksums = _download(MODEL_BASE + "SHA256SUMS", folder / ".SHA256SUMS.pending", MODEL_CHECKSUM)
    files = manifest(checksums)
    if index_archive is not None:
        with zipfile.ZipFile(index_archive) as bundle, tempfile.TemporaryDirectory(dir=folder) as temp:
            for name, checksum in files.items():
                if not name.startswith("index/"):
                    continue
                partial = Path(temp) / Path(name).name
                with bundle.open(name) as response, partial.open("wb") as target:
                    shutil.copyfileobj(response, target, 1 << 20)
                if sha256(partial) != checksum:
                    raise ValueError(f"Checksum mismatch in {index_archive.name}: {name}")
                target = folder / name
                target.parent.mkdir(parents=True, exist_ok=True)
                partial.replace(target)
    def fetch(entry):
        name, checksum = entry
        _download(MODEL_BASE + name, folder / name, checksum)

    work = sorted(files.items(), key=lambda entry: (not entry[0].endswith(".npy"), entry[0]))
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(fetch, work))
    if checksums != installed:
        checksums.replace(installed)


def prepare_catalog(data_dir, source_archive=None, *, extra_languages=()):
    sources = data_dir / "sources"
    sources.mkdir(parents=True, exist_ok=True)
    archive = source_archive or _download(CATALOG_URL, sources / "cardcorpus.tar.gz", CATALOG_CHECKSUM)
    if sha256(archive) != CATALOG_CHECKSUM:
        raise ValueError("The CardCorpus archive checksum did not match the pinned snapshot")
    catalog_data = cardcorpus_source(data_dir)
    base = catalog_data.parent
    if not base.is_dir():
        with tempfile.TemporaryDirectory(dir=sources) as temp:
            root = Path(temp)
            with tarfile.open(archive, "r|gz") as bundle:
                for member in bundle:
                    parts = PurePosixPath(member.name).parts[1:]
                    if not member.isfile() or not parts or ".." in parts:
                        continue
                    is_card_set = len(parts) == 4 and parts[:2] == ("v1", "sets") and parts[-1].endswith(".json")
                    if not is_card_set and parts not in {
                        ("LICENSE",), ("NOTICE",), ("v1", "version.json"), ("v1", "pokemon.json"),
                    }:
                        continue
                    target = root.joinpath(*parts)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with bundle.extractfile(member) as response, target.open("wb") as file:
                        shutil.copyfileobj(response, file)
            if not (root / "v1/sets").is_dir():
                raise ValueError("No set files found in the pinned CardCorpus archive")
            root.rename(base)
    languages = set(CORE_LANGUAGES) | {normalize_language(value) for value in extra_languages}
    sets = catalog_data / "sets"
    sources = []
    for folder in sorted(sets.iterdir()):
        files = sorted(folder.glob("*.json"))
        if files and json.loads(files[0].read_text()).get("language") in languages:
            sources.extend(files)
    return build_catalog(data_dir, sources, CATALOG_REVISION, languages=languages)


def cache_images(catalog, ids, *, languages=(), limit=None, include_variants=True):
    selected = set(filter(None, (normalize_language(value) for value in languages)))
    keys = set()
    cards = (catalog.get(printing_id) for printing_id in ids) if ids else catalog.iter_cards()
    for card in cards:
        if card is None or (selected and card["language"] not in selected):
            continue
        if card["image_id"]:
            keys.add(card["image_id"])
        if include_variants:
            keys.update(variant["image_id"] for variant in card["variants"] if variant["image_id"])
        if limit is not None and len(keys) >= limit:
            break
    ordered = sorted(keys)
    if limit is not None:
        ordered = ordered[:limit]
    def fetch(key):
        return catalog.image_by_id(key, allow_download=True) is not None

    with ThreadPoolExecutor(max_workers=5) as pool:
        completed = sum(pool.map(fetch, ordered))
    return completed, len(ordered)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=default_data_dir())
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--models-only", action="store_true")
    mode.add_argument("--ocr-only", action="store_true")
    mode.add_argument("--printed-text-only", action="store_true")
    mode.add_argument("--catalog-only", action="store_true")
    mode.add_argument("--images-only", action="store_true")
    parser.add_argument("--catalog-archive", type=Path)
    parser.add_argument("--include-language", action="append", default=[], metavar="LANGUAGE")
    parser.add_argument("--index-archive", type=Path)
    parser.add_argument("--cache-owned", action="store_true", help="Cache reference pictures of owned cards and selected illustrations")
    parser.add_argument("--cache-image", action="append", default=[], metavar="PRINTING_ID")
    parser.add_argument("--cache-language", action="append", default=[], metavar="LANGUAGE")
    parser.add_argument("--cache-limit", type=int, metavar="IMAGE_COUNT")
    args = parser.parse_args(argv)
    args.data_dir = args.data_dir.expanduser()
    if args.cache_limit is not None and args.cache_limit < 1:
        parser.error("--cache-limit must be positive")
    if args.images_only and not (args.cache_owned or args.cache_image or args.cache_language or args.cache_limit):
        parser.error("select images with --cache-owned, --cache-image, --cache-language or --cache-limit")
    if not (args.catalog_only or args.images_only or args.ocr_only or args.printed_text_only):
        prepare_models(args.data_dir / "models", args.index_archive)
        print(f"Verified scanner data {MODEL_REVISION}")
    if not (args.catalog_only or args.images_only):
        from .local_ocr import prepare_local_ocr
        from .printed_text import prepare_printed_text_detector

        prepare_local_ocr(args.data_dir)
        prepare_printed_text_detector(args.data_dir)
        print("Verified offline OCR models")
    if not (args.models_only or args.ocr_only or args.images_only or args.printed_text_only):
        count = prepare_catalog(args.data_dir, args.catalog_archive, extra_languages=args.include_language)
        print(f"Imported {count:,} printings from CardCorpus")
        dex = prepare_dex_from_sources(args.data_dir, cardcorpus_source(args.data_dir))
        print(f"Prepared Pokédex for {len(dex['species']):,} species")
    if not (args.models_only or args.ocr_only or args.images_only):
        from .printed_text import build_printed_text_index

        build_printed_text_index(args.data_dir, args.catalog_archive)
        print("Prepared local printed-text index")
    if args.cache_owned or args.cache_image or args.cache_language or args.cache_limit:
        catalog = Catalog(args.data_dir)
        if not catalog.ready:
            parser.error("prepare the catalog before caching images")
        ids = list(args.cache_image)
        if args.cache_owned:
            from .store import Store

            if (args.data_dir / "collection.sqlite3").is_file():
                store = Store(args.data_dir)
                ids.extend(item["card"]["printing_id"] for item in store.all())
                prefs = store.option("dex", {})
                ids.extend(prefs.get("preferred_prints", {}).values())
            if not ids:
                print("No selected or owned card images to cache")
                return 0
        cached, total = cache_images(
            catalog, dict.fromkeys(ids), languages=args.cache_language,
            limit=args.cache_limit, include_variants=not args.cache_owned,
        )
        print(f"Cached {cached:,}/{total:,} reference images")
        return int(cached != total)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
