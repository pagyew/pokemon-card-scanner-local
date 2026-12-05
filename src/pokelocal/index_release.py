"""Build a reproducible ZIP of the already published CardCorpus index bytes."""

import argparse
import json
from pathlib import Path
import shutil
import tempfile
import zipfile

from .prepare import INDEX_NAME, MODEL_CHECKSUM, MODEL_REVISION, default_data_dir, manifest, sha256

ATTRIBUTION = """CardCorpus Scanner reference index
Copyright The CardCorpus Authors. Licensed under CC BY 4.0.
https://creativecommons.org/licenses/by/4.0/
Source: https://huggingface.co/cardcorpus/pokemon-card-scanner/tree/{revision}/index
Original index files are unchanged. This archive adds attribution and checksums.
No card illustrations, scanner model weights or user collection data are included.
""".format(revision=MODEL_REVISION)


def build_release(weights, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    checksums = weights / "SHA256SUMS"
    if sha256(checksums) != MODEL_CHECKSUM:
        raise ValueError("The source checksum manifest is not the pinned CardCorpus version")
    entries = {name: checksum for name, checksum in manifest(checksums).items() if name.startswith("index/")}
    for name, checksum in entries.items():
        if sha256(weights / name) != checksum:
            raise ValueError(f"Checksum mismatch: {name}")

    def item(name):
        info = zipfile.ZipInfo(name, (2026, 11, 27, 0, 0, 0))
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        return info

    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        path = Path(temp) / target.name
        with zipfile.ZipFile(path, "w", allowZip64=True) as archive:
            archive.writestr(item("ATTRIBUTION.txt"), ATTRIBUTION)
            archive.writestr(item("SHA256SUMS"), "".join(f"{digest}  {name}\n" for name, digest in sorted(entries.items())))
            archive.writestr(item("manifest.json"), json.dumps({
                "source": "https://huggingface.co/cardcorpus/pokemon-card-scanner",
                "source_revision": MODEL_REVISION,
                "license": "CC-BY-4.0",
                "files": entries,
            }, indent=2, sort_keys=True) + "\n")
            for name in sorted(entries):
                with (weights / name).open("rb") as source, archive.open(item(name), "w") as member:
                    shutil.copyfileobj(source, member, 1 << 20)
        digest = sha256(path)
        path.replace(target)
        sidecar = target.with_name(target.name + ".sha256")
        partial = Path(temp) / sidecar.name
        partial.write_text(f"{digest}  {target.name}\n")
        partial.replace(sidecar)
    return digest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=default_data_dir())
    parser.add_argument("--output", type=Path, default=Path(INDEX_NAME))
    args = parser.parse_args(argv)
    digest = build_release(args.data_dir / "models", args.output)
    print(f"{digest}  {args.output}")


if __name__ == "__main__":
    main()
