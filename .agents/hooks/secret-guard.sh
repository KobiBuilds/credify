#!/usr/bin/python3
import json
import os
import re
import sys

try:
    payload = json.load(sys.stdin)
except Exception:
    print("{}")
    sys.exit(0)

args = payload.get("toolCall", {}).get("args", {})
target_path = args.get("Path") or ""

content_to_scan = ""
if target_path and os.path.isfile(target_path):
    try:
        with open(target_path, "r", encoding="utf-8", errors="ignore") as f:
            content_to_scan = f.read()
    except Exception:
        content_to_scan = ""
else:
    content_to_scan = "\n".join(
        str(args.get(k) or "") for k in ("Content", "Replacement")
    )

secret_patterns = [
    ("Stripe live secret key", r"sk_live_[A-Za-z0-9]{16,}"),
    ("Stripe test secret key", r"sk_test_[A-Za-z0-9]{16,}"),
    ("Resend API key", r"\bre_[A-Za-z0-9_]{16,}"),
    ("Webhook signing secret", r"\bwhsec_[A-Za-z0-9]{16,}"),
    ("Private key PEM block", r"-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----"),
]

findings = [
    label for label, pat in secret_patterns if re.search(pat, content_to_scan)
]

if findings:
    sys.stderr.write(
        f"[credify-secret-guard] WARNING: Potential secret detected in {target_path or 'payload'}: {', '.join(findings)}\n"
    )

print("{}")
