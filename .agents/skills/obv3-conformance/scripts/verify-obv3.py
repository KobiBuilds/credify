import http.cookiejar
import json
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request

REQUEST_TIMEOUT_SECONDS = 30


def main():
    default_filename = "cred-live-cloud-architect-2026.json"
    if len(sys.argv) > 1:
        credential_path = sys.argv[1]
    else:
        script_dir = os.path.dirname(os.path.abspath(__file__))
        repo_root = os.path.abspath(os.path.join(script_dir, "..", "..", "..", ".."))
        candidates = [
            os.path.join(repo_root, "uploads", "public", "credentials", default_filename),
            os.path.join(repo_root, "uploads", "credentials", default_filename),
            os.path.join("uploads", "public", "credentials", default_filename),
            os.path.join("uploads", "credentials", default_filename),
        ]
        credential_path = next((c for c in candidates if os.path.exists(c)), candidates[0])

    if not os.path.isfile(credential_path):
        print(f"Error: Credential file not found: {credential_path}", file=sys.stderr)
        sys.exit(1)

    print("=== Validating Credential with 1EdTech / verifybadge.org ===")
    print(f"File: {credential_path}")

    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

    with open(credential_path, "rb") as f:
        content = f.read()

    boundary = "----CredifyOBv3Boundary7MA4YWxkTrZu0gW"
    filename = os.path.basename(credential_path)
    lower_name = filename.lower()
    content_type = "application/json"
    if lower_name.endswith(".svg"):
        content_type = "image/svg+xml"
    elif lower_name.endswith(".png"):
        content_type = "image/png"
    elif lower_name.endswith(".pdf"):
        content_type = "application/pdf"

    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n"
    ).encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")

    upload_url = "https://verifybadge.org/upload?validatorId=OB30Inspector"
    print(f"Uploading to {upload_url}...")
    req = urllib.request.Request(
        upload_url,
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )

    resp = opener.open(req, timeout=REQUEST_TIMEOUT_SECONDS)
    html = resp.read().decode("utf-8")

    match = re.search(r'"uploadId":\s*"([^"]+)"', html)
    if not match:
        print("Error: Could not find uploadId in HTML response!", file=sys.stderr)
        print(html[:1000], file=sys.stderr)
        sys.exit(1)

    upload_id = match.group(1)
    print(f"Uploaded successfully. Assigned uploadId: {upload_id}")

    validate_url = (
        f"https://verifybadge.org/api/validate?validatorId=OB30Inspector"
        f"&uploadId={urllib.parse.quote(upload_id, safe='')}"
    )
    print(f"Querying validation report from {validate_url}...")

    val_req = urllib.request.Request(validate_url)
    val_resp = opener.open(val_req, timeout=REQUEST_TIMEOUT_SECONDS)
    val_data = json.loads(val_resp.read().decode("utf-8"))

    summary = val_data.get("summary", {})
    outcome = summary.get("outcome")

    print("\n" + "=" * 60)
    print("           1EDTECH OFFICIAL ONLINE VALIDATION REPORT")
    print("=" * 60)
    print(f"OUTCOME:      {outcome}")
    print(f"TOTAL FATALS: {summary.get('fatals', 0)}")
    print(f"TOTAL ERRORS: {summary.get('errors', 0)}")
    print(f"WARNINGS:     {summary.get('warnings', 0)}")
    print(f"PROBES RUN:   {len(val_data.get('results', []))}")
    print("-" * 60)

    for r in val_data.get("results", []):
        r_name = r.get("name")
        r_outcome = r.get("outcome", "OK")
        is_pass = not r.get("fatal") and not r.get("error") and not r.get("warning")
        status_str = "PASS" if is_pass else "WARN/ERR"
        print(f"  [{status_str}] {r_name}: {r_outcome}")
        if r.get("messages"):
            for m in r.get("messages"):
                print(f"       -> {m}")

    print("=" * 60)

    report_dir = os.environ.get("CREDIFY_OBV3_REPORT_DIR") or tempfile.gettempdir()
    os.makedirs(report_dir, exist_ok=True)
    report_path = os.path.join(report_dir, f"1edtech-validation-report-{os.path.splitext(filename)[0]}.json")
    with open(report_path, "w", encoding="utf-8") as out:
        json.dump(val_data, out, indent=2)
    print(f"Full JSON report written to: {report_path}")

    if outcome != "VALID":
        print(f"\n[FAIL] Validation did not achieve VALID outcome (outcome: {outcome})", file=sys.stderr)
        sys.exit(1)

    print("\n[SUCCESS] Credential is 100% VALID according to 1EdTech OB30Inspector!")


if __name__ == "__main__":
    main()
