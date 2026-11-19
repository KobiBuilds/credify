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
    (r"\bprisma\s+db\s+push\s+--force-reset\b", "Prisma force-reset destroys database data."),
    (r"\bDROP\s+(DATABASE|SCHEMA|TABLE)\b", "SQL DROP statement causes irreversible data loss."),
    (r"\bTRUNCATE\s+TABLE\b", "SQL TRUNCATE causes irreversible data loss."),
    (r"\bgit\s+push\s+.*(--force|-f)\b", "Force-pushing can rewrite remote Git history."),
    (r"\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(/|~|\.\.)\b", "Recursive force-delete outside local target."),
]

for pattern, reason in destructive_patterns:
    if re.search(pattern, cmd, re.IGNORECASE):
        print(json.dumps({"decision": "force_ask", "reason": reason}))
        sys.exit(0)

print(json.dumps({"decision": "allow"}))
