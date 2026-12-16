---
id: ADR-004
title: Multi-Standard Credential Envelope, did:web & Decoupled Bitstring Revocation
status: accepted
date: 2026-11-19
---

# ADR-004 — Multi-Standard Credential Envelope, `did:web` & Decoupled Revocation

## Context
Credify targets Open Badges 3.0 first while remaining extensible to other digital credentials (CLR v2, W3C VC-JWT/SD-JWT, EU EUDI/EBSI). Rather than deriving a single `did:key` from a shared fallback secret or coupling revocation to soft-deletes (`deletedAt`, which hides revoked credentials as `404` instead of `"REVOKED"`), Credify requires per-organization `did:web` keys and decoupled status tracking.

## Decision
- Store a **standard-agnostic credential envelope** (`standardType`, `signedPayloadJson`, `proofSummaryJson`, `status`, `statusListId`, `statusListIndex`) driven by a pluggable `CredentialStandardManager`, starting with `OpenBadgesV3Provider`.
- Generate per-organization Ed25519 keypairs (`OrganizationKey`), encrypted via `EncryptionService`, published at `/.well-known/did.json` (`did:web`) with BYOK support.
- Implement W3C **Bitstring Status List** for privacy-preserving, cacheable revocation and **strictly decouple `status: REVOKED` from `deletedAt`**.

## Alternatives Considered
- **Hardcoded OBv3-only tables:** Rejected because supporting future VC formats would require breaking migrations.
- **Vendor-tethered DB-only verification:** Rejected; fails Wedge #1 and #3 portability requirements.

## Consequences
- Revoked credentials always verify accurately with `"REVOKED"` state.
- Credentials signed with `did:web` on an issuer's custom domain remain verifiable even if the issuer migrates between managed and self-hosted deployments.
