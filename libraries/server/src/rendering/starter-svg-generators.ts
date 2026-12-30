import type { DesignStarterKey } from "@credify/helpers";

const SAFE_HEX_REGEX = /^#[0-9a-fA-F]{6}$/;

function sanitizeAccent(accentHex: string, fallback: string): string {
  const trimmed = accentHex.trim();
  return SAFE_HEX_REGEX.test(trimmed) ? trimmed.toLowerCase() : fallback.toLowerCase();
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  const r = Math.round(r1 * (1 - t) + r2 * t);
  const g = Math.round(g1 * (1 - t) + g2 * t);
  const b = Math.round(b1 * (1 - t) + b2 * t);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export type ProgrammaticSvgStarterKey = Extract<
  DesignStarterKey,
  | "cert_course_swiss_grid"
  | "cert_course_ribbon_header"
  | "cert_certification_guilloche"
  | "cert_certification_letter_formal"
  | "cert_certification_obsidian_gold"
  | "cert_workshop_geometric_band"
  | "cert_workshop_studio_clean"
  | "cert_webinar_gradient_frame"
  | "cert_webinar_spotlight_dark"
  | "cert_award_laurel_crest"
  | "cert_event_summit_modern"
  | "cert_event_conference_portrait"
  | "badge_course_laurel"
  | "badge_workshop_diamond"
  | "badge_award_starburst"
  | "badge_event_octagon"
>;

/**
 * 16 pure-vector parametric SVG starter generators (12 certificates + 4 transparent badges).
 * Strict safety invariants (F044 §4.3):
 * - Validates accentHex against /^#[0-9a-fA-F]{6}$/
 * - Pure geometric primitives only (zero <text>, zero external URIs, zero <script>/on*)
 * - Deterministic rasterization via @resvg/resvg-js
 */
export const PROGRAMMATIC_STARTER_SVG_GENERATORS: Record<
  ProgrammaticSvgStarterKey,
  (accentHex: string) => string
> = {
  // 1. Course Swiss Grid (A4_LANDSCAPE 1684x1191)
  cert_course_swiss_grid: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#2563eb");
    const soft = mixHex(a, "#ffffff", 0.88);
    const mid = mixHex(a, "#ffffff", 0.6);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<rect width="1684" height="1191" fill="#ffffff"/>`,
      `<rect x="0" y="0" width="76" height="1191" fill="${a}"/>`,
      `<rect x="76" y="0" width="16" height="1191" fill="${mid}"/>`,
      `<rect x="132" y="64" width="1488" height="1063" fill="none" stroke="#e2e8f0" stroke-width="2"/>`,
      `<line x1="132" y1="212" x2="1620" y2="212" stroke="${soft}" stroke-width="3"/>`,
      `<line x1="132" y1="952" x2="1620" y2="952" stroke="#e2e8f0" stroke-width="2"/>`,
      `<rect x="132" y="64" width="220" height="10" fill="${a}"/>`,
      `<circle cx="1556" cy="136" r="34" fill="${soft}" stroke="${a}" stroke-width="3"/>`,
      `<circle cx="1556" cy="136" r="14" fill="${a}"/>`,
      `<rect x="1508" y="1028" width="112" height="12" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 2. Course Ribbon Header (LETTER_LANDSCAPE 1584x1224)
  cert_course_ribbon_header: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#0d9488");
    const dark = mixHex(a, "#0f172a", 0.35);
    const soft = mixHex(a, "#ffffff", 0.9);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1584" height="1224" viewBox="0 0 1584 1224">`,
      `<rect width="1584" height="1224" fill="#f8fafc"/>`,
      `<rect x="44" y="44" width="1496" height="1136" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>`,
      `<rect x="44" y="44" width="1496" height="136" fill="${a}"/>`,
      `<polygon points="44,180 1540,180 1540,204 44,188" fill="${dark}" opacity="0.22"/>`,
      `<rect x="74" y="210" width="1436" height="940" fill="none" stroke="${soft}" stroke-width="4"/>`,
      `<circle cx="792" cy="180" r="36" fill="#ffffff" stroke="${a}" stroke-width="6"/>`,
      `<polygon points="792,158 800,174 818,176 804,188 808,205 792,196 776,205 780,188 766,176 784,174" fill="${a}"/>`,
      `<rect x="74" y="1142" width="1436" height="8" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 3. Certification Guilloché (A4_LANDSCAPE 1684x1191 — serene airy wave guilloché!)
  cert_certification_guilloche: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#4338ca");
    const soft = mixHex(a, "#ffffff", 0.55);
    const waves = Array.from({ length: 14 }, (_, i) => {
      const x0 = 40 + i * 26;
      const cx1 = 470 - i * 16;
      const cx2 = 110 + i * 22;
      const x1 = 430 - i * 14;
      const opacity = (0.1 + (i % 5) * 0.035).toFixed(3);
      return `<path d="M${x0},0 C${cx1},420 ${cx2},760 ${x1},1191" fill="none" stroke="${a}" stroke-width="2" opacity="${opacity}"/>`;
    }).join("");
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<rect width="1684" height="1191" fill="#fdfbf3"/>`,
      waves,
      `<rect x="44" y="44" width="1596" height="1103" fill="none" stroke="${a}" stroke-width="4" opacity="0.65"/>`,
      `<rect x="64" y="64" width="1556" height="1063" fill="none" stroke="${soft}" stroke-width="2"/>`,
      `<circle cx="64" cy="64" r="10" fill="${a}"/>`,
      `<circle cx="1620" cy="64" r="10" fill="${a}"/>`,
      `<circle cx="64" cy="1127" r="10" fill="${a}"/>`,
      `<circle cx="1620" cy="1127" r="10" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 4. Formal US Letter (LETTER_LANDSCAPE 1584x1224)
  cert_certification_letter_formal: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#1d4ed8");
    const gold = "#b45309";
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1584" height="1224" viewBox="0 0 1584 1224">`,
      `<rect width="1584" height="1224" fill="#faf8f3"/>`,
      `<rect x="42" y="42" width="1500" height="1140" fill="none" stroke="${a}" stroke-width="10"/>`,
      `<rect x="64" y="64" width="1456" height="1096" fill="none" stroke="${gold}" stroke-width="2.5"/>`,
      `<rect x="78" y="78" width="1428" height="1068" fill="none" stroke="${a}" stroke-width="1.5" opacity="0.35"/>`,
      `<path d="M42,144 L144,42 M1440,42 L1542,144 M42,1080 L144,1182 M1440,1182 L1542,1080" stroke="${a}" stroke-width="6"/>`,
      `<line x1="492" y1="246" x2="1092" y2="246" stroke="${gold}" stroke-width="2"/>`,
      `<circle cx="792" cy="246" r="7" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 5. Obsidian Gold (A4_LANDSCAPE 1684x1191 — dark luxury certification)
  cert_certification_obsidian_gold: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#ca8a04");
    const glow = mixHex(a, "#ffffff", 0.35);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<rect width="1684" height="1191" fill="#111827"/>`,
      `<circle cx="1540" cy="140" r="360" fill="${a}" opacity="0.14"/>`,
      `<circle cx="140" cy="1060" r="300" fill="${a}" opacity="0.10"/>`,
      `<rect x="46" y="46" width="1592" height="1099" fill="none" stroke="${a}" stroke-width="5"/>`,
      `<rect x="66" y="66" width="1552" height="1059" fill="none" stroke="${glow}" stroke-width="1.5" opacity="0.45"/>`,
      `<polygon points="46,46 156,46 46,156" fill="${a}" opacity="0.85"/>`,
      `<polygon points="1638,46 1528,46 1638,156" fill="${a}" opacity="0.85"/>`,
      `<polygon points="46,1145 156,1145 46,1035" fill="${a}" opacity="0.85"/>`,
      `<polygon points="1638,1145 1528,1145 1638,1035" fill="${a}" opacity="0.85"/>`,
      `</svg>`,
    ].join("");
  },

  // 6. Workshop Geometric Band (A4_LANDSCAPE 1684x1191)
  cert_workshop_geometric_band: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#7c3aed");
    const soft = mixHex(a, "#ffffff", 0.85);
    const mid = mixHex(a, "#ffffff", 0.45);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<rect width="1684" height="1191" fill="#ffffff"/>`,
      `<polygon points="0,0 420,0 240,1191 0,1191" fill="${soft}"/>`,
      `<polygon points="0,0 210,0 90,1191 0,1191" fill="${a}"/>`,
      `<polygon points="210,0 250,0 130,1191 90,1191" fill="${mid}"/>`,
      `<rect x="44" y="44" width="1596" height="1103" fill="none" stroke="#e2e8f0" stroke-width="2"/>`,
      `<circle cx="1510" cy="148" r="46" fill="${soft}"/>`,
      `<circle cx="1548" cy="176" r="24" fill="${a}" opacity="0.85"/>`,
      `<rect x="1340" y="1096" width="248" height="10" rx="5" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 7. Workshop Studio Clean (LETTER_LANDSCAPE 1584x1224)
  cert_workshop_studio_clean: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#0284c7");
    const soft = mixHex(a, "#ffffff", 0.9);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1584" height="1224" viewBox="0 0 1584 1224">`,
      `<rect width="1584" height="1224" fill="#f9fafb"/>`,
      `<rect x="52" y="52" width="1480" height="1120" rx="20" fill="#ffffff" stroke="#e5e7eb" stroke-width="3"/>`,
      `<rect x="52" y="52" width="1480" height="22" rx="10" fill="${a}"/>`,
      `<rect x="104" y="116" width="1376" height="992" rx="12" fill="none" stroke="${soft}" stroke-width="4"/>`,
      `<circle cx="144" cy="156" r="14" fill="${a}"/>`,
      `<circle cx="184" cy="156" r="8" fill="${mixHex(a, "#ffffff", 0.5)}"/>`,
      `<rect x="104" y="1098" width="180" height="10" rx="5" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 8. Webinar Gradient Frame (A4_LANDSCAPE 1684x1191)
  cert_webinar_gradient_frame: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#4f46e5");
    const b = mixHex(a, "#06b6d4", 0.45);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<defs><linearGradient id="wg" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${a}"/><stop offset="100%" stop-color="${b}"/></linearGradient></defs>`,
      `<rect width="1684" height="1191" fill="url(#wg)"/>`,
      `<rect x="34" y="34" width="1616" height="1123" rx="22" fill="#f8fafc"/>`,
      `<rect x="60" y="60" width="1564" height="1071" rx="14" fill="#ffffff" stroke="${mixHex(a, "#ffffff", 0.78)}" stroke-width="3"/>`,
      `<rect x="642" y="60" width="400" height="12" rx="6" fill="url(#wg)"/>`,
      `<rect x="642" y="1119" width="400" height="12" rx="6" fill="url(#wg)"/>`,
      `</svg>`,
    ].join("");
  },

  // 9. Webinar Spotlight Dark (A4_LANDSCAPE 1684x1191)
  cert_webinar_spotlight_dark: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#0ea5e9");
    const soft = mixHex(a, "#ffffff", 0.3);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<defs><radialGradient id="ws" cx="50%" cy="22%" r="65%"><stop offset="0%" stop-color="${a}" stop-opacity="0.28"/><stop offset="100%" stop-color="#0f172a" stop-opacity="0"/></radialGradient></defs>`,
      `<rect width="1684" height="1191" fill="#0f172a"/>`,
      `<rect width="1684" height="1191" fill="url(#ws)"/>`,
      `<rect x="44" y="44" width="1596" height="1103" rx="16" fill="none" stroke="${a}" stroke-width="4" opacity="0.75"/>`,
      `<rect x="66" y="66" width="1552" height="1059" rx="10" fill="none" stroke="${soft}" stroke-width="1.5" opacity="0.35"/>`,
      `<line x1="220" y1="210" x2="1464" y2="210" stroke="${a}" stroke-width="2" opacity="0.45"/>`,
      `<circle cx="842" cy="210" r="9" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 10. Award Laurel Portrait (A4_PORTRAIT 1191x1684)
  cert_award_laurel_crest: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#b45309");
    const soft = mixHex(a, "#ffffff", 0.85);
    const leavesLeft = Array.from({ length: 7 }, (_, i) => {
      const y = 260 + i * 24;
      const x = 516 - Math.sin((i / 6) * Math.PI) * 34;
      return `<ellipse cx="${x.toFixed(1)}" cy="${y}" rx="16" ry="7" transform="rotate(-32 ${x.toFixed(1)} ${y})" fill="${a}" opacity="0.72"/>`;
    }).join("");
    const leavesRight = Array.from({ length: 7 }, (_, i) => {
      const y = 260 + i * 24;
      const x = 675 + Math.sin((i / 6) * Math.PI) * 34;
      return `<ellipse cx="${x.toFixed(1)}" cy="${y}" rx="16" ry="7" transform="rotate(32 ${x.toFixed(1)} ${y})" fill="${a}" opacity="0.72"/>`;
    }).join("");
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1191" height="1684" viewBox="0 0 1191 1684">`,
      `<rect width="1191" height="1684" fill="#fbf7ee"/>`,
      `<rect x="44" y="44" width="1103" height="1596" fill="none" stroke="${a}" stroke-width="9"/>`,
      `<rect x="66" y="66" width="1059" height="1552" fill="none" stroke="${a}" stroke-width="2" opacity="0.45"/>`,
      `<circle cx="595.5" cy="330" r="92" fill="${soft}" stroke="${a}" stroke-width="3"/>`,
      leavesLeft,
      leavesRight,
      `<polygon points="595.5,274 612,312 652,316 622,342 630,382 595.5,361 561,382 569,342 539,316 579,312" fill="${a}"/>`,
      `<line x1="210" y1="1390" x2="981" y2="1390" stroke="${a}" stroke-width="2" opacity="0.5"/>`,
      `</svg>`,
    ].join("");
  },

  // 11. Event Summit Modern (A4_LANDSCAPE 1684x1191)
  cert_event_summit_modern: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#059669");
    const deep = mixHex(a, "#0f172a", 0.4);
    const soft = mixHex(a, "#ffffff", 0.88);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1684" height="1191" viewBox="0 0 1684 1191">`,
      `<rect width="1684" height="1191" fill="#ffffff"/>`,
      `<polygon points="0,1191 520,890 1060,1191" fill="${soft}"/>`,
      `<polygon points="940,1191 1420,820 1684,1040 1684,1191" fill="${a}" opacity="0.16"/>`,
      `<rect x="0" y="0" width="1684" height="28" fill="${a}"/>`,
      `<rect x="0" y="1163" width="1684" height="28" fill="${deep}"/>`,
      `<rect x="48" y="64" width="1588" height="1063" fill="none" stroke="#e2e8f0" stroke-width="2.5"/>`,
      `<rect x="742" y="64" width="200" height="8" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 12. Event Conference Portrait (A4_PORTRAIT 1191x1684)
  cert_event_conference_portrait: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#3730a3");
    const soft = mixHex(a, "#ffffff", 0.88);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1191" height="1684" viewBox="0 0 1191 1684">`,
      `<rect width="1191" height="1684" fill="#f8fafc"/>`,
      `<rect x="0" y="0" width="1191" height="240" fill="${a}"/>`,
      `<polygon points="0,240 1191,180 1191,260 0,260" fill="${soft}"/>`,
      `<rect x="52" y="52" width="1087" height="1580" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.35"/>`,
      `<rect x="52" y="292" width="1087" height="1340" rx="16" fill="#ffffff" stroke="#e2e8f0" stroke-width="2.5"/>`,
      `<rect x="465" y="1596" width="261" height="10" rx="5" fill="${a}"/>`,
      `</svg>`,
    ].join("");
  },

  // 13. Course Laurel Badge (BADGE_SQUARE 1024x1024, transparent corners!)
  badge_course_laurel: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#2563eb");
    const rim = mixHex(a, "#0f172a", 0.3);
    const glow = mixHex(a, "#ffffff", 0.25);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">`,
      `<circle cx="512" cy="512" r="456" fill="${rim}"/>`,
      `<circle cx="512" cy="512" r="426" fill="${a}"/>`,
      `<circle cx="512" cy="512" r="392" fill="none" stroke="#f8fafc" stroke-width="8" stroke-dasharray="18 12" opacity="0.75"/>`,
      `<circle cx="512" cy="512" r="356" fill="${mixHex(a, "#0f172a", 0.16)}" stroke="${glow}" stroke-width="4"/>`,
      `<polygon points="512,130 532,174 580,179 544,210 554,256 512,232 470,256 480,210 444,179 492,174" fill="#fbbf24"/>`,
      `</svg>`,
    ].join("");
  },

  // 14. Workshop Diamond Badge (BADGE_SQUARE 1024x1024, transparent corners!)
  badge_workshop_diamond: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#7c3aed");
    const rim = mixHex(a, "#0f172a", 0.32);
    const inner = mixHex(a, "#0f172a", 0.12);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">`,
      `<polygon points="512,38 986,512 512,986 38,512" fill="${rim}"/>`,
      `<polygon points="512,76 948,512 512,948 76,512" fill="${a}"/>`,
      `<polygon points="512,126 898,512 512,898 126,512" fill="${inner}" stroke="#ffffff" stroke-width="6" opacity="0.88"/>`,
      `<polygon points="512,164 860,512 512,860 164,512" fill="none" stroke="#fbbf24" stroke-width="3" opacity="0.8"/>`,
      `</svg>`,
    ].join("");
  },

  // 15. Award Starburst Badge (BADGE_SQUARE 1024x1024, transparent corners!)
  badge_award_starburst: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#b45309");
    const rim = mixHex(a, "#0f172a", 0.35);
    const pts: string[] = [];
    for (let i = 0; i < 24; i++) {
      const angle = (i * Math.PI) / 12 - Math.PI / 2;
      const r = i % 2 === 0 ? 464 : 408;
      pts.push(
        `${(512 + Math.cos(angle) * r).toFixed(1)},${(512 + Math.sin(angle) * r).toFixed(1)}`,
      );
    }
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">`,
      `<polygon points="${pts.join(" ")}" fill="${rim}"/>`,
      `<circle cx="512" cy="512" r="386" fill="${a}" stroke="#fde68a" stroke-width="10"/>`,
      `<circle cx="512" cy="512" r="342" fill="${mixHex(a, "#0f172a", 0.18)}" stroke="#ffffff" stroke-width="3" opacity="0.8"/>`,
      `</svg>`,
    ].join("");
  },

  // 16. Event Octagon Badge (BADGE_SQUARE 1024x1024, transparent corners!)
  badge_event_octagon: (rawAccent) => {
    const a = sanitizeAccent(rawAccent, "#059669");
    const rim = mixHex(a, "#0f172a", 0.3);
    const inner = mixHex(a, "#0f172a", 0.14);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">`,
      `<polygon points="312,48 712,48 976,312 976,712 712,976 312,976 48,712 48,312" fill="${rim}"/>`,
      `<polygon points="330,84 694,84 940,330 940,694 694,940 330,940 84,694 84,330" fill="${a}"/>`,
      `<polygon points="354,126 670,126 898,354 898,670 670,898 354,898 126,670 126,354" fill="${inner}" stroke="#ffffff" stroke-width="6" opacity="0.85"/>`,
      `<circle cx="512" cy="184" r="16" fill="#ffffff" opacity="0.85"/>`,
      `<circle cx="512" cy="840" r="16" fill="#ffffff" opacity="0.85"/>`,
      `</svg>`,
    ].join("");
  },
};
