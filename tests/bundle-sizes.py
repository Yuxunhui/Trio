#!/usr/bin/env python3
"""Measure local macOS app bundles without launching any applications.

    python3 tests/bundle-sizes.py
    python3 tests/bundle-sizes.py --json ../Trio.app /Applications/uTools.app

Logical bytes sum regular files inside the bundle, skipping symlinks. Disk
usage comes from macOS du -sk. Neither metric includes external plugins,
user data or system frameworks. Architecture refers to the main executable.
"""

import argparse
import json
import os
from pathlib import Path
import plistlib
import subprocess


def regular_files(directory):
    """Yield file sizes without following symbolic links or skipping errors."""
    with os.scandir(directory) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                yield from regular_files(entry.path)
            elif entry.is_file(follow_symlinks=False):
                yield entry.stat(follow_symlinks=False).st_size


def measure(bundle):
    bundle = bundle.absolute()
    if bundle.suffix != ".app" or not bundle.is_dir() or bundle.is_symlink():
        raise ValueError(f"Expected an existing .app directory: {bundle.name}")
    bundle = bundle.resolve()
    contents = bundle / "Contents"
    metadata = contents / "Info.plist"
    if contents not in metadata.resolve().parents:
        raise ValueError(f"Metadata outside {bundle.name}")
    with metadata.open("rb") as stream:
        info = plistlib.load(stream)
    executable = contents / "MacOS" / info["CFBundleExecutable"]
    if contents not in executable.resolve().parents:
        raise ValueError(f"Executable outside {bundle.name}")
    archs = subprocess.check_output(["/usr/bin/lipo", "-archs", executable], text=True)
    sizes = list(regular_files(bundle))
    logical = sum(sizes)
    disk = int(subprocess.check_output(["/usr/bin/du", "-sk", bundle]).split()[0])
    return {
        "app": bundle.name,
        "version": info["CFBundleShortVersionString"],
        "build": info["CFBundleVersion"],
        "archs": archs.strip(),
        "files": len(sizes),
        "logical_bytes": logical,
        "logical_MiB": round(logical / 1048576, 2),
        "du_KiB": disk,
        "du_MiB": round(disk / 1024, 2),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("bundles", type=Path, nargs="*", help="Paths to local .app bundles")
    parser.add_argument("--json", action="store_true", help="Output JSON instead of TSV")
    args = parser.parse_args()
    trio = Path(__file__).resolve().parents[2] / "Trio.app"
    bundles = args.bundles or [
        trio if trio.is_dir() else Path("/Applications/Trio.app"),
        Path("/Applications/uTools.app"),
        Path("/Applications/Alfred 4.app"),
    ]
    try:
        results = [measure(bundle) for bundle in bundles]
    except (OSError, ValueError, KeyError, plistlib.InvalidFileException,
            subprocess.CalledProcessError) as exc:
        parser.error(str(exc))
    if args.json:
        print(json.dumps(results, indent=2, ensure_ascii=False))
    else:
        print(*results[0].keys(), sep="\t")
        for row in results:
            print(*row.values(), sep="\t")


if __name__ == "__main__":
    main()
