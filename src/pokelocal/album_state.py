"""Frozen pocket coordinates and live collection choices for a physical binder."""
from collections import Counter
from hashlib import sha256
import json

from .binder import generate_layout, normalize_albums


def slots(layout):
    for album in layout["albums"]:
        for page in album["pages"]:
            for slot in page["slots"]:
                yield album, page, slot


def pocket_view(row):
    # The catalog has many printings of a species. The pocket needs a single cover.
    fields = ("id", "name", "dex_number", "form", "form_id", "favorite", "collected",
              "status", "known_card", "preferred_print_id")
    view = {key: row.get(key) for key in fields}
    owned = row["owned_prints"] or row["owned_art"]
    cover = row["preferred_print_id"] or (owned[0]["printing_id"] if owned else None)
    view["printing_id"] = cover or next(iter(row["card_ids"]), None)
    return view


def preview_key(result):
    layout = result["layout"]
    signature = [result["albums"], result["mode"],
                 [slot["target"]["id"] if slot["target"] else None for _, _, slot in slots(layout)],
                 [row["id"] for row in layout["overflow"]]]
    return sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()


def plan(dex, albums, mode):
    if not dex["ready"]:
        raise ValueError("Сначала подготовь данные покедекса на компьютере.")
    if not isinstance(albums, list) or not albums:
        raise ValueError("Добавь хотя бы один альбом.")
    configs = normalize_albums(albums)
    capacity = sum(a["sheet_count"] * a["sides"] * a["rows"] * a["cols"] for a in configs)
    if capacity > 100_000:
        raise ValueError("За один раз можно разложить до 100 000 карманов.")
    sizes = Counter(s["family"] for s in dex["species"])
    targets = [{**row, "family_species_count": sizes[row["family"]]} for row in dex["targets"]]
    result = generate_layout(targets, configs, mode)
    for _, _, slot in slots(result):
        if slot["target"]:
            slot["target"] = pocket_view(slot["target"])
    result["overflow"] = [pocket_view(t) for t in result["overflow"]]
    return {"albums": configs, "mode": mode, "layout": result, "dex": dex["settings"]}


def current_dex(app, saved):
    # Structural choices belong to the saved plan. A newly chosen cover still applies.
    prefs = app.store.option("dex", {})
    settings = {**saved["dex"]}
    for key in ("preferred_prints", "favorite_ids"):
        if key in prefs:
            settings[key] = prefs[key]
    return app.dex_state(settings)


def binder_view(app, saved):
    if not saved:
        return {"albums": [], "mode": "family", "layout": None}
    dex = current_dex(app, saved)
    current = {row["id"]: pocket_view(row) for row in dex["targets"]}
    layout = saved["layout"]
    for _, _, slot in slots(layout):
        if slot["target"]:
            slot["target"] = current.get(slot["target"]["id"], slot["target"])
    layout["overflow"] = [current.get(t["id"], t) for t in layout["overflow"]]
    return {"albums": saved["albums"], "mode": saved["mode"], "layout": layout}


def address_copies(app, copies):
    if not copies:
        return copies
    saved = app.store.option("binder")
    if not saved:
        return copies
    locations = {}
    for album, page, slot in slots(saved["layout"]):
        if slot["target"]:
            locations[slot["target"]["id"]] = (
                f'{album["name"]} · страница {page["number"]} · ряд {slot["row"]}, карман {slot["col"]}'
            )
    # A chosen artwork takes precedence over generic species/form membership.
    wanted = {c["card"]["printing_id"] for c in copies}
    by_print = {}
    by_preferred_print = {}
    by_preferred_painting = {}
    for target in current_dex(app, saved)["targets"]:
        target_id = target["id"]
        location = locations.get(target_id)
        if not location:
            continue
        preferred_print = target.get("preferred_print_id")
        if preferred_print:
            by_preferred_print.setdefault(preferred_print, []).append(location)
            painting = target.get("preferred_painting_id")
            if painting:
                by_preferred_painting.setdefault(painting, []).append(location)
        else:
            for printing in wanted.intersection(target["card_ids"]):
                by_print.setdefault(printing, []).append((target_id, location))
    for copy in copies:
        printing = copy.get("printing_id")
        card = copy["card"]
        addresses = [address for key, address in by_print.get(card["printing_id"], ())
                     if printing or key.startswith("species:")]
        addresses.extend(by_preferred_print.get(printing, ()))
        addresses.extend(by_preferred_painting.get(card.get("painting_id"), ()))
        if addresses:
            copy["address"] = " / ".join(dict.fromkeys(addresses))
        else:
            copy.pop("address", None)
    return copies
