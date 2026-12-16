# Credify Pre-Release Human UAT Checklist

> **Reference:** `F024` (Pillar 3) & `ADR-007` (4-Pillar QA Architecture).
>
> Automated unit, E2E, Playwright a11y, k6 load, and agentic QA suites catch functional regressions. This playbook covers the **human-only visual, physical-device, inbox, and third-party checkout checks** recommended before promoting any release to production.

---

## 0. Pre-UAT Environment Preparation

- [ ] Confirm automated CI (`ci.yml`, `security-devsecops.yml`) and live smoke runs (`pnpm run test:e2e:live`) are green against your target staging deployment (`https://your-credify.example.com`).
- [ ] Run deterministic multi-script demo seeding against your staging environment (never against production without explicit break-glass authorization):
  ```bash
  pnpm --filter @credify/commands run qa:seed -- --org-slug credify-qa-demo
  ```
- [ ] Record the release tag / image digests, tester name, and execution date in the release notes or deployment ticket.

---

## 1. Multi-Script Typography, Layout & Visual Fidelity (4-Script Check)

Open the seeded `credify-qa-demo` organization and download **SVG**, **PNG**, and **PDF** artifacts for all 4 seeded templates:

- [ ] **English (Latin — `NotoSans`):** Crisp borders, aligned recipient name/date/issuer seal, QR code scannable with clean quiet zone, zero clipped text or unintended line wraps.
- [ ] **Georgian (`NotoSansGeorgian`):** Authentic Mkhedruli glyphs render with zero missing tofu boxes (`□`), clean baseline alignment, and balanced spacing across SVG, PNG, and PDF.
- [ ] **Arabic RTL (`NotoSansArabic`):** Right-to-left character shaping and ligatures join properly (no disconnected reversed glyphs), right-aligned text blocks do not collide with seals or QR codes.
- [ ] **CJK (`NotoSansCJK`):** Chinese/Japanese/Korean characters render cleanly without clipping, font fallback jitter, or vertical overflow in PDF print preview.
- [ ] **Baking Verification:** Upload the downloaded PNG and PDF from each script into `/verify` and confirm `VALID` OBv3 signature status with intact recipient and achievement names.

---

## 2. Real Email Inbox Rendering & Deliverability

Issue a test credential to real external mailboxes across all three major clients:

- [ ] **Gmail (Web + Mobile App):** Sender name/domain matches configured white-label sender, SPF/DKIM/DMARC pass (`Show original`), logo image loads cleanly, primary "View Credential" CTA button is clickable and high contrast in both light and dark client modes.
- [ ] **Apple Mail (macOS / iOS):** HTML table layout does not break or clip horizontally; dark mode inversion keeps text legible.
- [ ] **Outlook (Web / Desktop):** CTA button padding, fonts, and fallback background colors remain readable without broken VML/CSS artifacts.
- [ ] **Learner Magic Link Email:** Trigger `/backpack` sign-in magic link and confirm arrival within 60 seconds and single-use sign-in redirect succeeds.

---

## 3. Physical Mobile Device QR Scan, Social Sharing & Native Wallets

Using a real physical **Android** and **iOS** phone:

- [ ] **QR Code Scan:** Point the native phone camera at the QR code on a rendered PDF/PNG credential; confirm it resolves cleanly to `/c/<id>` over HTTPS with instant mobile layout (zero horizontal scroll).
- [ ] **LinkedIn "Add to Profile" Tap:** Tap the LinkedIn share action on `/c/<id>` and confirm credential title, issuer organization, issue date, credential ID, and verification URL pre-populate accurately.
- [ ] **Google Wallet Tap (Android):** Tap "Add to Google Wallet" on an active non-test credential (when Google Wallet env vars are configured); confirm the Google Wallet pass preview renders issuer name, recipient name, achievement title, and scannable QR code cleanly.
- [ ] **Apple Wallet `.pkpass` Download (iOS):** Tap "Add to Apple Wallet" on an active non-test credential (when Apple PassKit env vars are configured); confirm iOS Wallet opens the signed pass sheet without signature errors.
- [ ] **Revoked Credential Experience:** Open the seeded `REVOKED` credential on mobile; confirm a clear non-404 `REVOKED` status banner displays with revocation reason and timestamp (`Law #5`).

---

## 4. White-Label Custom Domain (CNAME) & Branding Check

- [ ] Open a verified custom domain tenant URL in an incognito browser.
- [ ] Confirm TLS certificate is valid (no mixed-content warnings), tenant favicon/logo/brand colors replace default Credify branding where configured, and `/.well-known/did.json` resolves over HTTPS.
- [ ] Confirm `X-Content-Type-Options: nosniff` is present and `X-Powered-By` is absent.

---

## 5. Optional Metered Billing & Stripe Checkout UX (`BILLING_ENABLED=true`)

Only applicable if you enable optional metered billing (`BILLING_ENABLED=true` with `BILLING_PLANS_JSON` or `BILLING_PLANS_FILE`) — execute strictly in Stripe **Test Mode**:

- [ ] Visit `/billing` as `OWNER`, confirm plan cards render from the configured runtime catalog, start an upgrade checkout session with a Stripe test card (`4242...`), and verify redirect back to `/billing` updates the organization tier and quota bar via webhook processing.
- [ ] Open the Stripe Customer Portal and confirm return URL lands cleanly back on `/billing`.
- [ ] Confirm zero billing/paywall regressions exist when `BILLING_ENABLED=false` (default self-host parity).

---

## 6. Governance, Async Jobs & Operational Sign-Off

- [ ] Visit `/jobs`: inspect the seeded completed batch, partial-failure batch, and step timeline events; verify mobile readability and CSV error download (if partial failures exist).
- [ ] Visit `/audit-logs` as `OWNER`: filter by action type, export CSV, and verify an audit entry exists for recent credential issuance and role changes.
- [ ] Confirm zero unexpected errors in structured application logs, Sentry, or Prometheus dashboards during the entire UAT session.
- [ ] **Final Release Approval:** All sections above checked with zero open `P0`/`P1` issues.
