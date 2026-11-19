---
name: obv3-conformance
description: >-
  Verifies 1EdTech Open Badges 3.0 and W3C Verifiable Credential conformance,
  offline JSON-LD contexts, Ed25519 did:web signatures, Bitstring Status List
  revocation, and PNG/SVG/PDF metadata baking. Use when touching cryptographic
  signing, verification, DID documents, or baking services.
---

# Open Badges 3.0 & W3C VC Conformance Workflow

1. **Offline Contexts Check:** Confirm all JSON-LD contexts (`credentials/v2`, OBv3 `context-3.0.3.json`, `extensions.json`, `did/v1`, `multikey/v1`, `data-integrity`) load cleanly in-memory without outbound HTTP calls during signing/verification.
2. **DID & Key Custody Check:**
   - Verify `did:web` resolution serves valid `/.well-known/did.json` verification methods.
   - Verify private keys are encrypted at rest via `EncryptionService` and never logged or exposed in API DTOs.
3. **Revocation Check:** Verify revoking a credential flips its Bitstring Status List bit and returns `"REVOKED"` on verification — never `404` (`deletedAt` remains `null`).
4. **Automated Round-Trip Tests:**
   - Run `pnpm --filter @credify/server test` covering signing, tamper detection, PNG `iTXt` baking/extraction, SVG `<openbadges:credential>` baking/extraction, and PDF attachment baking/extraction.
5. **Optional External Validator (1EdTech Inspector):**
   When testing a live signed assertion JSON/SVG/PNG artifact against the official 1EdTech inspector, run:
   ```bash
   python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py <path-to-credential-json-or-badge>
   ```
