# Security Policy

## Scope

This security policy applies to:

- The core repository at `https://github.com/KobiBuilds/credify`
- Official container images published under `ghcr.io/kobibuilds/credify*`
- Official MIT-licensed public packages under `@credify/*`
- Managed Credify Cloud infrastructure and public endpoints

## Supported Versions

Only the latest release on `main` and the latest tagged container release receive active security patches.

## What Is In Scope

- Authentication, session, OIDC/SSO, or multi-tenant isolation bypasses
- Cryptographic signing key leaks, signature forgery, or Open Badges 3.0 / `did:web` verification bypasses
- Path traversal, SSRF, XSS (including SVG sanitization bypasses), or secret exposure
- Insecure defaults shipped in repository configuration

Self-hosted operator misconfigurations (weak user-chosen `JWT_SECRET`, unencrypted HTTP exposure without TLS, or publicly exposed internal ports) are outside scope.

## Reporting a Vulnerability

**Please do NOT open a public GitHub issue for security vulnerabilities.**

Report vulnerabilities privately via [GitHub Security Advisories (Private Vulnerability Reporting)](https://github.com/KobiBuilds/credify/security/advisories/new) or contact the maintainers directly at `security@kobibuilds.dev`.

Include:
1. A clear description of the vulnerability and affected files/endpoints.
2. Step-by-step reproduction instructions or a minimal proof of concept.
3. Assessment of potential confidentiality, integrity, or tenant-isolation impact.

## Coordinated Disclosure

- **Initial acknowledgment:** within 72 hours
- **Triage & confirmation:** within 7 days
- **Fix & advisory publication:** coordinated privately until a patched release is published.
