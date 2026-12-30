// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AutoShrinkText,
  Badge,
  Certificate,
  DESIGN_PRESETS,
  ImageLayer,
  OrgLogoSlot,
  QrCodeSlot,
  TextField,
  compileBadgeTemplate,
  compileCertificateTemplate,
  compileDesignTemplate,
  normalizeTemplateBinding,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("@credify/react-certificate (F030)", () => {
  it("normalizes dot-notation shorthands into {{snake_case}} bindings while preserving literal text", () => {
    expect(normalizeTemplateBinding("recipient.name")).toBe("{{recipient_name}}");
    expect(normalizeTemplateBinding("achievement.name")).toBe("{{achievement_name}}");
    expect(normalizeTemplateBinding("achievement.description")).toBe("{{achievement_description}}");
    expect(normalizeTemplateBinding("issuer.name")).toBe("{{issuer_name}}");
    expect(normalizeTemplateBinding("credential.issuedAt")).toBe("{{issued_at}}");
    expect(normalizeTemplateBinding("credential.id")).toBe("{{credential_id}}");
    expect(normalizeTemplateBinding("custom.cohort_year")).toBe("{{custom.cohort_year}}");
    expect(normalizeTemplateBinding(undefined, "Certificate of Completion")).toBe(
      "Certificate of Completion",
    );
    expect(normalizeTemplateBinding("Awarded to {{  recipient.name  }}")).toBe(
      "Awarded to {{recipient_name}}",
    );

    const start = performance.now();
    const adversarial = `{{{{${" ".repeat(30_000)}}} done`;
    expect(normalizeTemplateBinding(adversarial)).toBe(adversarial);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("compiles JSX <Certificate> with <OrgLogoSlot> and pure visual metadata (zero achievement fields)", () => {
    const element = (
      <Certificate
        name="Engineering Diploma"
        description="Official graduation certificate"
        starterKey="cert_classic_academic"
        tintMode="ORG_BRAND"
      >
        <OrgLogoSlot id="org-logo" x={762} y={72} width={160} height={80} objectFit="contain" />
        <TextField
          id="heading"
          text="Certificate of Achievement"
          x={140}
          y={160}
          width={1404}
          height={60}
          fontSize={28}
        />
        <AutoShrinkText
          id="recipient"
          binding="recipient.name"
          x={140}
          y={420}
          width={1404}
          height={120}
          minFontSize={24}
          maxFontSize={64}
        />
        <AutoShrinkText
          id="achievement"
          binding="achievement.name"
          x={140}
          y={580}
          width={1404}
          height={90}
        />
        <TextField
          id="issued"
          binding="credential.issuedAt"
          x={140}
          y={760}
          width={600}
          height={48}
          fontSize={20}
        />
        <TextField
          id="cohort"
          binding="custom.cohort"
          x={140}
          y={820}
          width={600}
          height={48}
          fontSize={20}
        />
        <ImageLayer
          id="seal"
          storageKey="public/designs/org-1/seal.png"
          x={1200}
          y={800}
          width={180}
          height={180}
        />
        <QrCodeSlot id="qr" x={1460} y={960} size={140} />
      </Certificate>
    );

    const compiled = compileCertificateTemplate(element);
    expect(compiled.kind).toBe("CERTIFICATE");
    expect(compiled.preset).toBe("A4_LANDSCAPE");
    expect(compiled.transparentBg).toBe(false);
    expect(compiled.widthPx).toBe(DESIGN_PRESETS.A4_LANDSCAPE.widthPx);
    expect(compiled.heightPx).toBe(DESIGN_PRESETS.A4_LANDSCAPE.heightPx);
    expect(compiled.starterKey).toBe("cert_classic_academic");
    expect(compiled.tintMode).toBe("ORG_BRAND");
    expect(compiled.elements).toHaveLength(8);
    expect("defaultAchievementName" in compiled).toBe(false);

    const logo = compiled.elements.find((e) => e.id === "org-logo");
    expect(logo).toEqual({
      id: "org-logo",
      type: "logo",
      x: 762,
      y: 72,
      width: 160,
      height: 80,
      objectFit: "contain",
    });

    const recipient = compiled.elements.find((e) => e.id === "recipient");
    expect(recipient).toMatchObject({
      type: "text",
      binding: "{{recipient_name}}",
      minFontSize: 24,
      maxFontSize: 64,
    });
  });

  it("compiles JSX <Badge> with transparentBg=true and permits 0 overlay elements", () => {
    const pureEmblem = compileBadgeTemplate(
      <Badge
        name="Cloud Security Seal"
        starterKey="badge_tech_hex"
        tintMode="CUSTOM"
        accentColorHex="#1d4ed8"
      />,
    );
    expect(pureEmblem.kind).toBe("BADGE");
    expect(pureEmblem.preset).toBe("BADGE_SQUARE");
    expect(pureEmblem.widthPx).toBe(1024);
    expect(pureEmblem.heightPx).toBe(1024);
    expect(pureEmblem.transparentBg).toBe(true);
    expect(pureEmblem.elements).toEqual([]);

    const genericCompiled = compileDesignTemplate(
      <Badge name="Logo Emblem">
        <OrgLogoSlot id="badge-logo" x={362} y={240} width={300} height={120} />
      </Badge>,
    );
    expect(genericCompiled.kind).toBe("BADGE");
    expect(genericCompiled.elements).toHaveLength(1);
    expect(genericCompiled.elements[0]?.type).toBe("logo");
  });

  it("enforces coordinate, font, color, duplicate-id, background mutual-exclusivity, and public/designs/ storageKey bounds", () => {
    expect(() =>
      compileDesignTemplate(
        <Badge name="Bad Bounds">
          <TextField id="oob" binding="recipient.name" x={1024} y={100} width={200} height={40} />
        </Badge>,
      ),
    ).toThrow(/0 <= x < 1024/);

    expect(() =>
      compileCertificateTemplate(
        <Certificate name="Bad Color">
          <TextField
            id="bad-color"
            binding="recipient.name"
            x={10}
            y={10}
            width={200}
            height={40}
            color="red"
          />
        </Certificate>,
      ),
    ).toThrow(/#RRGGBB/);

    expect(() =>
      compileCertificateTemplate(
        <Certificate name="Dup IDs">
          <TextField id="dup" binding="recipient.name" x={10} y={10} width={200} height={40} />
          <QrCodeSlot id="dup" x={100} y={100} size={100} />
        </Certificate>,
      ),
    ).toThrow(/Duplicate/);

    expect(() =>
      compileCertificateTemplate(
        <Certificate name="Bad Key">
          <ImageLayer
            id="img"
            storageKey="public/templates/legacy/key.png"
            x={10}
            y={10}
            width={100}
            height={100}
          />
        </Certificate>,
      ),
    ).toThrow(/public\/designs\//);

    expect(() =>
      compileBadgeTemplate(
        <Badge name="Multiple Bgs" starterKey="badge_tech_hex" backgroundSvg="<svg/>" />,
      ),
    ).toThrow(/at most one background source/i);
  });

  it("renders interactive HTML preview in React and stays under 15 KB gzipped", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Badge name="Preview Badge">
          <OrgLogoSlot id="logo1" x={300} y={180} width={200} height={80} />
          <TextField id="t1" text="Preview Title" x={50} y={50} width={400} height={60} />
        </Badge>,
      );
    });
    expect(container.querySelector("[data-credify-badge='Preview Badge']")).not.toBeNull();
    expect(container.textContent).toContain("Preview Title");
    expect(container.textContent).toContain("ORG LOGO");
    await act(async () => root.unmount());

    const distPath = path.join(pkgRoot, "dist/index.js");
    const distCjsPath = path.join(pkgRoot, "dist/index.cjs");
    if (process.env.CI === "true") {
      expect(existsSync(distPath)).toBe(true);
      expect(existsSync(distCjsPath)).toBe(true);
    }
    if (existsSync(distPath)) {
      const distBuf = readFileSync(distPath);
      expect(distBuf.byteLength).toBeLessThan(40 * 1024);
      expect(gzipSync(distBuf).byteLength).toBeLessThan(15 * 1024);

      const esmMod = (await import(pathToFileURL(distPath).href)) as {
        Certificate: typeof Certificate;
        Badge: typeof Badge;
        TextField: typeof TextField;
        OrgLogoSlot: typeof OrgLogoSlot;
      };
      const esmHtml = renderToStaticMarkup(
        createElement(
          esmMod.Badge,
          { name: "Dist Smoke Badge" },
          createElement(esmMod.OrgLogoSlot, { id: "l1", x: 100, y: 100, width: 120, height: 60 }),
          createElement(esmMod.TextField, {
            id: "t1",
            text: "Dist ESM Title",
            x: 50,
            y: 250,
            width: 400,
            height: 60,
          }),
        ),
      );
      expect(esmHtml).toContain("Dist ESM Title");
    }
    if (existsSync(distCjsPath)) {
      const requireCjs = createRequire(import.meta.url);
      const cjsMod = requireCjs(distCjsPath) as {
        Certificate: typeof Certificate;
        TextField: typeof TextField;
        QrCodeSlot: typeof QrCodeSlot;
      };
      const cjsHtml = renderToStaticMarkup(
        createElement(
          cjsMod.Certificate,
          { name: "Dist Smoke Cert" },
          createElement(cjsMod.TextField, {
            id: "t1",
            text: "Dist CJS Title",
            x: 50,
            y: 50,
            width: 400,
            height: 60,
          }),
          createElement(cjsMod.QrCodeSlot, { id: "q1", x: 400, y: 400, size: 120 }),
        ),
      );
      expect(cjsHtml).toContain("Dist CJS Title");
    }
  });

  it("supports F044 Cinzel/GreatVibes fonts, 24 starter keys, dateFormat validation, and validFrom/expiresAt/publicCode bindings", () => {
    const compiled = compileCertificateTemplate(
      <Certificate name="F044 Cert" starterKey="cert_certification_guilloche">
        <TextField
          id="heading"
          text="Certificate of Distinction"
          fontFamily="Cinzel"
          fontWeight={700}
          x={100}
          y={100}
          width={800}
          height={60}
        />
        <TextField
          id="sig"
          text="Dr. Elena Vance"
          fontFamily="GreatVibes"
          fontWeight={400}
          x={100}
          y={800}
          width={400}
          height={80}
        />
        <AutoShrinkText
          id="issued"
          binding="Issued {{credential.validFrom}} · Expires {{credential.expiresAt}} · {{credential.publicCode}}"
          dateFormat="long"
          x={100}
          y={600}
          width={800}
          height={60}
        />
      </Certificate>,
    );

    expect(compiled.starterKey).toBe("cert_certification_guilloche");
    expect(compiled.elements).toHaveLength(3);
    const issuedEl = compiled.elements[2];
    expect(issuedEl?.type).toBe("text");
    if (issuedEl?.type === "text") {
      expect(issuedEl.binding).toBe(
        "Issued {{valid_from}} · Expires {{expires_at}} · {{public_code}}",
      );
      expect(issuedEl.dateFormat).toBe("long");
    }

    expect(() =>
      compileCertificateTemplate(
        <Certificate name="Bad DateFmt">
          <TextField
            id="bad-df"
            binding="credential.issuedAt"
            dateFormat={"invalid" as never}
            x={50}
            y={50}
            width={300}
            height={40}
          />
        </Certificate>,
      ),
    ).toThrow(/dateFormat/);
  });
});
