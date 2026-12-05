"""Measure scanner outcomes from local labels, or from photo-free observations."""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from io import BytesIO
import json
import math
from pathlib import Path
from statistics import median
import sys
from time import perf_counter_ns

SUBSETS = ("en", "ja", "zh-Hans", "unknown", "glare", "sleeve")
STATUSES = ("exact", "art", "ambiguous", "unknown", "error")
ACCEPTED = ("exact", "art")


@dataclass(frozen=True)
class Identity:
    printing_id: str | None = None
    painting_id: str | None = None


@dataclass(frozen=True)
class Result:
    status: str
    identity: Identity = Identity()
    latency_ms: float | None = None


@dataclass(frozen=True)
class Case:
    expected: Identity | None
    subsets: tuple[str, ...]
    file: Path | None = None
    crop: tuple[int, int, int, int] | None = None
    observed: Result | None = None


def _identity(raw: dict) -> Identity:
    values = []
    for field in ("printing_id", "painting_id"):
        value = raw.get(field)
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise ValueError(f"{field} must be a non-empty ID")
        values.append(value)
    return Identity(*values)


def _expectation(raw: dict) -> Identity | None:
    if "expected" not in raw:
        raise ValueError("expected is required")
    value = raw["expected"]
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("expected must be null or an object")
    result = _identity(value)
    if not result.printing_id and not result.painting_id:
        raise ValueError("expected needs a printing_id or painting_id")
    return result


def _observation(raw: dict) -> Result:
    value = raw.get("observed")
    if not isinstance(value, dict) or value.get("status") not in STATUSES:
        raise ValueError("observed must include a valid scanner status")
    status = value["status"]
    identity = _identity(value)
    if status == "exact" and identity.printing_id is None:
        raise ValueError("observed exact requires printing_id")
    if status == "art" and identity.painting_id is None:
        raise ValueError("observed art requires painting_id")
    ms = value.get("latency_ms")
    if ms is not None and (
        isinstance(ms, bool) or not isinstance(ms, (int, float)) or not math.isfinite(ms) or ms < 0
    ):
        raise ValueError("latency_ms must be a finite non-negative number")
    warm = value.get("warm", False)
    if not isinstance(warm, bool):
        raise ValueError("observed warm must be true or false")
    return Result(status, identity, ms if warm else None)


def _case(raw: dict, directory: Path, observations: bool) -> Case:
    if not isinstance(raw, dict):
        raise ValueError("each row must be an object")
    expected = _expectation(raw)
    subsets = raw.get("subsets")
    if not isinstance(subsets, list) or not subsets or any(item not in SUBSETS for item in subsets):
        raise ValueError("subsets must be a non-empty list of supported tags")
    if expected is None and "unknown" not in subsets:
        raise ValueError("label inputs with no supported card as unknown")
    if expected is not None and "unknown" in subsets:
        raise ValueError("the unknown subset needs expected: null")
    tags = tuple(dict.fromkeys(subsets))
    if observations:
        if "file" in raw or "crop" in raw:
            raise ValueError("observations rows may not reference photos")
        return Case(expected, tags, observed=_observation(raw))
    value = raw.get("file")
    if not isinstance(value, str) or not value.strip():
        raise ValueError("file is required for photo measurements")
    if "://" in value:
        raise ValueError("file must be a local path")
    path = directory / value
    crop = raw.get("crop")
    if crop is not None:
        if (
            not isinstance(crop, list) or len(crop) != 4
            or any(type(coordinate) is not int or coordinate < 0 for coordinate in crop)
            or crop[2] <= crop[0] or crop[3] <= crop[1]
        ):
            raise ValueError("crop must be [left, top, right, bottom] in pixels")
        crop = tuple(crop)
    return Case(expected, tags, file=path, crop=crop)


def read_cases(path: Path, *, observations: bool) -> list[Case]:
    cases = []
    with path.open(encoding="utf-8-sig") as file:
        for index, line in enumerate(file, start=1):
            if not line.strip():
                continue
            try:
                cases.append(_case(json.loads(line), path.parent, observations))
            except json.JSONDecodeError:
                raise ValueError(f"line {index}: invalid JSON") from None
            except ValueError as error:
                raise ValueError(f"line {index}: {error}") from None
    if not cases:
        raise ValueError("the JSONL input contains no observations")
    return cases


def _fill_painting(identity: Identity | None, catalog) -> Identity | None:
    if identity is None or identity.printing_id is None or identity.painting_id is not None:
        return identity
    record = catalog.get(identity.printing_id)
    return Identity(identity.printing_id, record.get("painting_id") if record else None)


def _scanner_input(case: Case, max_bytes: int, max_pixels: int) -> bytes:
    if not case.file or not case.file.is_file():
        raise ValueError("the photo is not a regular file")
    with case.file.open("rb") as file:
        data = file.read(max_bytes + 1)
    if not data or len(data) > max_bytes:
        raise ValueError("invalid input size")
    if case.crop is None:
        return data
    from PIL import Image, ImageOps

    with Image.open(BytesIO(data)) as original:
        if original.width * original.height > max_pixels:
            raise ValueError("invalid image size")
        with ImageOps.exif_transpose(original) as image:
            left, top, right, bottom = case.crop
            if right > image.width or bottom > image.height:
                raise ValueError("crop exceeds image dimensions")
            with image.crop((left, top, right, bottom)) as part:
                with BytesIO() as buffer:
                    with part.convert("RGB") as rgb:
                        rgb.save(buffer, "JPEG", quality=96, subsampling=0)
                    return buffer.getvalue()


def scan_cases(cases: list[Case], data_dir: Path, device: str, warmup: int):
    from PIL import Image

    from .catalog import Catalog
    from .recognition import MAX_BYTES, MAX_PIXELS, Recognizer

    catalog = Catalog(data_dir)
    scanner = Recognizer(catalog, data_dir, device=device)
    if not scanner.ready:
        raise ValueError("prepare the local scanner data and install the scanner extra")
    remaining_warmup = warmup
    for case in cases:
        expected = _fill_painting(case.expected, catalog)
        try:
            photo = _scanner_input(case, MAX_BYTES, MAX_PIXELS)
            if remaining_warmup:
                # The first valid frame initializes the model outside the clock.
                for _ in range(remaining_warmup):
                    scanner.scan(photo)
                remaining_warmup = 0
            started = perf_counter_ns()
            prediction = scanner.scan(photo)
            elapsed = (perf_counter_ns() - started) / 1_000_000
        except (OSError, ValueError, Image.DecompressionBombError):
            yield case.subsets, expected, Result("error")
            continue
        top = next(iter(prediction.get("candidates") or ()), {})
        yield case.subsets, expected, Result(prediction["status"], _identity(top), elapsed)


class Metrics:
    def __init__(self):
        self.counts = Counter()
        self.latencies = []

    def add(self, expected: Identity | None, result: Result) -> None:
        c = self.counts
        c["samples"] += 1
        c[result.status] += 1
        if result.latency_ms is not None and result.status != "error":
            self.latencies.append(result.latency_ms)
        if expected is None:
            c["negative"] += 1
            if result.status in ACCEPTED:
                c["false_accept_negative"] += 1
            return
        c["positive"] += 1
        c["known_print"] += int(bool(expected.printing_id))
        c["known_art"] += int(bool(expected.painting_id))
        if result.status not in ACCEPTED:
            return

        observed = result.identity
        matched_print = bool(expected.printing_id and expected.printing_id == observed.printing_id)
        if expected.painting_id and observed.painting_id:
            matched_art = expected.painting_id == observed.painting_id
        elif matched_print:
            matched_art = True
        else:
            matched_art = None

        if result.status == "exact" and expected.printing_id:
            c["correct_exact" if matched_print else "wrong_exact"] += 1
        elif result.status == "exact":
            c["unverified_exact"] += 1
            if matched_art is False:
                c["wrong_exact_art"] += 1
        elif matched_art is None:
            c["unverified_art"] += 1
        else:
            c["correct_art_only" if matched_art else "wrong_art"] += 1

    def summary(self) -> dict:
        c = self.counts
        accepted = c["exact"] + c["art"]
        latencies = sorted(self.latencies)

        def rate(part, total):
            return round(part / total, 4) if total else None

        return {
            "samples": c["samples"],
            "positive": c["positive"],
            "negative": c["negative"],
            "known_print": c["known_print"],
            "known_art": c["known_art"],
            "results": {status: c[status] for status in STATUSES},
            "accepted": accepted,
            "auto_accuracy": rate(c["correct_exact"] + c["correct_art_only"], accepted),
            "auto_accuracy_denominator": "all accepted, including unresolved labels",
            "coverage": {
                "auto": rate(accepted, c["samples"]),
                "auto_on_cards": rate(accepted - c["false_accept_negative"], c["positive"]),
                "exact": rate(c["exact"], c["samples"]),
                "art": rate(c["art"], c["samples"]),
            },
            "correct_exact": c["correct_exact"],
            "correct_art_only": c["correct_art_only"],
            "exact_recall": rate(c["correct_exact"], c["known_print"]),
            "unverified_exact": c["unverified_exact"],
            "unverified_art": c["unverified_art"],
            "false_positives": {
                "negative": c["false_accept_negative"],
                "negative_rate": rate(c["false_accept_negative"], c["negative"]),
                "wrong_exact": c["wrong_exact"],
                "wrong_exact_art": c["wrong_exact_art"],
                "wrong_art": c["wrong_art"],
            },
            "warm_latency_ms": {
                "samples": len(latencies),
                "median": round(median(latencies), 2) if latencies else None,
                "p95": round(latencies[math.ceil(0.95 * len(latencies)) - 1], 2) if latencies else None,
            },
        }


def aggregate(results) -> dict:
    overall = Metrics()
    subsets = {tag: Metrics() for tag in SUBSETS}
    for tags, expected, observed in results:
        overall.add(expected, observed)
        for tag in tags:
            subsets[tag].add(expected, observed)
    return {
        "overall": overall.summary(),
        "subsets": {tag: counter.summary() for tag, counter in subsets.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--manifest", type=Path, help="Local photo labels JSONL, one card or negative per row.")
    source.add_argument("--observations", type=Path, help="Phone observations JSONL without photos.")
    parser.add_argument("--data-dir", type=Path, help="Prepared local scanner data, required with --manifest.")
    parser.add_argument("--device", default="auto", choices=("auto", "cpu", "mps", "cuda"))
    parser.add_argument("--warmup", type=int, default=1, help="Excluded warm-up scans on first valid image.")
    args = parser.parse_args()
    if args.manifest and args.data_dir is None:
        parser.error("--manifest requires --data-dir")
    if args.warmup < 1:
        parser.error("--warmup must be at least one")
    manual = args.observations is not None
    try:
        cases = read_cases(args.observations or args.manifest, observations=manual)
        if manual:
            results = ((case.subsets, case.expected, case.observed) for case in cases)
        else:
            results = scan_cases(cases, args.data_dir, args.device, args.warmup)
        report = aggregate(results)
    except OSError:
        parser.exit(2, "could not read benchmark input\n")
    except ValueError as error:
        parser.exit(2, f"{error}\n")
    except RuntimeError:
        parser.exit(2, "could not initialize or execute the local scanner\n")
    report["mode"] = "manual_phone_observations" if manual else "local_photo_replay"
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return int(bool(report["overall"]["results"]["error"]))


if __name__ == "__main__":
    sys.exit(main())
