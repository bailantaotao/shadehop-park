"""Copy the admin page's edits (D1 table admin_overrides) into data/admin_overrides.json, so the
next `python -m sitegen.build_site` bakes them into park pages, JSON-LD, llms.txt and the API.

    python -m sitegen.pull_admin

Uses the local wrangler login (same as deploying). Only the public facts are kept: no internal
note, no admin e-mail. The live site already shows edits without this (via /api/reports)."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "admin_overrides.json"
DB = "shadehop-reports"
WRANGLER = "wrangler@4.139.0"
SQL = "SELECT park_id, verdict, equipment, updated_at FROM admin_overrides ORDER BY park_id"


def main() -> None:
    res = subprocess.run(["npx", "--yes", WRANGLER, "d1", "execute", DB, "--remote", "--json", "--command", SQL],
                         capture_output=True, text=True, check=True, cwd=ROOT)
    rows = json.loads(res.stdout)[0]["results"]
    overrides = [{"park_id": r["park_id"], "verdict": r["verdict"],
                  "equipment": None if r["equipment"] is None else json.loads(r["equipment"]),
                  "updated_at": r["updated_at"]} for r in rows]
    OUT.write_text(json.dumps({"source": "admin page (/admin/)", "overrides": overrides}, ensure_ascii=False, indent=1) + "\n")
    print(f"{len(overrides)} admin edits -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
