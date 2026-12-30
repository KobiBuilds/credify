import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Injectable, OnModuleInit } from "@nestjs/common";
import { ALL_DESIGN_FONT_FAMILIES, type DesignFontFamily } from "@credify/helpers";

export interface LoadedSatoriFont {
  name: DesignFontFamily;
  data: Buffer;
  weight: 400 | 700;
  style: "normal";
}

const FONT_SPECS: ReadonlyArray<{
  name: DesignFontFamily;
  fileName: string;
  weight: 400 | 700;
}> = [
  { name: "NotoSans", fileName: "NotoSans-Regular.ttf", weight: 400 },
  { name: "NotoSans", fileName: "NotoSans-Bold.ttf", weight: 700 },
  { name: "NotoSerif", fileName: "NotoSerif-Regular.ttf", weight: 400 },
  { name: "NotoSerif", fileName: "NotoSerif-Bold.ttf", weight: 700 },
  { name: "DancingScript", fileName: "DancingScript-Regular.otf", weight: 400 },
  { name: "DancingScript", fileName: "DancingScript-Bold.otf", weight: 700 },
  { name: "Cinzel", fileName: "Cinzel-Regular.ttf", weight: 400 },
  { name: "Cinzel", fileName: "Cinzel-Bold.ttf", weight: 700 },
  { name: "GreatVibes", fileName: "GreatVibes-Regular.ttf", weight: 400 },
  { name: "NotoSansGeorgian", fileName: "NotoSansGeorgian-Regular.ttf", weight: 400 },
  { name: "NotoSansGeorgian", fileName: "NotoSansGeorgian-Bold.ttf", weight: 700 },
  { name: "NotoSansArabic", fileName: "NotoSansArabic-Regular.ttf", weight: 400 },
  { name: "NotoSansArabic", fileName: "NotoSansArabic-Bold.ttf", weight: 700 },
  { name: "NotoSansCJK", fileName: "NotoSansCJKsc-Subset.otf", weight: 400 },
];

const BUILTIN_FONT_SET = new Set<string>(ALL_DESIGN_FONT_FAMILIES);

const ARABIC_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const GEORGIAN_REGEX = /[\u10A0-\u10FF\u1C90-\u1CBF]/;
const CJK_REGEX = /[\u3000-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/;

@Injectable()
export class FontRegistryService implements OnModuleInit {
  private cachedFonts: LoadedSatoriFont[] | null = null;
  private cachedDir: string | null = null;

  onModuleInit(): void {
    this.getFonts();
  }

  resolveFontsDirectory(): string {
    const override = process.env.FONTS_DIRECTORY?.trim();
    if (override) {
      return path.resolve(override);
    }

    const moduleRelative = fileURLToPath(new URL("../assets/fonts", import.meta.url));
    if (existsSync(moduleRelative)) {
      return moduleRelative;
    }

    // Fallback when running from compiled dist or nested test runner
    const fallback = fileURLToPath(new URL("../../src/assets/fonts", import.meta.url));
    return fallback;
  }

  getFonts(): LoadedSatoriFont[] {
    const dir = this.resolveFontsDirectory();
    if (this.cachedFonts && this.cachedDir === dir) {
      return this.cachedFonts;
    }

    const loaded: LoadedSatoriFont[] = [];
    for (const spec of FONT_SPECS) {
      const fullPath = path.join(dir, spec.fileName);
      if (!existsSync(fullPath)) {
        throw new Error(
          `Required bundled font "${spec.fileName}" not found in "${dir}". Run @credify/server build or check FONTS_DIRECTORY.`,
        );
      }
      loaded.push({
        name: spec.name,
        data: readFileSync(fullPath),
        weight: spec.weight,
        style: "normal",
      });
    }

    this.cachedDir = dir;
    this.cachedFonts = loaded;
    return loaded;
  }

  detectTypographyForText(
    text: string,
    preferredFamily: DesignFontFamily = "NotoSans",
    configuredDirection: "ltr" | "rtl" | "auto" = "auto",
  ): { fontFamily: DesignFontFamily; direction: "ltr" | "rtl"; isWideScript: boolean } {
    if (ARABIC_REGEX.test(text)) {
      return {
        fontFamily: "NotoSansArabic",
        direction: configuredDirection === "ltr" ? "ltr" : "rtl",
        isWideScript: false,
      };
    }

    if (GEORGIAN_REGEX.test(text)) {
      return {
        fontFamily: "NotoSansGeorgian",
        direction: configuredDirection === "rtl" ? "rtl" : "ltr",
        isWideScript: false,
      };
    }

    if (CJK_REGEX.test(text)) {
      return {
        fontFamily: "NotoSansCJK",
        direction: configuredDirection === "rtl" ? "rtl" : "ltr",
        isWideScript: true,
      };
    }

    const effectiveFamily: DesignFontFamily = BUILTIN_FONT_SET.has(preferredFamily)
      ? preferredFamily
      : "NotoSans";

    return {
      fontFamily: effectiveFamily,
      direction: configuredDirection === "rtl" ? "rtl" : "ltr",
      isWideScript: effectiveFamily === "NotoSansCJK",
    };
  }
}
