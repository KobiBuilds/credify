#!/usr/bin/env bash
set -euo pipefail

# Hooks run with cwd set to .agents/, so repo root is one level up.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROADMAP_FILE="$REPO_ROOT/specs/ROADMAP.md"

/usr/bin/python3 - "$ROADMAP_FILE" <<'PY'
import json
import os
import re
import sys

roadmap_path = sys.argv[1]
lines = []
if os.path.exists(roadmap_path):
    with open(roadmap_path, "r", encoding="utf-8") as f:
        for line in f:
            if "| [" in line or "| `F" in line:
                m_id = re.search(r"(F\d{3})", line)
                m_status = re.findall(r"`([^`]+)`", line)
                if m_id and m_status:
                    status = m_status[-1]
                    if status in ("approved", "in-progress"):
                        lines.append(f"{m_id.group(1)} ({status})")

active = ", ".join(lines) if lines else "no active approved/in-progress specs"
msg = (
    "Credify SDD workspace active. Check specs/CONSTITUTION.md and specs/ROADMAP.md "
    f"before implementing features. Active specs: {active}."
)
print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": msg}}]}))
PY
