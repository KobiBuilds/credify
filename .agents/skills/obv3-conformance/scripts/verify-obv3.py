import urllib.request
import urllib.parse
import http.cookiejar
import json
import os
import re
import sys

def main():
    default_filename = "cred-live-cloud-architect-2026.json"
    if len(sys.argv) > 1:
        credential_path = sys.argv[1]
    else:
        script_dir = os.path.dirname(os.path.abspath(__file__))
        candidates = [
            os.path.join("public", "uploads", "credentials", default_filename),
            os.path.join("apps", "api", "public", "uploads", "credentials", default_filename),
            os.path.join(script_dir, "..", "public", "uploads", "credentials", default_filename),
        ]
        credential_path = next((c for c in candidates if os.path.exists(c)), candidates[-1])

    print(f"=== Validating Credential with 1EdTech / verifybadge.org ===")
    print(f"File: {credential_path}")

    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

    with open(credential_path, "rb") as f:
        content = f.read()

    boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW"
    filename = credential_path.split("/")[-1]
    content_type = "application/json"
    if filename.endswith(".svg"):
        content_type = "image/svg+xml"
    elif filename.endswith(".png"):
        content_type = "image/png"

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
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"}
    )

    resp = opener.open(req)
    html = resp.read().decode("utf-8")

    match = re.search(r'"uploadId":\s*"([^"]+)"', html)
    if not match:
        print("Error: Could not find uploadId in HTML response!")
        print(html[:1000])
        sys.exit(1)

    upload_id = match.group(1)
    print(f"Uploaded successfully. Assigned uploadId: {upload_id}")

    validate_url = f"https://verifybadge.org/api/validate?validatorId=OB30Inspector&uploadId={upload_id}"
    print(f"Querying validation report from {validate_url}...")

    val_req = urllib.request.Request(validate_url)
    val_resp = opener.open(val_req)
    val_data = json.loads(val_resp.read().decode("utf-8"))

    summary = val_data.get("summary", {})
    outcome = summary.get("outcome")

    print("\n" + "=" * 60)
    print("           1EDTECH OFFICIAL ONLINE VALIDATION REPORT")
    print("=" * 60)
    print(f"OUTCOME:     {outcome}")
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

    report_dir = os.path.dirname(os.path.abspath(credential_path))
    report_path = os.path.join(report_dir, "1edtech-validation-report.json")
    with open(report_path, "w") as out:
        json.dump(val_data, out, indent=2)
    print(f"Full JSON report written to: {report_path}")

    if outcome != "VALID":
        print(f"\n[FAIL] Validation did not achieve VALID outcome (outcome: {outcome})")
        sys.exit(1)
    else:
        print(f"\n[SUCCESS] Credential is 100% VALID according to 1EdTech OB30Inspector!")

if __name__ == "__main__":
    main()
