#!/usr/bin/env python3
"""
Short descriptions for the info panels: the opening sentence of each Wikipedia article (Sun,
planets, moons, missions), without parentheticals (pronunciations, abbreviations), capped at
about three lines. Wikipedia text is CC BY-SA 4.0; the panels link to the articles.

Reads tools/missions.py and public/data/moons/minor.json.gz (run data:moons first).
Output: public/data/summaries.json.gz — {"body:mars": "...", "moon:802": "...", "mission:parker": "..."}

Usage: python3 tools/build_summaries.py
"""
from __future__ import annotations

import gzip
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from missions import MISSIONS  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data" / "summaries.json.gz"
MINOR = ROOT / "public" / "data" / "moons" / "minor.json.gz"
API = "https://en.wikipedia.org/w/api.php"
UA = {"User-Agent": "solar-system-sim-data-pipeline/0.1"}
MAX_CHARS = 210

# App body id → Wikipedia title (as in src/ui/links.ts).
BODIES = {
    "sun": "Sun", "mercury": "Mercury (planet)", "venus": "Venus", "earth": "Earth", "moon": "Moon", "mars": "Mars",
    "jupiter": "Jupiter", "saturn": "Saturn", "uranus": "Uranus", "neptune": "Neptune", "pluto": "Pluto",
    "phobos": "Phobos (moon)", "deimos": "Deimos (moon)", "io": "Io (moon)", "europa": "Europa (moon)",
    "ganymede": "Ganymede (moon)", "callisto": "Callisto (moon)", "mimas": "Mimas (moon)", "enceladus": "Enceladus",
    "tethys": "Tethys (moon)", "dione": "Dione (moon)", "rhea": "Rhea (moon)", "titan": "Titan (moon)",
    "iapetus": "Iapetus (moon)", "miranda": "Miranda (moon)", "ariel": "Ariel (moon)", "umbriel": "Umbriel",
    "titania": "Titania (moon)", "oberon": "Oberon (moon)", "triton": "Triton (moon)", "charon": "Charon (moon)",
}


def get(params: dict) -> dict:
    url = f"{API}?{urllib.parse.urlencode({'format': 'json', **params})}"
    for k in range(6):
        try:
            return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read())
        except urllib.error.HTTPError as e:
            if e.code != 429 or k == 5:
                raise
            time.sleep(10 * (k + 1))
    raise RuntimeError("unreachable")


def extracts(titles: list[str]) -> dict[str, str]:
    """Title (as asked) → plain-text intro, following redirects; 20 titles per request (API limit)."""
    out: dict[str, str] = {}
    for i in range(0, len(titles), 20):
        batch = titles[i:i + 20]
        q = get({"action": "query", "prop": "extracts", "exintro": 1, "explaintext": 1, "exsentences": 3, "redirects": 1,
                 "titles": "|".join(batch)})["query"]
        alias = {t: t for t in batch}
        for n in q.get("normalized", []):
            for k, v in list(alias.items()):
                if v == n["from"]:
                    alias[k] = n["to"]
        for r in q.get("redirects", []):
            for k, v in list(alias.items()):
                if v == r["from"]:
                    alias[k] = r["to"]
        pages = {p["title"]: p.get("extract", "") for p in q["pages"].values() if "missing" not in p}
        for asked, final in alias.items():
            if pages.get(final):
                out[asked] = pages[final]
        time.sleep(1.0)
    return out


def shorten(text: str) -> str:
    """First sentence (or two, if short), without parentheticals, at most ~MAX_CHARS."""
    t = text.replace("\n", " ")
    for _ in range(3):  # nested parentheses
        t = re.sub(r"\s*\([^()]*\)", "", t)
    t = re.sub(r"\s*\[[^\]]*\]", "", t)
    t = re.sub(r"\s+([,.;:])", r"\1", re.sub(r"\s{2,}", " ", t)).strip()
    pieces = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", t)
    sentences: list[str] = []
    for piece in pieces:  # re-join splits after initials and abbreviations ("David C. Jewitt", "No. 13")
        if sentences and re.search(r"(\b[A-Z]|\b(?:Dr|St|Jr|Mt|No|Lt|Co|vs|ca))\.$", sentences[-1]):
            sentences[-1] += " " + piece
        else:
            sentences.append(piece)
    out = sentences[0]
    for s in sentences[1:]:
        if len(out) + 1 + len(s) > MAX_CHARS:
            break
        out += " " + s
    if len(out) > MAX_CHARS + 40:
        out = out[:MAX_CHARS].rsplit(" ", 1)[0].rstrip(",;:") + "…"
    return out


def write_gzip(path: Path, data: bytes) -> None:
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        gz.write(data)
    path.write_bytes(buf.getvalue())


def main() -> None:
    wanted: dict[str, str] = {}  # key → title
    for bid, title in BODIES.items():
        wanted[f"body:{bid}"] = title
    for mid, _n, _a, _l, _e, _s, _h, wiki, _t in MISSIONS:
        wanted[f"mission:{mid}"] = wiki.replace("_", " ")
    moon_titles: set[str] = set()
    if MINOR.exists():
        for row in json.loads(gzip.decompress(MINOR.read_bytes()))["data"]:
            naif, name = row[0], row[1]
            title = name if re.match(r"S/\d{4} ", name) else f"{name} (moon)"
            wanted[f"moon:{naif}"] = title
            moon_titles.add(title)
    else:
        print(f"  {MINOR.relative_to(ROOT)} missing: smaller moons skipped")
    got = extracts(sorted(set(wanted.values())))
    out = {}
    for key, title in wanted.items():
        text = got.get(title)
        if not text:
            continue
        # A small moon's title can land on something else entirely: keep only moon articles.
        if title in moon_titles and not re.search(r"\b(moon|satellite)\b", text[:300], re.I):
            continue
        out[key] = shorten(text)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    write_gzip(OUT, json.dumps({"source": "Wikipedia (CC BY-SA 4.0), opening sentences",
                                "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                                "summaries": out}, ensure_ascii=False, separators=(",", ":")).encode())
    kinds = {k: sum(1 for x in out if x.startswith(k)) for k in ("body:", "moon:", "mission:")}
    print(f"wrote {len(out)} summaries {kinds} → {OUT.relative_to(ROOT)} ({OUT.stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
