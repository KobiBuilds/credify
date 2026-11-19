---
id: ADR-003
title: Zero-Chromium Vector Rendering + Figma/SVG Import + Lightweight Browser Overlay
status: accepted
date: 2026-11-19
---

# ADR-003 — Zero-Chromium Rendering & Template Authoring

## Context
Market research across Certifier, Accredible, and Sertifier identified two recurring UX/ops failures: (1) heavy headless Chromium PDF rendering bottlenecks under graduation burst loads and (2) clunky browser WYSIWYG editors that clip long international names and lack RTL/CJK typography controls. Conversely, non-technical L&D teams still need visual placement without writing React code.

## Decision
- **Rendering Engine:** Zero headless browsers in production. Use **`satori` + `@resvg/resvg-js` + `pdf-lib` + `qrcode`** with bundled Noto OpenType fonts (Latin, Cyrillic, Georgian, Arabic RTL, CJK) and `<AutoShrinkText>` bounding-box fitting.
- **Authoring UX:** Support **Figma/SVG import** + a **lightweight browser field-placement overlay** (drag/resize merge tags, QR slot, and auto-shrink bounding boxes on top of uploaded SVG/PNG) alongside **`@credify/react-certificate`** JSX templates.

## Alternatives Considered
- **Headless Puppeteer/Playwright:** Rejected due to high RAM usage, burst timeouts, and container bloat.
- **Polotno / heavy Canva clone:** Rejected due to proprietary commercial licensing friction for self-hosters and high maintenance cost.

## Consequences
- Rendering runs in `<30ms` per credential on lightweight Node workers with predictable memory.
- All user-uploaded SVGs must pass strict sanitization before storage or browser rendering.
