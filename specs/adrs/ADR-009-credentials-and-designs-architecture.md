---
id: ADR-009
title: Separation of Visual Designs (Certificate & Badge) from Semantic Credentials (OB 3.0 Achievements)
status: accepted
date: 2026-12-22
---

# ADR-009 — Separation of Visual Designs from Semantic Credentials (`Achievements`)

## Context

`F007` introduced a single `CredentialTemplate` model that combined two distinct responsibilities:

1. **Semantic OB 3.0 Achievement metadata** (`defaultAchievementName`, `defaultAchievementDescription`, `defaultCriteriaNarrative`, `achievementType`, `achievementMetadataJson`, `attachedEndorsementsJson`, `defaultCryptosuite`, and the canonical `/api/public/achievements/:id` URI).
2. **A single visual canvas layout** (`format`: `CERTIFICATE_A4_LANDSCAPE | CERTIFICATE_LETTER_LANDSCAPE | BADGE_SQUARE | CUSTOM_SVG | CUSTOM_PNG`, `widthPx`, `heightPx`, `backgroundStorageKey`, `elementsJson`).

As Credify matured through `F029` (with zero production external tenants yet deployed), five structural limitations became evident:

1. **Format/Source Conflation:** Uploading a custom SVG or PNG overwrote `TemplateFormat` to `CUSTOM_SVG`/`CUSTOM_PNG`, erasing whether the design was a Certificate or a Digital Badge.
2. **Single-Artifact Lock-In:** Every `IssuedCredential` rendered `certificate.pdf`, `badge.png`, and `badge.svg` from the exact same canvas. Issuers could not attach both a printable Certificate and a transparent shareable Badge to a single credential without issuing two separate credentials (doubling emails, verification URLs, OB 3.0 assertions, and billing quota).
3. **Badges Treated as Mini-Certificates:** The Satori renderer hardcoded an opaque `#f8fafc` root canvas, `@credify/react-certificate` required at least one overlay element, `defaultBadgeImageKey` remained unwired (`null`), and the recipient portal displayed `"PDF Certificate"` download buttons even for square badges.
4. **No Visual Reuse Across Courses:** Sharing one corporate certificate layout across 20 distinct achievements required duplicating templates or overriding achievement metadata on every issuance call.
5. **Cold-Start UX Friction:** First-time issuers started from a plain double-border rectangle and faced a studio screen mixing visual field placement with deep OB 3.0 competency/endorsement JSON configuration.

## Decision

1. **Decouple Visual `DesignTemplate` from Semantic `Achievement` (presented as "Credentials + Designs" in the Issuer UI):**
   - **`DesignTemplate` (`design_templates`):** Purely visual, reusable across achievements, with an explicit orthogonal `kind: CERTIFICATE | BADGE`, canvas `preset` (`A4_LANDSCAPE`, `A4_PORTRAIT`, `LETTER_LANDSCAPE`, `LETTER_PORTRAIT`, `BADGE_SQUARE`, `CUSTOM`), explicit `transparentBg` flag (`true` by default for `BADGE`), optional built-in `starterKey`, selective brand auto-tinting (`tintMode: ORG_BRAND | CUSTOM | ORIGINAL`, `accentColorHex`), and overlay elements (`text | qr | image | logo`, allowing `0` elements for artwork-first badges).
   - **`Achievement` (`achievements` — displayed as "Credentials" in the Dashboard UI):** Owns the canonical OB 3.0 Achievement definition (`/api/public/achievements/:id`), skills/alignments, credits, result scales, third-party endorsements, default cryptosuite, optional default validity (`defaultExpiresInDays`), optional email copy overrides (`emailSubjectTemplate`, `emailIntroText`), and links zero, one, or both visual deliverables (`certificateDesignId?` validated as `CERTIFICATE`, `badgeDesignId?` validated as `BADGE`).
   - **UI vs. REST API Naming:** Dashboard navigation presents **Credentials** (`/credentials` — definitions), **Designs** (`/designs` — Certificates & Badges + Starter Gallery), and **Issued** (`/issued` — global recipient ledger), while the REST API keeps `/v1/designs`, `/v1/achievements`, and `/v1/credentials` so `/v1/credentials` continues to manage issued recipient credentials and `/api/public/achievements/:id` remains native OB 3.0.
2. **Dual-Artifact Zero-Chromium Rendering & Curated Starter Gallery:**
   - Bundle 8 text-free, studio-crafted starter templates (4 Certificates + 4 transparent-background RGBA Digital Badges) under `libraries/server/src/assets/starters/`, dynamically auto-tinted via a deterministic pure-Node hue-targeted PNG recolorer (`StarterAssetService`, zero headless browser / zero native binary bloat, Law #6) and supporting dynamic `{{issuer_logo}}` (`type: "logo"`) placement.
   - `IssuedCredential` stores distinct artifact keys (`certificatePdfKey`, `certificatePngKey`, `certificateSvgKey`, `badgePngKey`, `badgeSvgKey`, `ogImageKey`), renders only configured deliverables (with a clean default certificate fallback for headless ad-hoc issuance with neither design specified), automatically injects the public badge emblem URL into OB 3.0 `achievement.image`, and counts a paired Certificate + Badge issuance as **1 issued credential**.
   - Version Temporal render and issuance workflows (`renderAndBakeCredentialV2`, `issueCredentialWorkflowV2`, `reRenderCredentialWorkflowV2`, `issueBatchWorkflowV5`) per `CONSTITUTION.md` Law #7 while keeping prior workflow files immutable.
3. **Preserve Headless Ad-Hoc Issuance & Billing Catalog Compatibility:**
   - `POST /v1/credentials` continues to support headless issuance without a pre-created `Achievement` (accepting inline `achievementName`/`achievementDescription` plus optional ad-hoc `certificateDesignId` and/or `badgeDesignId`).
   - Retain `Organization.active_templates_count` and the `"templates"` billing plan limit key (now tracking active `DesignTemplate` count) so existing billing plan catalog schemas remain unchanged. Dropping `template_id`, `pdf_key`, `png_key`, and `svg_key` is a coordinated pre-launch breaking migration; operators maintaining external read-only SQL views over those columns must drop and recreate those views around `prisma migrate deploy`.

## Alternatives Considered

- **Patch `CredentialTemplate` with a `kind` column + wire `defaultBadgeImageKey`:** Minimizes immediate diff size, but permanently preserves 1-to-1 coupling between visual layouts and OB 3.0 Achievements, prevents sharing one certificate layout across courses, and limits companion badges to static un-templated images. Rejected while pre-launch breaking changes are still free.
- **Add 5+ visual template types (Email, Wallet Pass, Transcript, ID Card) to `DesignTemplate`:** Mixes vector canvas rendering with HTML email delivery and mobile pass schemas, bloating the studio UI. Deferred: email customization lives as lightweight fields on `Achievement`, wallet passes auto-pull the badge emblem, and `DesignKind` remains cleanly extensible for future `CARD` / `TRANSCRIPT` types.

## Consequences

- Issuers can create a Certificate, a transparent Digital Badge, or a paired **Certificate + Badge** under one single OB 3.0 credential, one verification URL, one email, and one revocation switch.
- First-time users get a curated 8-template starter gallery auto-tinted with their organization's brand color and logo in under 60 seconds, with inline design selection inside Credential creation (zero dead ends).
- All downstream consumers (Batch Studio, LMS LTI 1.3 course rules, Analytics, MCP Server, OpenAPI/MIT SDKs, `@credify/react-certificate`, `@credify/cli`, and Recipient Portal `/c/[id]` + Portfolio `/p/[username]`) adopt the clean `Achievement` + `DesignTemplate` contract.
