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
statuses = {}
deps = {}
order = []

if os.path.exists(roadmap_path):
    with open(roadmap_path, "r", encoding="utf-8") as f:
        for line in f:
            if not line.strip().startswith("|"):
                continue
            m_id = re.search(r"\|\s*(?:\[(F\d{3})\]|\`(F\d{3})\`)", line)
            if not m_id:
                continue
            spec_id = m_id.group(1) or m_id.group(2)
            cols = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cols) < 6:
                continue
            status_tokens = re.findall(r"`([^`]+)`", cols[-1])
            if not status_tokens:
                continue
            status = status_tokens[-1]
            dep_ids = re.findall(r"F\d{3}", cols[-2])
            statuses[spec_id] = status
            deps[spec_id] = dep_ids
            order.append(spec_id)

active = [f"{sid} ({statuses[sid]})" for sid in order if statuses[sid] in ("approved", "in-progress")]
drafts = [sid for sid in order if statuses[sid] == "draft"]
ready_planned = [
    sid for sid in order
    if statuses[sid] == "planned" and all(statuses.get(d) == "verified" for d in deps.get(sid, []))
]

parts = [
    "Credify SDD workspace active. Check specs/CONSTITUTION.md, specs/adrs/ADR-008-dev-process-and-mechanical-guardrails.md, and specs/ROADMAP.md before implementing features."
]
if active:
    parts.append(f"Active specs: {', '.join(active)}.")
else:
    frontier = []
    if drafts:
        frontier.append(f"draft: {', '.join(drafts[:2])}")
    if ready_planned:
        frontier.append(f"next ready planned: {', '.join(ready_planned[:2])}")
    parts.append(f"No approved/in-progress specs ({'; '.join(frontier) if frontier else 'all milestones complete'}).")

print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": " ".join(parts)}}]}))
PY
