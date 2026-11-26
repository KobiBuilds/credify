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
target_path = str(args.get("TargetFile") or args.get("Path") or "")

chunks = []
for key in ("CodeContent", "ReplacementContent", "Content", "Replacement"):
    val = args.get(key)
    if val:
        chunks.append(str(val))

replacement_chunks = args.get("ReplacementChunks")
if isinstance(replacement_chunks, list):
    for chunk in replacement_chunks:
        if isinstance(chunk, dict) and chunk.get("ReplacementContent"):
            chunks.append(str(chunk["ReplacementContent"]))

content_to_scan = "\n".join(chunks)

secret_patterns = [
    ("Stripe live secret key", r"\bsk_live_[A-Za-z0-9]{16,}"),
    ("Stripe test secret key", r"\bsk_test_[A-Za-z0-9]{16,}"),
    ("Resend API key", r"\bre_[A-Za-z0-9]{20,}\b"),
    ("Webhook signing secret", r"\bwhsec_[A-Za-z0-9]{16,}"),
    ("AWS access key ID", r"\bAKIA[0-9A-Z]{16}\b"),
    ("GitHub personal access token", r"\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b"),
    ("Google OAuth client secret", r"\bGOCSPX-[A-Za-z0-9_-]{20,}\b"),
    ("Slack token", r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    ("Private key PEM block", r"-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |)PRIVATE KEY-----"),
]

# Allow editing the secret-guard regex definitions themselves.
if target_path.endswith(".agents/hooks/secret-guard.sh"):
    print(json.dumps({"decision": "allow"}))
    sys.exit(0)

findings = [
    label for label, pat in secret_patterns if re.search(pat, content_to_scan)
]

if findings:
    reason = (
        f"[credify-secret-guard] Blocked potential secret in {target_path or 'payload'} "
        f"(CONSTITUTION.md Law #10): {', '.join(findings)}. Use synthetic placeholders or env vars instead."
    )
    print(json.dumps({"decision": "block", "reason": reason}))
    sys.exit(0)

print(json.dumps({"decision": "allow"}))
