"""Plan physical album pockets from a collection's selected Pokédex targets."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from collections.abc import Iterable, Mapping
from typing import Any

Target = dict[str, Any]
MODES = ("family", "dex", "thematic")


def _field(target: Mapping, *keys: str, default=None):
    return next((target[key] for key in keys if target.get(key) is not None), default)


def _dex_number(target: Mapping) -> int:
    return int(_field(target, "dex_number", "species_id", default=0))


def _dex_key(target: Mapping) -> tuple:
    return (
        _dex_number(target),
        int(_field(target, "order", default=0)),
        str(_field(target, "form_id", "form", default="")),
        str(_field(target, "id", "species_id")),
    )


def _album_int(album: Mapping, field: str, default: int, maximum: int) -> int:
    value = album.get(field, default)
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError(f"{field} должен быть целым числом от 1 до {maximum}.")
    return value


def normalize_albums(albums: Iterable[Mapping]) -> list[dict]:
    """Validate pocket dimensions and preserve the user's album order."""
    result = []
    seen = set()
    for number, album in enumerate(albums, 1):
        if not isinstance(album, Mapping):
            raise ValueError(f"Альбом {number} должен содержать настройки.")
        album_id = str(album.get("id") or f"album-{number}")
        if album_id in seen:
            raise ValueError(f"Повторяется идентификатор альбома {album_id}.")
        seen.add(album_id)
        result.append({
            "id": album_id,
            "name": str(album.get("name") or f"Альбом {number}").strip() or f"Альбом {number}",
            "sheet_count": _album_int(album, "sheet_count", 20, 200),
            "sides": _album_int(album, "sides", 2, 2),
            "rows": _album_int(album, "rows", 3, 10),
            "cols": _album_int(album, "cols", 3, 10),
        })
    return result


def _album_pages(configs: list[dict]) -> tuple[list[dict], list[list[dict]]]:
    albums = []
    spreads = []
    for config in configs:
        count = config["sheet_count"] * config["sides"]
        pages = []
        for number in range(1, count + 1):
            side = "single" if config["sides"] == 1 else "right" if number % 2 else "left"
            pages.append({
                "number": number,
                "sheet": (number - 1) // config["sides"] + 1,
                "side": side,
                "rows": config["rows"],
                "cols": config["cols"],
                "slots": [
                    {"row": row, "col": col, "target": None}
                    for row in range(1, config["rows"] + 1)
                    for col in range(1, config["cols"] + 1)
                ],
            })
        if config["sides"] == 1:
            album_spreads = [[page] for page in pages]
        else:
            album_spreads = [[pages[0]]]
            album_spreads.extend(pages[index:index + 2] for index in range(1, count - 1, 2))
            album_spreads.append([pages[-1]])
        albums.append({
            **config,
            "pages": pages,
            "spreads": [
                {"index": index, "pages": [page["number"] for page in spread]}
                for index, spread in enumerate(album_spreads, 1)
            ],
        })
        spreads.extend(album_spreads)
    return albums, spreads


def evolution_families(targets: list[Target], mode: str) -> list[list[Target]]:
    grouped: dict[str, list[Target]] = defaultdict(list)
    for target in targets:
        family = _field(target, "family_id", "family", default=_dex_number(target))
        grouped[str(family)].append(target)
    families = list(grouped.values())
    for family in families:
        family.sort(key=lambda t: (int(t.get("stage") or 0), _dex_key(t)))
    families.sort(key=lambda family: _dex_key(family[0]))

    if mode == "family":
        return families

    # Thematic ordering bundles families but never replaces their evolution shapes.
    by_theme: dict[str, list[list[Target]]] = defaultdict(list)
    unthemed = []
    for family in families:
        memberships = Counter(
            str(group_id)
            for target in family
            for group_id in (target.get("group_ids") or [target.get("group_id")])
            if group_id
        )
        if memberships:
            group_id, _ = memberships.most_common(1)[0]
            by_theme[group_id].append(family)
        else:
            unthemed.append([family])
    groups = unthemed + list(by_theme.values())
    groups.sort(key=lambda group: _dex_key(group[0][0]))
    return [family for group in groups for family in group]


@dataclass
class Canvas:
    """One physical spread. Coordinates cross the gutter between facing pages."""

    rows: int
    cols: int
    page_cols: int
    slots: list[dict]

    @classmethod
    def from_pages(cls, pages: list[dict]):
        rows, page_cols = pages[0]["rows"], pages[0]["cols"]
        slots = [slot for page in pages for slot in page["slots"]]
        return cls(rows, len(pages) * page_cols, page_cols, slots)

    def coordinates(self, index: int) -> tuple[int, int]:
        page, pocket = divmod(index, self.rows * self.page_cols)
        row, col = divmod(pocket, self.page_cols)
        return page * self.page_cols + col, row

    def index(self, x: int, y: int) -> int:
        page, col = divmod(x, self.page_cols)
        return page * self.rows * self.page_cols + y * self.page_cols + col



def _parent(target: Target):
    return _field(target, "parent_id", "parent")


def _straight(family: list[Target]) -> bool:
    return all(_parent(child) == _dex_number(parent) for parent, child in zip(family, family[1:]))


def _tree(family: list[Target]) -> tuple[list[int], dict[int, list[int]]]:
    first: dict[int, int] = {}
    for index, target in enumerate(family):
        first.setdefault(_dex_number(target), index)
    roots = []
    children: dict[int, list[int]] = defaultdict(list)
    for index, target in enumerate(family):
        parent = first.get(_parent(target))
        if parent is not None and parent < index:
            children[parent].append(index)
        else:
            roots.append(index)
    return roots, children


def _tree_pattern(family: list[Target]) -> list[tuple[int, int]]:
    roots, children = _tree(family)
    coords = [(0, 0)] * len(family)

    def visit(node: int, head: int, depth: int) -> int:
        tail = head
        for child in children[node]:
            tail = visit(child, tail, depth + 1)
        tail = max(head + 1, tail)
        coords[node] = ((head + tail - 1) // 2, depth)
        return tail

    tail = 0
    for root in roots:
        tail = visit(root, tail, 0)
    return coords


def _placements(canvas: Canvas, family: list[Target], first: int = 0, *, occupied=True):
    size = len(family)
    if size > len(canvas.slots):
        return
    eevee = size == 9 and _dex_number(family[0]) == 133
    if eevee and canvas.rows == canvas.page_cols == 3:
        # Keep Eevee in the middle pocket of one physical page.
        patterns = [[(1, 1), *(divmod(index, 3)[::-1] for index in range(9) if index != 4)]]
        anchors = range(0, len(canvas.slots), canvas.rows * canvas.page_cols)
    else:
        anchors = range(first, len(canvas.slots))
        if size == 1:
            patterns = [[(0, 0)]]
        elif _straight(family):
            patterns = [
                [(i, 0) for i in range(size)],
                [(0, i) for i in range(size)],
            ]
        elif len({_dex_number(target) for target in family}) == 1:
            patterns = [
                [(i % width, i // width) for i in range(size)]
                for width in range(min(size, canvas.cols), 0, -1)
            ]
        elif all(_parent(child) == _dex_number(family[0]) for child in family[1:]):
            patterns = [
                [((width - 1) // 2, 0), *((i % width, 1 + i // width) for i in range(size - 1))]
                for width in range(min(size - 1, canvas.cols), 0, -1)
            ]
        else:
            patterns = [_tree_pattern(family)]

    for anchor in anchors:
        if anchor < first:
            continue
        col, row = canvas.coordinates(anchor)
        for pattern in patterns:
            if any(col + x >= canvas.cols or row + y >= canvas.rows for x, y in pattern):
                continue
            indices = [canvas.index(col + x, row + y) for x, y in pattern]
            if not occupied or all(canvas.slots[index]["target"] is None for index in indices):
                yield indices


def _branches(family: list[Target]) -> list[list[Target]]:
    """Split an oversized tree into adjacent evolution paths, using each node once."""
    roots, children = _tree(family)
    paths = []

    def walk(node: int, path: list[Target]) -> None:
        path.append(family[node])
        if not children[node]:
            paths.append(path)
            return
        main, *branches = children[node]
        walk(main, path)
        for branch in branches:
            walk(branch, [])

    for root in roots:
        walk(root, [])
    return paths


def _filler(family: list[Target]) -> bool:
    if len(family) != 1:
        return False
    target = family[0]
    return (
        _parent(target) is None
        and not target.get("stage")
        and int(target.get("family_species_count") or 1) == 1
        and not target.get("group_id")
        and not target.get("group_ids")
    )


def _place_grouped(spreads: list[list[dict]], families: list[list[Target]]) -> list[Target]:
    canvases = [Canvas.from_pages(spread) for spread in spreads]
    canvas_index = floor = 0
    holes: list[dict] = []
    overflow = []

    def find(family: list[Target]) -> bool:
        nonlocal canvas_index, floor
        for index in range(canvas_index, len(canvases)):
            canvas = canvases[index]
            earliest = floor if index == canvas_index else 0
            indices = next(_placements(canvas, family, earliest), None)
            if indices is None:
                continue
            for skipped in range(canvas_index, index):
                start = floor if skipped == canvas_index else 0
                holes.extend(
                    slot for slot in canvases[skipped].slots[start:] if slot["target"] is None
                )
            for position, target in zip(indices, family):
                canvas.slots[position]["target"] = target
            # Keep the next start after this family's start. Other intact families
            # can still use the adjacent columns beside a vertical path.
            start = min(indices)
            holes.extend(slot for slot in canvas.slots[earliest:start] if slot["target"] is None)
            canvas_index, floor = index, start + 1
            return True
        return False

    def shape_exists(family: list[Target]) -> bool:
        return any(
            next(_placements(canvas, family, occupied=False), None) is not None
            for canvas in canvases[canvas_index:]
        )

    hole_index = 0
    for family in families:
        if _filler(family) and hole_index < len(holes):
            holes[hole_index]["target"] = family[0]
            hole_index += 1
            continue
        if find(family):
            continue
        if shape_exists(family) or _straight(family):
            overflow.extend(family)
            continue
        if len({_dex_number(target) for target in family}) == 1:
            # Cosmetic forms can continue onto another spread without breaking an evolution path.
            for target in family:
                if not find([target]):
                    overflow.append(target)
            continue
        for branch in _branches(family):
            if not find(branch):
                overflow.extend(branch)
    return overflow


def generate_layout(
    targets: Iterable[Mapping], albums: Iterable[Mapping], mode: str = "family"
) -> dict:
    """Return serializable album pages, ordered spreads and unassigned targets."""
    if mode not in MODES:
        raise ValueError("Неизвестный режим раскладки.")
    configs = normalize_albums(albums)
    ordered = sorted((dict(target) for target in targets), key=_dex_key)
    if len({target["id"] for target in ordered}) != len(ordered):
        raise ValueError("Цели альбома должны иметь уникальные идентификаторы.")
    planned_albums, spreads = _album_pages(configs)
    capacity = sum(len(page["slots"]) for album in planned_albums for page in album["pages"])
    if mode == "dex":
        slots = (slot for album in planned_albums for page in album["pages"] for slot in page["slots"])
        for slot, target in zip(slots, ordered):
            slot["target"] = target
        overflow = ordered[capacity:]
    else:
        overflow = _place_grouped(spreads, evolution_families(ordered, mode))
    return {
        "mode": mode,
        "albums": planned_albums,
        "overflow": overflow,
        "counts": {"targets": len(ordered), "placed": len(ordered) - len(overflow), "capacity": capacity},
    }
