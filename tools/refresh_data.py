#!/usr/bin/env python3
"""
Refresh all generated catalogs in public/data/. Intended to be run on a schedule; it is NOT
scheduled anywhere yet.

Cadence (each source's own caching still applies):
  * satellites  every run       (element sets go stale in days; providers allow ~hourly at most)
  * comets      if older than --comets-days (default 1)
  * asteroids   if older than --asteroids-days (default 7); the full download is ~110 MB

Usage:
  python3 tools/refresh_data.py            # refresh what is due
  python3 tools/refresh_data.py --all      # force everything (still honours the 2 h download caches)

Scheduling later, e.g. every 6 hours with cron (repo path adjusted):
  0 */6 * * *  cd /path/to/solar-system && /usr/bin/python3 tools/refresh_data.py >> data/refresh.log 2>&1
or a GitHub Actions workflow with `on: schedule: - cron: "0 */6 * * *"` that runs this script with
SPACETRACK_USERNAME / SPACETRACK_PASSWORD as repository secrets and deploys public/data/.

Exit code is non-zero if any step failed; earlier outputs are left in place on failure.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"

STEPS = [
    # (name, script, output file used to judge age, default max age in days or None = every run)
    ("satellites", "build_satellites.py", DATA / "satellites" / "catalog.json", None),
    ("comets", "build_comets.py", DATA / "comets" / "comets.json", 1.0),
    ("asteroids", "build_asteroids.py", DATA / "asteroids" / "manifest.json", 7.0),
]


def age_days(path: Path) -> float:
    return (time.time() - path.stat().st_mtime) / 86400 if path.exists() else float("inf")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--all", action="store_true", help="refresh every catalog regardless of age")
    ap.add_argument("--comets-days", type=float, default=1.0)
    ap.add_argument("--asteroids-days", type=float, default=7.0)
    args = ap.parse_args()
    limits = {"comets": args.comets_days, "asteroids": args.asteroids_days}

    failures = []
    print(f"[refresh] {time.strftime('%Y-%m-%d %H:%M:%S')}")
    for name, script, output, default_days in STEPS:
        max_days = limits.get(name, default_days)
        age = age_days(output)
        if not args.all and max_days is not None and age < max_days:
            print(f"[refresh] {name}: up to date ({age:.1f} d old, limit {max_days:g} d)")
            continue
        extra = ["--refresh"] if name in ("comets", "asteroids") else []
        print(f"[refresh] {name}: running {script} {' '.join(extra)}".rstrip())
        t0 = time.time()
        result = subprocess.run([sys.executable, str(ROOT / "tools" / script), *extra], cwd=ROOT)
        if result.returncode != 0:
            failures.append(name)
            print(f"[refresh] {name}: FAILED (exit {result.returncode})")
        else:
            print(f"[refresh] {name}: ok in {time.time() - t0:.0f}s")
    if failures:
        print(f"[refresh] failed: {', '.join(failures)}")
        return 1
    print("[refresh] done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
