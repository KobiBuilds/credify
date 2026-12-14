#!/usr/bin/env python3
"""
1EdTech Official Open Badges 3.0 Validator CLI (https://vc.1ed.tech/) — F025 §4.6.

Exit codes:
  0: All validated targets achieved summary.outcome == "VALID" (0 fatals, 0 errors, 0 warnings, 0 exceptions)
  1: One or more targets reported WARNING, ERROR, FATAL, or EXCEPTION (or bad input)
  2: Upstream validator network / HTTP 5xx outage
"""

import argparse
import http.cookiejar
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_BASE_URL = "https://vc.1ed.tech"
DEFAULT_VALIDATOR_ID = "OB30Inspector"
REQUEST_TIMEOUT_SECONDS = 30


class UpstreamValidatorUnavailableError(Exception):
    pass


def guess_content_type(filename: str) -> str:
    lower = filename.lower()
    if lower.endswith(".svg"):
        return "image/svg+xml"
    if lower.endswith(".png"):
        return "image/png"
    if lower.endswith(".pdf"):
        return "application/pdf"
    return "application/json"


def build_multipart_form(fields: list[tuple[str, str]], files: list[tuple[str, str, str, bytes]]) -> tuple[bytes, str]:
    boundary = "----CredifyOBv3Boundary7MA4YWxkTrZu0gW"
    parts: list[bytes] = []
    for name, value in fields:
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode("utf-8")
        )
    for field_name, filename, content_type, data in files:
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
                f"Content-Type: {content_type}\r\n\r\n"
            ).encode("utf-8")
            + data
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def open_url(opener: urllib.request.OpenerDirector, req: urllib.request.Request) -> bytes:
    try:
        with opener.open(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
            return resp.read()
    except urllib.error.HTTPError as err:
        if err.code >= 500:
            raise UpstreamValidatorUnavailableError(f"Validator HTTP {err.code} on {req.full_url}") from err
        body_preview = ""
        try:
            body_preview = err.read().decode("utf-8", errors="replace")[:500]
        except Exception:
            pass
        raise RuntimeError(f"HTTP {err.code} on {req.full_url}: {body_preview}") from err
    except (urllib.error.URLError, TimeoutError, OSError) as err:
        raise UpstreamValidatorUnavailableError(f"Network error contacting {req.full_url}: {err}") from err


def extract_upload_id(html: str) -> str:
    match = re.search(r'"uploadId"\s*:\s*"([^"]+)"', html)
    if not match:
        match = re.search(r"uploadId=([A-Za-z0-9._-]+)", html)
    if not match:
        raise RuntimeError(f"Could not locate uploadId in validator response: {html[:500]}")
    return match.group(1)


def query_validation_report(
    opener: urllib.request.OpenerDirector,
    base_url: str,
    validator_id: str,
    upload_id: str,
) -> dict:
    validate_url = (
        f"{base_url}/api/validate?validatorId={urllib.parse.quote(validator_id, safe='')}"
        f"&uploadId={urllib.parse.quote(upload_id, safe='')}"
    )
    req = urllib.request.Request(validate_url, headers={"Accept": "application/json"})
    raw = open_url(opener, req).decode("utf-8")
    return json.loads(raw)


def validate_file_bytes(
    base_url: str,
    validator_id: str,
    filename: str,
    content_type: str,
    content: bytes,
) -> dict:
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    body, ct_header = build_multipart_form(
        fields=[("validatorId", validator_id)],
        files=[("file", filename, content_type, content)],
    )
    req = urllib.request.Request(
        f"{base_url}/upload",
        data=body,
        headers={"Content-Type": ct_header, "User-Agent": "credify-obv3-cli/1.0"},
        method="POST",
    )
    html = open_url(opener, req).decode("utf-8", errors="replace")
    upload_id = extract_upload_id(html)
    return query_validation_report(opener, base_url, validator_id, upload_id)


def validate_uri(base_url: str, validator_id: str, uri: str) -> dict:
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    body, ct_header = build_multipart_form(
        fields=[("uri", uri), ("validatorId", validator_id)],
        files=[],
    )
    req = urllib.request.Request(
        f"{base_url}/uploaduri",
        data=body,
        headers={"Content-Type": ct_header, "User-Agent": "credify-obv3-cli/1.0"},
        method="POST",
    )
    html = open_url(opener, req).decode("utf-8", errors="replace")
    upload_id = extract_upload_id(html)
    return query_validation_report(opener, base_url, validator_id, upload_id)


def is_report_strictly_valid(report: dict) -> bool:
    summary = report.get("summary") or {}
    return (
        summary.get("outcome") == "VALID"
        and int(summary.get("fatals", 0) or 0) == 0
        and int(summary.get("errors", 0) or 0) == 0
        and int(summary.get("warnings", 0) or 0) == 0
        and int(summary.get("exceptions", 0) or 0) == 0
    )


def print_report(label: str, report: dict, report_dir: str | None, slug: str) -> bool:
    summary = report.get("summary") or {}
    outcome = summary.get("outcome", "UNKNOWN")
    total_run = summary.get("totalRun", len(report.get("results") or []))
    fatals = int(summary.get("fatals", 0) or 0)
    errors = int(summary.get("errors", 0) or 0)
    warnings = int(summary.get("warnings", 0) or 0)
    exceptions = int(summary.get("exceptions", 0) or 0)
    not_run = int(summary.get("notRun", 0) or 0)

    print("\n" + "=" * 68)
    print(f"  1EDTECH OFFICIAL VALIDATION REPORT ({label})")
    print("=" * 68)
    print(f"OUTCOME:    {outcome}")
    print(f"TOTAL RUN:  {total_run} | FATALS: {fatals} | ERRORS: {errors} | WARNINGS: {warnings} | EXCEPTIONS: {exceptions} | NOT RUN: {not_run}")
    print("-" * 68)

    for probe in report.get("results") or []:
        p_name = probe.get("name", "unknown")
        p_outcome = probe.get("outcome", "OK")
        has_issue = bool(
            probe.get("fatal") or probe.get("error") or probe.get("warning") or probe.get("exception")
        ) or p_outcome not in ("OK", "VALID", "PASS", "NOT_RUN")
        tag = "ISSUE" if has_issue else "PASS "
        print(f"  [{tag}] {p_name}: {p_outcome}")
        for msg in probe.get("messages") or []:
            print(f"          -> {msg}")
    print("=" * 68)

    target_dir = report_dir or os.environ.get("CREDIFY_OBV3_REPORT_DIR") or tempfile.gettempdir()
    os.makedirs(target_dir, exist_ok=True)
    safe_slug = re.sub(r"[^A-Za-z0-9._-]+", "-", slug).strip("-") or "report"
    report_path = os.path.join(target_dir, f"1edtech-validation-report-{safe_slug}.json")
    with open(report_path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
    print(f"Full JSON report written to: {report_path}")

    return is_report_strictly_valid(report)


def fetch_resource(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "credify-obv3-cli/1.0"})
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
        return resp.read()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Validate OB 3.0 JSON-LD, URIs, and baked PNG/SVG files against https://vc.1ed.tech/"
    )
    parser.add_argument("positional_file", nargs="?", help="Path to local JSON-LD, PNG, or SVG file")
    parser.add_argument("--file", dest="file_path", help="Path to local JSON-LD, PNG, or SVG file")
    parser.add_argument("--uri", dest="uri", help="Public credential URI to submit via /uploaduri")
    parser.add_argument(
        "--bundle",
        dest="bundle_url",
        help="Public Credify credential API URL (validates JSON-LD file, API URI, Baked PNG, and Baked SVG)",
    )
    parser.add_argument(
        "--validator",
        default=DEFAULT_VALIDATOR_ID,
        help=f"1EdTech validatorId (default: {DEFAULT_VALIDATOR_ID}; e.g. TrustedCredentials10Inspector)",
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("OBV3_VALIDATOR_BASE_URL", DEFAULT_BASE_URL),
        help=f"Validator base URL (default: {DEFAULT_BASE_URL})",
    )
    parser.add_argument("--report-dir", dest="report_dir", help="Directory to write JSON report(s)")
    args = parser.parse_args()

    base_url = args.base_url.rstrip("/")
    validator_id = args.validator
    file_path = args.file_path or args.positional_file

    modes = sum(bool(x) for x in [file_path, args.uri, args.bundle_url])
    if modes != 1:
        parser.error("Specify exactly one of --file (or positional path), --uri, or --bundle.")

    try:
        all_valid = True
        if file_path:
            if not os.path.isfile(file_path):
                print(f"Error: Credential file not found: {file_path}", file=sys.stderr)
                sys.exit(1)
            filename = os.path.basename(file_path)
            with open(file_path, "rb") as fh:
                content = fh.read()
            print(f"Validating file {file_path} via {base_url} ({validator_id})...")
            report = validate_file_bytes(base_url, validator_id, filename, guess_content_type(filename), content)
            all_valid = print_report(f"FILE: {filename}", report, args.report_dir, os.path.splitext(filename)[0])

        elif args.uri:
            print(f"Validating URI {args.uri} via {base_url} ({validator_id})...")
            report = validate_uri(base_url, validator_id, args.uri)
            all_valid = print_report(f"URI: {args.uri}", report, args.report_dir, "uri")

        elif args.bundle_url:
            cred_url = args.bundle_url.rstrip("/")
            print(f"Validating 4-target bundle for {cred_url} via {base_url} ({validator_id})...")

            jsonld_bytes = fetch_resource(f"{cred_url}?format=jsonld&download=1")
            png_bytes = fetch_resource(f"{cred_url}/download?format=png")
            svg_bytes = fetch_resource(f"{cred_url}/download?format=svg")

            targets = [
                ("JSON-LD File", "bundle-jsonld", lambda: validate_file_bytes(base_url, validator_id, "credential.json", "application/json", jsonld_bytes)),
                ("API URI", "bundle-uri", lambda: validate_uri(base_url, validator_id, cred_url)),
                ("Baked PNG", "bundle-png", lambda: validate_file_bytes(base_url, validator_id, "badge.png", "image/png", png_bytes)),
                ("Baked SVG", "bundle-svg", lambda: validate_file_bytes(base_url, validator_id, "badge.svg", "image/svg+xml", svg_bytes)),
            ]

            for label, slug, runner in targets:
                report = runner()
                ok = print_report(label, report, args.report_dir, slug)
                all_valid = all_valid and ok

        if not all_valid:
            print("\n[FAIL] One or more targets did not achieve strictly VALID outcome.", file=sys.stderr)
            sys.exit(1)

        print(f"\n[SUCCESS] All target(s) are 100% VALID according to {base_url} ({validator_id})!")
        sys.exit(0)
    except UpstreamValidatorUnavailableError as err:
        print(f"\n[UNAVAILABLE] Upstream validator error: {err}", file=sys.stderr)
        sys.exit(2)
    except Exception as err:
        print(f"\n[ERROR] Validation execution failed: {err}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
