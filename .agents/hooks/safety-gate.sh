#!/usr/bin/python3
import json
import re
import sys

try:
    payload = json.load(sys.stdin)
except Exception:
    print(json.dumps({"decision": "allow"}))
    sys.exit(0)

args = payload.get("toolCall", {}).get("args", {})
cmd = str(args.get("CommandLine") or args.get("command") or "")

destructive_patterns = [
    (r"\bprisma\s+migrate\s+reset\b", "Prisma migrate reset destroys database data."),
    (r"\bprisma\s+db\s+push\b", "Prisma db push is forbidden by CONSTITUTION.md Law #4; create a named migration instead."),
    (r"\bDROP\s+(DATABASE|SCHEMA|TABLE)\b", "SQL DROP statement causes irreversible data loss."),
    (r"\bTRUNCATE\s+(?:TABLE\s+)?[a-zA-Z0-9_\"'.]+\b", "SQL TRUNCATE causes irreversible data loss."),
    (r"\bredis-cli\b.*\b(FLUSHALL|FLUSHDB)\b", "Redis FLUSHALL/FLUSHDB clears cached/rate-limit data."),
    (r"\bgit\s+push\s+.*(--force|-f|--force-with-lease)\b", "Force-pushing can rewrite remote Git history."),
    (r"\bgit\s+reset\s+--hard\b", "git reset --hard permanently discards uncommitted changes."),
    (r"\bgit\s+clean\s+-[a-zA-Z]*f", "git clean -f permanently deletes untracked files."),
    (r"\bgit\s+checkout\s+--\s+\.", "git checkout -- . discards all local working tree changes."),
    (r"\bdocker\s+compose\b.*\bdown\b.*(?:\s-v\b|--volumes\b)", "docker compose down -v deletes persistent Postgres/Redis volumes."),
    (
        r"\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)[a-zA-Z]*\s+(?:/(?:\s|$|\S)|~(?:/|\s|$)|\.\.(?:/|\s|$))",
        "Recursive force-delete targeting root, home, or parent directory.",
    ),
]

for pattern, reason in destructive_patterns:
    if re.search(pattern, cmd, re.IGNORECASE):
        print(json.dumps({"decision": "force_ask", "reason": reason}))
        sys.exit(0)

print(json.dumps({"decision": "allow"}))
