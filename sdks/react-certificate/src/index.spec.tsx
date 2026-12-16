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
  CERTIFICATE_FORMAT_PRESETS,
  Certificate,
  ImageLayer,
  QrCodeSlot,
  TextField,
  compileCertificateTemplate,
  normalizeTemplateBinding,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("@credify/react-certificate", () => {
  it("normalizes dot-notation shorthands into F007 {{snake_case}} bindings while preserving literal text", () => {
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

  it("compiles JSX <Certificate> into 144-DPI A4 landscape template payload matching F007 schema", () => {
    const element = (
      <Certificate
        name="Engineering Diploma"
        description="Official graduation certificate"
        defaultAchievementName="B.S. Computer Science"
        defaultAchievementDescription="Awarded for completing the Computer Science curriculum."
      >
        <TextField
          id="heading"
          text="Certificate of Achievement"
          x={140}
          y={100}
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
          storageKey="public/templates/org-1/seal.png"
          x={1200}
          y={800}
          width={180}
          height={180}
        />
        <QrCodeSlot id="qr" x={1460} y={960} size={140} />
      </Certificate>
    );

    const compiled = compileCertificateTemplate(element);
    expect(compiled.format).toBe("CERTIFICATE_A4_LANDSCAPE");
    expect(compiled.widthPx).toBe(CERTIFICATE_FORMAT_PRESETS.CERTIFICATE_A4_LANDSCAPE.widthPx);
    expect(compiled.heightPx).toBe(CERTIFICATE_FORMAT_PRESETS.CERTIFICATE_A4_LANDSCAPE.heightPx);
    expect(compiled.widthPx).toBe(1684);
    expect(compiled.heightPx).toBe(1191);
    expect(compiled.elements).toHaveLength(7);

    const recipient = compiled.elements.find((e) => e.id === "recipient");
    expect(recipient).toMatchObject({
      type: "text",
      binding: "{{recipient_name}}",
      minFontSize: 24,
      maxFontSize: 64,
    });
    const issued = compiled.elements.find((e) => e.id === "issued");
    expect(issued).toMatchObject({
      type: "text",
      binding: "{{issued_at}}",
      minFontSize: 20,
      maxFontSize: 20,
    });
    const cohort = compiled.elements.find((e) => e.id === "cohort");
    expect(cohort).toMatchObject({ type: "text", binding: "{{custom.cohort}}" });
  });

  it("enforces TemplatesService coordinate, font, color, duplicate-id, and storageKey bounds", () => {
    expect(() =>
      compileCertificateTemplate(
        <Certificate
          name="Bad Bounds"
          format="BADGE_SQUARE"
          defaultAchievementName="A"
          defaultAchievementDescription="B"
        >
          <TextField id="oob" binding="recipient.name" x={1024} y={100} width={200} height={40} />
        </Certificate>,
      ),
    ).toThrow(/0 <= x < 1024/);

    expect(() =>
      compileCertificateTemplate(
        <Certificate name="Bad Color" defaultAchievementName="A" defaultAchievementDescription="B">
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
        <Certificate name="Dup IDs" defaultAchievementName="A" defaultAchievementDescription="B">
          <TextField id="dup" binding="recipient.name" x={10} y={10} width={200} height={40} />
          <QrCodeSlot id="dup" x={100} y={100} size={100} />
        </Certificate>,
      ),
    ).toThrow(/Duplicate/);

    expect(() =>
      compileCertificateTemplate(
        <Certificate name="Bad Key" defaultAchievementName="A" defaultAchievementDescription="B">
          <ImageLayer
            id="img"
            storageKey="private/secrets/key.png"
            x={10}
            y={10}
            width={100}
            height={100}
          />
        </Certificate>,
      ),
    ).toThrow(/public\/templates\//);
  });

  it("renders interactive HTML preview in React and stays under 15 KB gzipped", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Certificate
          name="Preview Cert"
          format="BADGE_SQUARE"
          defaultAchievementName="Badge"
          defaultAchievementDescription="Desc"
        >
          <TextField id="t1" text="Preview Title" x={50} y={50} width={400} height={60} />
          <QrCodeSlot id="q1" x={400} y={400} size={120} />
        </Certificate>,
      );
    });
    expect(container.querySelector("[data-credify-certificate='Preview Cert']")).not.toBeNull();
    expect(container.textContent).toContain("Preview Title");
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
        TextField: typeof TextField;
        QrCodeSlot: typeof QrCodeSlot;
      };
      const esmHtml = renderToStaticMarkup(
        createElement(
          esmMod.Certificate,
          {
            name: "Dist Smoke Cert",
            format: "BADGE_SQUARE",
            defaultAchievementName: "Badge",
            defaultAchievementDescription: "Desc",
          },
          createElement(esmMod.TextField, {
            id: "t1",
            text: "Dist ESM Title",
            x: 50,
            y: 50,
            width: 400,
            height: 60,
          }),
          createElement(esmMod.QrCodeSlot, { id: "q1", x: 400, y: 400, size: 120 }),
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
          {
            name: "Dist Smoke Cert",
            format: "BADGE_SQUARE",
            defaultAchievementName: "Badge",
            defaultAchievementDescription: "Desc",
          },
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
});
