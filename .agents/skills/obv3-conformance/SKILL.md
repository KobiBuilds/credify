---
name: obv3-conformance
description: >-
  Verifies 1EdTech Open Badges 3.0 and W3C Verifiable Credential conformance,
  offline JSON-LD contexts, Ed25519 did:web signatures, Bitstring Status List
  revocation, and PNG/SVG/PDF metadata baking. Use when touching cryptographic
  signing, verification, DID documents, or baking services.
---

# Open Badges 3.0 & W3C VC Conformance Workflow

1. **Offline Contexts & Safe-Mode Check:** Confirm all bundled JSON-LD contexts (`credentials/v2`, OBv3 `context-3.0.3.json`, `extensions.json`, `did/v1`, `multikey/v1`, `data-integrity`) load strictly offline and RDFC-1.0 canonicalization runs with JSON-LD `safe: true`.
2. **DID & Key Custody Check:**
   - Verify `did:web` resolution serves valid `/.well-known/did.json` verification methods.
   - Verify private keys are encrypted at rest via `EncryptionService` and never logged or exposed in API DTOs.
3. **Revocation Check:** Verify revoking a credential flips its Bitstring Status List bit and returns `"REVOKED"` on verification — never `404` (`deletedAt` remains `null`).
4. **Automated Round-Trip & Schema Conformance Tests:**
   - Run `pnpm --filter @credify/server test` covering signing, `Ajv2019` official Draft 2019-09 schema validation, `OB-IMPL-30 §9` test vector reproduction, tamper detection, PNG `"openbadgecredential"` `iTXt` baking/extraction, SVG `<openbadges:credential><![CDATA[...]]></openbadges:credential>` baking/extraction (`https://purl.imsglobal.org/ob/v3p0`), and PDF attachment baking/extraction.
   - Run `node scripts/check-obv3-upstream-drift.mjs` to verify upstream W3C / 1EdTech contexts, schemas, and OB 3.0 specification version alignment.
5. **External 1EdTech Official Validator (`https://vc.1ed.tech/`):**
   Validate a local JSON-LD/PNG/SVG file, public URI, or complete 4-target credential bundle against `https://vc.1ed.tech/` (`OB30Inspector` or `TrustedCredentials10Inspector`):
   ```bash
   python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py --file <path-to-credential-json-or-badge>
   python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py --uri "https://dev-api.opencredify.com/api/public/credentials/<id>"
   python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py --bundle "https://dev-api.opencredify.com/api/public/credentials/<id>"
   ```
