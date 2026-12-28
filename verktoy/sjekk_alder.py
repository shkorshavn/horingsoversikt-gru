"""Feiler når en kilde ikke er hentet på en stund, slik at GitHub varsler på e-post.

Bruk:
    python verktoy/sjekk_alder.py data/kilder/regjeringen-no.json --maks-dager 6
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path


def for_gammel(sist_ok: str | None, naa: datetime, maks_dager: int) -> bool:
    """Om siste vellykkede henting mangler eller er eldre enn `maks_dager`."""
    return not sist_ok or naa - datetime.fromisoformat(sist_ok) > timedelta(days=maks_dager)


def main(argv: list[str] | None = None) -> int:
    """Kommandolinje. Gir utgangskode 1 når kilden er for gammel."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("fil", type=Path)
    parser.add_argument("--maks-dager", type=int, default=6)
    args = parser.parse_args(argv)
    data = json.loads(args.fil.read_text(encoding="utf-8"))
    if for_gammel(data.get("sist_ok"), datetime.now(UTC), args.maks_dager):
        print(f"::error::{data['kilde']} er ikke hentet siden {data.get('sist_ok')}")
        return 1
    print(f"{data['kilde']} ble sist hentet {data['sist_ok']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
