"""Prepare the local Pokédex from pinned PokéAPI CSVs and CardCorpus."""

from __future__ import annotations

import argparse
import csv
import json
import tempfile
from collections import defaultdict
from collections.abc import Iterable
from pathlib import Path
from urllib.request import urlopen

POKEAPI_REVISION = "5787c890a4d0650e4c624bf1d17e5e7286b4500c"
POKEAPI_CSV = f"https://raw.githubusercontent.com/PokeAPI/pokeapi/{POKEAPI_REVISION}/data/v2/csv"
CSV_NAMES = (
    "languages", "pokemon_species", "pokemon_species_names", "pokemon_dex_numbers",
    "pokemon", "pokemon_forms", "pokemon_form_names", "pokemon_types", "pokemon_form_types",
    "types", "pokemon_evolution",
)
REGIONAL_FORMS = {"alola", "galar", "hisui", "paldea"}
CATALOG_LANGUAGES = {"en", "ja", "zh-Hans"}
COSMETIC_SPECIES = {412, 422, 423, 585, 586, 664, 665, 666, 669, 670, 671, 676, 774, 869, 925, 978}
COSTUME_FORMS = {"cosplay", "rock-star", "belle", "pop-star", "phd", "libre"}
# The two projects occasionally use different keys for the same form.
CORPUS_ALIASES = {
    "555:galar": "galar-standard",
    "678:male-mega": "mega-male",
    "678:female-mega": "mega-female",
}
VERIFIED_PRINT_FORMS = {
    # The publisher identifies the foil promo in this product as Midday Form.
    # https://www.pokemon.com/uk/pokemon-tcg/product-gallery/lycanroc-gx-box
    ("english/sm-black-star-promos/sm14", 745): "745:midday",
    # These two prints explicitly say "Unown [A]" in the printed name.
    ("english/neo-discovery/14", 201): "201:a",
    ("english/neo-discovery/33", 201): "201:a",
}
FORM_EVIDENCE_CATEGORIES = {
    "mega", "primal", "regional", "costume", "cosmetic", "alternate", "gigantamax",
}


def _collector_category(species_id: int, key: str) -> str | None:
    if (species_id, key) == (744, "own-tempo"):
        return "battle"
    if species_id == 201:
        # Each Unown letter has its own silhouette.
        return "alternate"
    if species_id == 774 and key in {"orange", "yellow", "green", "blue", "indigo", "violet"}:
        # Core colors share the Red Core silhouette.
        return "cosmetic"
    return None


def _rows(directory: Path, name: str) -> list[dict[str, str]]:
    with (directory / f"{name}.csv").open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


def _write_atomic(path: Path, data: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(data)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def fetch_pokeapi(directory: Path) -> None:
    """Save a pinned CSV snapshot for subsequent offline preparation."""
    for name in CSV_NAMES:
        path = directory / f"{name}.csv"
        if path.is_file():
            continue
        with urlopen(f"{POKEAPI_CSV}/{name}.csv", timeout=40) as response:
            _write_atomic(path, response.read().decode("utf-8-sig"))


def _category(species_id: int, key: str, row: dict, is_base: bool) -> str:
    if is_base:
        return "base"
    collector_category = _collector_category(species_id, key)
    if collector_category:
        return collector_category
    if key == "gmax" or key.endswith("-gmax"):
        return "gigantamax"
    if row["is_mega"] == "1":
        return "mega"
    if key == "primal":
        return "primal"
    if any(key == region or key.startswith(f"{region}-") for region in REGIONAL_FORMS):
        return "regional"
    if key in COSTUME_FORMS or key.endswith("-cap"):
        return "costume"
    if row["is_battle_only"] == "1":
        return "battle"
    if species_id in COSMETIC_SPECIES:
        return "cosmetic"
    return "alternate"


def _types(directory: Path, table: str, id_key: str, names: dict) -> dict:
    by_id = defaultdict(list)
    for row in _rows(directory, table):
        by_id[row[id_key]].append((int(row["slot"]), names[row["type_id"]]))
    return {identifier: [name for _, name in sorted(pairs)] for identifier, pairs in by_id.items()}


def load_pokeapi(directory: Path) -> list[dict]:
    """Read National Dex numbers, species and Pokémon form records."""
    language_ids = {
        row["id"]: row["identifier"]
        for row in _rows(directory, "languages")
        if row["identifier"] in ("en", "ja", "zh-hans", "zh-hant")
    }
    species_rows = {row["id"]: row for row in _rows(directory, "pokemon_species")}
    dex_by_id = {
        row["species_id"]: int(row["pokedex_number"])
        for row in _rows(directory, "pokemon_dex_numbers")
        if row["pokedex_id"] == "1"
    }
    localized = defaultdict(dict)
    for row in _rows(directory, "pokemon_species_names"):
        language = language_ids.get(row["local_language_id"])
        if language:
            localized[row["pokemon_species_id"]][language] = row["name"]

    form_names = {
        row["pokemon_form_id"]: row["form_name"]
        for row in _rows(directory, "pokemon_form_names")
        if language_ids.get(row["local_language_id"]) == "en" and row["form_name"]
    }
    pokemon = {row["id"]: row for row in _rows(directory, "pokemon")}
    type_names = {row["id"]: row["identifier"] for row in _rows(directory, "types")}
    types_by_pokemon = _types(directory, "pokemon_types", "pokemon_id", type_names)
    types_by_form = _types(directory, "pokemon_form_types", "pokemon_form_id", type_names)
    forms_by_species = defaultdict(list)
    forms_by_pokeapi_id = {}
    for row in _rows(directory, "pokemon_forms"):
        variety = pokemon[row["pokemon_id"]]
        species_id = variety["species_id"]
        dex_number = dex_by_id.get(species_id)
        if dex_number is None:
            continue
        key = row["form_identifier"] or "base"
        is_base = row["is_default"] == "1" and variety["is_default"] == "1"
        form = {
            "id": key,
            "name": form_names.get(row["id"]) or (key.replace("-", " ").title() if key != "base" else "Standard"),
            "category": _category(dex_number, key, row, is_base),
            "order": int(row["form_order"]),
            "types": types_by_form.get(row["id"], types_by_pokemon.get(row["pokemon_id"], [])),
            "pokemon_form_id": int(row["id"]),
            "pokemon_id": int(row["pokemon_id"]),
            "source": "pokeapi",
        }
        forms_by_species[species_id].append(form)
        forms_by_pokeapi_id[row["id"]] = form

    edges_by_species = defaultdict(list)
    for row in _rows(directory, "pokemon_evolution"):
        species_id = row["evolved_species_id"]
        parent_id = species_rows.get(species_id, {}).get("evolves_from_species_id")
        if parent_id not in dex_by_id or species_id not in dex_by_id:
            continue
        previous = forms_by_pokeapi_id.get(row["required_pokemon_form_id"])
        evolved = forms_by_pokeapi_id.get(row["evolved_pokemon_form_id"])
        edge = {
            "parent": dex_by_id[parent_id],
            "parent_form_id": previous["id"] if previous else None,
            "form_id": evolved["id"] if evolved else None,
            "minimum_level": int(row["minimum_level"]) if row["minimum_level"] else None,
            "time_of_day": row["time_of_day"] or None,
        }
        if edge not in edges_by_species[species_id]:
            edges_by_species[species_id].append(edge)

    species = []
    for species_id, dex_number in sorted(dex_by_id.items(), key=lambda item: item[1]):
        row = species_rows[species_id]
        parent = row["evolves_from_species_id"]
        stage = 0
        root = species_id
        while species_rows[root]["evolves_from_species_id"]:
            root = species_rows[root]["evolves_from_species_id"]
            stage += 1

        # A PokéAPI form may occur under several varieties; keep the default or
        # first ordered representation of the same stable form identifier.
        by_key = {}
        for form in sorted(
            forms_by_species[species_id],
            key=lambda item: (item["category"] != "base", item["order"], item["pokemon_form_id"]),
        ):
            by_key.setdefault(form["id"], form)
        forms = list(by_key.values())
        base = next((form for form in forms if form["category"] == "base"), None)
        if base is None:
            raise ValueError(f"No default Pokémon form for National Dex #{dex_number}")

        species.append({
            "species_id": dex_number,
            "dex_number": dex_number,
            "identifier": row["identifier"],
            "name": localized[species_id].get("en") or row["identifier"].replace("-", " ").title(),
            "names": localized[species_id],
            "generation": int(row["generation_id"]),
            "family": dex_by_id[root],
            "parent": dex_by_id.get(parent),
            "stage": stage,
            "types": base["types"],
            "evolutions": edges_by_species[species_id],
            "forms": forms,
            "form_cards": {},
            "card_ids": [],
        })
    return species


def _augment_forms(species: list[dict], corpus_species: Iterable[dict]) -> dict[str, str]:
    aliases = {}
    cc_by_dex = {entry["dex"]: entry for entry in corpus_species}
    for entry in species:
        dex = entry["species_id"]
        forms = {form["id"]: form for form in entry["forms"]}
        base = next(form for form in forms.values() if form["category"] == "base")
        aliases[str(dex)] = base["id"]
        for key in forms:
            aliases[f"{dex}:{key}"] = key
        for corpus_form in cc_by_dex.get(dex, {}).get("forms", []):
            source_id = corpus_form["id"]
            _, _, suffix = source_id.partition(":")
            if not suffix:
                continue
            key = CORPUS_ALIASES.get(source_id, suffix)
            category = corpus_form.get("category")
            if key not in forms:
                form = {
                    "id": key,
                    "name": corpus_form["name"],
                    "category": category if category in FORM_EVIDENCE_CATEGORIES else "alternate",
                    "order": max(item["order"] for item in forms.values()) + 1,
                    "types": entry["types"],
                    "source": "cardcorpus",
                }
                forms[key] = form
                entry["forms"].append(form)
            elif (category in FORM_EVIDENCE_CATEGORIES and forms[key]["category"] != "base"
                  and _collector_category(dex, key) is None):
                forms[key]["category"] = category
            aliases[source_id] = key
    return aliases


def _link_cards(species: list[dict], cards: Iterable[dict], aliases: dict) -> tuple[int, list[str]]:
    by_dex = {entry["species_id"]: entry for entry in species}
    unmapped_cards = 0
    unknown_forms = set()
    for card in cards:
        card_id = card["printing_id"]
        forms_by_dex = defaultdict(list)
        for form_id in card.get("species_forms") or []:
            dex, _, _ = form_id.partition(":")
            if dex.isdigit():
                forms_by_dex[int(dex)].append(form_id)
        missing = False
        for dex in set(card.get("species_ids") or []) | forms_by_dex.keys():
            if dex not in by_dex:
                missing = True
                continue
            entry = by_dex[dex]
            entry["card_ids"].append(card_id)
            source_form_ids = forms_by_dex.get(dex)
            if not source_form_ids:
                verified_form = VERIFIED_PRINT_FORMS.get((card_id, dex))
                if verified_form:
                    source_form_ids = [verified_form]
                elif len(entry["forms"]) == 1 or aliases.get(str(dex)) == "base":
                    source_form_ids = [str(dex)]
                else:
                    # The unnamed illustration does not identify a pattern or
                    # other named form even when PokéAPI has a game default.
                    continue
            known_forms = set()
            for source_id in source_form_ids:
                key = aliases.get(source_id)
                if key is not None:
                    known_forms.add(key)
                else:
                    unknown_forms.add(source_id)
                    missing = True
            for key in known_forms:
                entry["form_cards"].setdefault(key, []).append(card_id)
        if missing:
            unmapped_cards += 1
    return unmapped_cards, sorted(unknown_forms)


def _raw_cards(directory: Path) -> Iterable[dict]:
    """Read an extracted CardCorpus snapshot without a built Catalog."""
    sets_dir = directory / "sets"
    for path in sorted(sets_dir.glob("*/*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        for card in data.get("cards", []):
            if card["language"] not in CATALOG_LANGUAGES:
                continue
            pointers = card.get("species") or []
            yield {
                "printing_id": f"{card['set']}/{card['id']}",
                "species_ids": [item["id"] for item in pointers],
                "species_forms": [
                    form["id"] for pointer in pointers for form in pointer.get("forms", [])
                ],
            }


def prepare_dex(data_dir: Path, pokeapi_data: Path, catalog_data: Path | None, with_cards: bool = True) -> dict:
    species = load_pokeapi(pokeapi_data)
    corpus_species: list[dict] = []
    if catalog_data is not None:
        source = catalog_data / "pokemon.json"
        if source.is_file():
            corpus_species = json.loads(source.read_text(encoding="utf-8"))["species"]

    aliases = _augment_forms(species, corpus_species)
    cards_linked = False
    unmapped_cards = 0
    unmapped_forms = []
    if with_cards:
        if catalog_data is None or not any((catalog_data / "sets").glob("*/*.json")):
            raise FileNotFoundError("Set the path to the unpacked CardCorpus v1 directory with --catalog.")
        unmapped_cards, unmapped_forms = _link_cards(species, _raw_cards(catalog_data), aliases)
        cards_linked = True

    prepared = {
        "version": 1,
        "pokeapi_revision": POKEAPI_REVISION,
        "catalog_mapped": cards_linked,
        "catalog_languages": sorted(CATALOG_LANGUAGES) if cards_linked else [],
        "species": species,
        "unmapped_cards": unmapped_cards,
        "unmapped_form_ids": unmapped_forms,
    }
    _write_atomic(data_dir / "dex.json", json.dumps(prepared, ensure_ascii=False, separators=(",", ":")))
    return prepared


def prepare_dex_from_sources(
    data_dir: Path,
    catalog_data: Path,
    *,
    pokeapi_data: Path | None = None,
    with_cards: bool = True,
) -> dict:
    if pokeapi_data is None:
        pokeapi_data = data_dir / "sources" / "pokeapi" / POKEAPI_REVISION
        fetch_pokeapi(pokeapi_data)
    return prepare_dex(data_dir, pokeapi_data, catalog_data, with_cards=with_cards)


def main(argv: list[str] | None = None) -> None:
    from .prepare import cardcorpus_source, default_data_dir

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=default_data_dir(), help="Local application data directory.")
    parser.add_argument("--pokeapi-data", type=Path, help="Existing pinned CSV directory. Omit to download.")
    parser.add_argument("--catalog", type=Path, help="Extracted CardCorpus v1 directory.")
    parser.add_argument("--without-cards", action="store_true", help="Prepare species without CardCorpus matching.")
    args = parser.parse_args(argv)
    data_dir = args.data_dir.expanduser()
    catalog = args.catalog.expanduser() if args.catalog else cardcorpus_source(data_dir)
    prepared = prepare_dex_from_sources(
        data_dir, catalog,
        pokeapi_data=args.pokeapi_data.expanduser() if args.pokeapi_data else None,
        with_cards=not args.without_cards,
    )
    print(f"Prepared {len(prepared['species'])} species in {data_dir / 'dex.json'}.")
    if prepared["unmapped_cards"]:
        print(f"Cards with unmapped species or forms: {prepared['unmapped_cards']}.")


if __name__ == "__main__":
    main()
