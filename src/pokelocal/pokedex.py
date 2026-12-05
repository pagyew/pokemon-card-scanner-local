"""Build the collector's view from the prepared Pokédex and local inventory."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from .binder import evolution_families
from .catalog import Catalog

FORM_CATEGORIES = (
    "regional", "alternate", "cosmetic", "costume", "mega", "primal", "gigantamax", "battle",
)
DEFAULT_CATEGORIES = ("regional", "alternate", "mega", "primal", "gigantamax")
FORM_PROFILES = (
    {"id": "species", "form_mode": "species", "form_categories": DEFAULT_CATEGORIES},
    {"id": "visual", "form_mode": "forms", "form_categories": DEFAULT_CATEGORIES},
    {"id": "all", "form_mode": "forms", "form_categories": FORM_CATEGORIES},
)
DEFAULT_THEMATIC_GROUPS = (
    {"id": "garden-eels", "name": "Diglett and Wiglett", "species_ids": [50, 51, 960, 961]},
    {"id": "raikou-paradox", "name": "Raikou and Raging Bolt", "species_ids": [243, 1021]},
    {"id": "entei-paradox", "name": "Entei and Gouging Fire", "species_ids": [244, 1020]},
    {"id": "suicune-paradox", "name": "Suicune and Walking Wake", "species_ids": [245, 1009]},
)


def normalize_dex_settings(settings: dict | None = None) -> dict:
    settings = settings if isinstance(settings, dict) else {}
    categories = settings.get("form_categories", DEFAULT_CATEGORIES)
    if not isinstance(categories, (list, tuple)):
        categories = DEFAULT_CATEGORIES
    raw_overrides = settings.get("form_overrides", {})
    overrides = {}
    if isinstance(raw_overrides, dict):
        for species_id, forms in raw_overrides.items():
            if str(species_id).isdigit() and isinstance(forms, dict):
                overrides[str(species_id)] = {
                    key: included for key, included in forms.items()
                    if isinstance(key, str) and isinstance(included, bool)
                }

    groups = []
    raw_groups = settings.get("thematic_groups", DEFAULT_THEMATIC_GROUPS)
    if isinstance(raw_groups, (list, tuple)):
        group_ids = set()
        for group in raw_groups:
            if not isinstance(group, dict):
                continue
            group_id = group.get("id")
            name = group.get("name")
            species_ids = group.get("species_ids")
            if (
                not isinstance(group_id, str)
                or not group_id.strip()
                or group_id in group_ids
                or not isinstance(name, str)
                or not name.strip()
                or not isinstance(species_ids, (list, tuple))
            ):
                continue
            members = list(dict.fromkeys(
                int(value) for value in species_ids
                if isinstance(value, (str, int)) and str(value).isdigit() and int(value) > 0
            ))
            if members:
                groups.append({"id": group_id, "name": name, "species_ids": members})
                group_ids.add(group_id)

    favorite_ids = settings.get("favorite_ids", [])
    if not isinstance(favorite_ids, (list, tuple)):
        favorite_ids = []
    prints = settings.get("preferred_prints", {})
    if not isinstance(prints, dict):
        prints = {}
    raw_exclusions = settings.get("excluded_species", [])
    excluded_species = []
    if isinstance(raw_exclusions, list):
        excluded_species = sorted({item for item in raw_exclusions if type(item) is int and item > 0})
    display_order = settings.get("display_order")
    return {
        "excluded_species": excluded_species,
        "display_order": display_order if display_order in ("family", "thematic") else "dex",
        "form_mode": "forms" if settings.get("form_mode") == "forms" else "species",
        "form_categories": [item for item in FORM_CATEGORIES if item in categories],
        "known_cards_only": settings.get("known_cards_only") is not False,
        "form_overrides": overrides,
        "favorite_ids": list(dict.fromkeys(item for item in favorite_ids if isinstance(item, str))),
        "preferred_prints": {
            key: value for key, value in prints.items()
            if isinstance(key, str) and isinstance(value, str) and value
        },
        "thematic_groups": groups,
    }


def _mapping_for_group(groups: list[dict]) -> dict[int, list[str]]:
    result: dict[int, list[str]] = {}
    for group in groups:
        for species_id in group["species_ids"]:
            result.setdefault(species_id, []).append(group["id"])
    return result


def _owned_cards(card_ids: list[str], owned: dict[str, dict]) -> list[dict]:
    if not owned:
        return []
    if len(owned) < len(card_ids):
        matching = set(card_ids)
        return [card for card_id, card in owned.items() if card_id in matching]
    return [owned[card_id] for card_id in card_ids if card_id in owned]


def _preferred_paintings(data_dir: Path, preference: dict[str, str], owned: dict, owned_art: dict) -> dict:
    if not preference:
        return {}
    printing_ids = set(preference.values())
    paintings = {}
    for printing_id in printing_ids:
        card = owned.get(printing_id) or owned_art.get(printing_id)
        if card is not None and card.get("painting_id"):
            paintings[printing_id] = card["painting_id"]
    missing = sorted(printing_ids - paintings.keys())
    catalog = Catalog(data_dir)
    if missing and catalog.ready:
        for start in range(0, len(missing), 100):
            batch = missing[start:start + 100]
            for card in catalog.search(printing_ids=batch, limit=len(batch)):
                paintings[card["printing_id"]] = card.get("painting_id")
    return paintings


@lru_cache(maxsize=3)
def _load_prepared(path: Path, modified_ns: int, size: int) -> dict:
    with path.open(encoding="utf-8") as file:
        return json.load(file)


def _select_target(
    species: dict,
    form: dict | None,
    form_cards: dict,
    groups: list[str],
    owned: dict[str, dict],
    owned_art: dict[str, dict],
    owned_paintings: set[str],
    favorites: set[str],
    preference: dict[str, str],
    preferred_paintings: dict,
    catalog_mapped: bool,
) -> dict:
    species_id = species["species_id"]
    identifier = f"species:{species_id}"
    card_ids = species["card_ids"]
    if form is not None:
        identifier = form["target_id"]
        card_ids = form_cards.get(form["id"], [])

    favorite = identifier in favorites
    owned_prints = _owned_cards(card_ids, owned)
    artwork = _owned_cards(card_ids, owned_art) if form is None else []
    preferred_id = preference.get(identifier)
    if preferred_id not in card_ids:
        preferred_id = None
    preferred_painting_id = preferred_paintings.get(preferred_id)
    preferred_print = next(
        (printing for printing in owned_prints if printing["printing_id"] == preferred_id),
        None,
    )
    collected = bool(owned_prints or artwork)
    if preferred_id is not None:
        collected = preferred_id in owned or preferred_painting_id in owned_paintings
    known = bool(card_ids)
    status = "unconfirmed" if catalog_mapped else "catalog_unavailable"
    if known:
        status = "wanted" if favorite else "uncollected"
    if collected:
        status = "collected"
    return {
        "id": identifier,
        "species_id": species_id,
        "dex_number": species["dex_number"],
        "name": species["name"],
        "form": form["name"] if form else None,
        "form_name": form["name"] if form else None,
        "form_id": form["id"] if form else None,
        "form_category": form["category"] if form else None,
        "family": species["family"],
        "family_id": species["family"],
        "parent": species["parent"],
        "parent_id": species["parent"],
        "stage": species["stage"],
        "generation": species["generation"],
        "types": form["types"] if form else species["types"],
        "order": form["order"] if form else 0,
        "group_ids": groups,
        "group_id": groups[0] if groups else None,
        "known_card": known,
        "card_ids": card_ids,
        "favorite": favorite,
        "owned_prints": owned_prints,
        "owned_art": artwork,
        "preferred_print": preferred_print,
        "preferred_print_id": preferred_id,
        "preferred_painting_id": preferred_painting_id,
        "collected": collected,
        "status": status,
    }


def get_dex_state(
    data_dir: Path,
    settings: dict | None = None,
    inventory: list[dict] | None = None,
    favorites: list[str] | None = None,
) -> dict[str, Any]:
    """Get selectable targets and species with status for the current inventory."""
    settings = normalize_dex_settings(settings)
    favorite_ids = set(settings["favorite_ids"])
    if favorites:
        favorite_ids.update(favorites)
    path = (Path(data_dir) / "dex.json").resolve()
    try:
        info = path.stat()
    except FileNotFoundError:
        return {
            "ready": False, "catalog_mapped": False, "targets": [], "species": [],
            "settings": settings, "form_categories": list(FORM_CATEGORIES),
            "form_profiles": list(FORM_PROFILES),
            "thematic_groups": settings["thematic_groups"], "unmapped_cards": 0,
            "catalog_languages": [],
        }

    prepared = _load_prepared(path, info.st_mtime_ns, info.st_size)
    group_by_species = _mapping_for_group(settings["thematic_groups"])
    owned = {}
    owned_art = {}
    for entry in inventory or []:
        card = entry.get("card") or {}
        printing_id = entry.get("printing_id")
        card_id = printing_id or card.get("printing_id")
        if card_id:
            available = owned if printing_id else owned_art
            available.setdefault(card_id, {
                **card,
                "printing_id": card_id,
                "inventory_id": entry.get("id"),
                "art_only": not bool(printing_id),
            })
    targets = []
    excluded_species = set(settings["excluded_species"])
    all_species = []
    catalog_mapped = prepared["catalog_mapped"]
    preference = settings["preferred_prints"]
    preferred_paintings = _preferred_paintings(path.parent, preference, owned, owned_art)
    owned_paintings = {
        card["painting_id"]
        for cards in (owned, owned_art) for card in cards.values()
        if card.get("painting_id")
    }

    for species in prepared["species"]:
        species_id = species["species_id"]
        groups = group_by_species.get(species_id, [])
        overrides = settings["form_overrides"].get(str(species_id), {})
        all_forms = species["forms"]
        forms = []
        use_forms = False
        for form in all_forms:
            form_id = form["id"]
            form_card_ids = species["form_cards"].get(form_id, [])
            base = form["category"] == "base"
            default = base or (
                settings["form_mode"] == "forms" and form["category"] in settings["form_categories"]
            )
            available = bool(form_card_ids) or not settings["known_cards_only"]
            override = overrides.get(form_id)
            requested = overrides.get(form_id, default)
            included = requested and available and species_id not in excluded_species
            if included and (not base or override is True):
                use_forms = True
            elif override is False and default and (base or available):
                use_forms = True
            forms.append({
                **form, "target_id": f"form:{species_id}:{form_id}", "requested": requested,
                "included": included, "known_card": bool(form_card_ids), "card_count": len(form_card_ids),
                "favorite": f"form:{species_id}:{form_id}" in favorite_ids,
            })

        # A profile with no selected variants can keep the species slot even
        # when the catalog only identifies the species on its cards.
        use_forms = len(all_forms) > 1 and use_forms
        for form_view in forms:
            form_view["included"] = form_view["included"] and use_forms
            if form_view["included"]:
                targets.append(_select_target(
                    species, form_view, species["form_cards"], groups,
                    owned, owned_art, owned_paintings, favorite_ids,
                    preference, preferred_paintings, catalog_mapped,
                ))
        if species_id not in excluded_species and not use_forms and (species["card_ids"] or not settings["known_cards_only"]):
            targets.append(_select_target(
                species, None, species["form_cards"], groups,
                owned, owned_art, owned_paintings, favorite_ids,
                preference, preferred_paintings, catalog_mapped,
            ))

        all_species.append({
            **{key: value for key, value in species.items() if key not in {"forms", "form_cards", "card_ids"}},
            "forms": forms, "group_ids": groups, "card_count": len(species["card_ids"]),
            "known_card": bool(species["card_ids"]), "target_id": f"species:{species_id}",
            "favorite": f"species:{species_id}" in favorite_ids,
        })
    if settings["display_order"] != "dex":
        families = evolution_families(all_species, settings["display_order"])
        all_species = [species for family in families for species in family]
    return {
        "ready": True,
        "catalog_mapped": catalog_mapped,
        "catalog_languages": prepared.get("catalog_languages", []),
        "targets": targets,
        "species": all_species,
        "settings": settings,
        "form_categories": list(FORM_CATEGORIES),
        "form_profiles": list(FORM_PROFILES),
        "thematic_groups": settings["thematic_groups"],
        "unmapped_cards": prepared["unmapped_cards"],
    }
