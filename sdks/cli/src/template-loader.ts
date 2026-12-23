import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isValidElement, type ReactElement } from "react";
import { transform } from "sucrase";
import { compileDesignTemplate, type CompiledDesignTemplate } from "@credify/react-certificate";
import {
  CredifyClient,
  type CreateDesignInput,
  type DesignPreviewResponse,
  type DesignTemplate,
  type UpdateDesignInput,
} from "@credify/sdk";

function rewriteKnownSpecifiers(code: string): string {
  const known = [
    "@credify/react-certificate",
    "react/jsx-runtime",
    "react/jsx-dev-runtime",
    "react",
  ];
  let rewritten = code;
  for (const spec of known) {
    try {
      const resolvedUrl = import.meta.resolve(spec);
      const escapedSpec = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const fromRegex = new RegExp(`(from\\s*["'])${escapedSpec}(["'])`, "g");
      const sideEffectRegex = new RegExp(`(import\\s*["'])${escapedSpec}(["'])`, "g");
      rewritten = rewritten
        .replace(fromRegex, `$1${resolvedUrl}$2`)
        .replace(sideEffectRegex, `$1${resolvedUrl}$2`);
    } catch {
      // Fall back to Node's default resolution if specifier cannot be resolved here
    }
  }
  return rewritten;
}

export async function loadCompiledDesignFile(inputPath: string): Promise<CompiledDesignTemplate> {
  const absPath = path.resolve(inputPath);
  const ext = path.extname(absPath).toLowerCase();

  if (ext === ".json") {
    const parsed = JSON.parse(readFileSync(absPath, "utf8")) as CompiledDesignTemplate;
    if (!parsed || typeof parsed !== "object" || !parsed.name || !Array.isArray(parsed.elements)) {
      throw new Error(`Invalid JSON design payload in "${absPath}".`);
    }
    return {
      ...parsed,
      kind: parsed.kind ?? "CERTIFICATE",
      preset: parsed.preset ?? (parsed.kind === "BADGE" ? "BADGE_SQUARE" : "A4_LANDSCAPE"),
      transparentBg: parsed.transparentBg ?? parsed.kind === "BADGE",
    };
  }

  let mod: Record<string, unknown>;
  if (ext === ".tsx" || ext === ".jsx" || ext === ".ts") {
    const source = readFileSync(absPath, "utf8");
    const transforms: Array<"typescript" | "jsx"> =
      ext === ".jsx" ? ["jsx"] : ext === ".ts" ? ["typescript"] : ["typescript", "jsx"];
    const compiled = transform(source, {
      transforms,
      jsxRuntime: "automatic",
      production: true,
      filePath: absPath,
    });
    const jsCode = rewriteKnownSpecifiers(compiled.code);
    const dataUrl = `data:text/javascript;base64,${Buffer.from(jsCode, "utf8").toString("base64")}`;
    mod = (await import(dataUrl)) as Record<string, unknown>;
  } else {
    mod = (await import(pathToFileURL(absPath).href)) as Record<string, unknown>;
  }

  const exported = mod.default ?? mod.design ?? mod.template;
  if (!exported) {
    throw new Error(
      `Design module "${absPath}" must default-export a <Certificate> or <Badge> ReactElement or component function.`,
    );
  }

  let element: unknown = exported;
  if (typeof exported === "function") {
    element = (exported as () => unknown)();
  }

  if (isValidElement(element)) {
    return compileDesignTemplate(element as ReactElement);
  }

  if (
    typeof element === "object" &&
    element !== null &&
    "name" in element &&
    "elements" in element
  ) {
    return element as CompiledDesignTemplate;
  }

  throw new Error(
    `Design module "${absPath}" did not export a valid <Certificate>/<Badge> ReactElement or compiled design object.`,
  );
}

export interface DesignPushOptions {
  inputPath: string;
  apiKey: string;
  baseUrl?: string;
  designId?: string;
  fetchFn?: typeof globalThis.fetch;
}

export async function runDesignPush(
  options: DesignPushOptions,
): Promise<{ design: DesignTemplate; action: "created" | "updated" }> {
  const compiled = await loadCompiledDesignFile(options.inputPath);
  const resolvedBaseUrl = (options.baseUrl ?? process.env.CREDIFY_BASE_URL)?.trim();
  if (!resolvedBaseUrl) {
    throw new Error(
      "--base-url (or CREDIFY_BASE_URL) is required to push designs (for example, https://your-credify.example.com/api/v1).",
    );
  }
  const client = new CredifyClient({
    apiKey: options.apiKey,
    baseUrl: resolvedBaseUrl,
    fetch: options.fetchFn,
  });

  if (options.designId) {
    // Strip immutable `kind` on PATCH per F030 §4.4
    const { kind: _immutableKind, ...patchPayload } = compiled;
    const design = await client.designs.update(
      options.designId,
      patchPayload as unknown as UpdateDesignInput,
    );
    return { design, action: "updated" };
  }

  const design = await client.designs.create(compiled as unknown as CreateDesignInput);
  return { design, action: "created" };
}

export interface DesignPreviewOptions {
  inputPath: string;
  apiKey?: string;
  baseUrl?: string;
  designId?: string;
  pushTemp?: boolean;
  format?: "svg" | "png";
  outPath?: string;
  sampleData?: Record<string, unknown>;
  fetchFn?: typeof globalThis.fetch;
}

export async function runDesignPreview(options: DesignPreviewOptions): Promise<{
  compiled: CompiledDesignTemplate;
  preview?: DesignPreviewResponse;
  outPath?: string;
}> {
  const compiled = await loadCompiledDesignFile(options.inputPath);

  if (!options.apiKey || (!options.designId && !options.pushTemp)) {
    return { compiled };
  }

  const resolvedBaseUrl = (options.baseUrl ?? process.env.CREDIFY_BASE_URL)?.trim();
  if (!resolvedBaseUrl) {
    throw new Error(
      "--base-url (or CREDIFY_BASE_URL) is required for server-side design previews (for example, https://your-credify.example.com/api/v1).",
    );
  }

  const client = new CredifyClient({
    apiKey: options.apiKey,
    baseUrl: resolvedBaseUrl,
    fetch: options.fetchFn,
  });

  const format =
    options.format ?? (options.outPath?.toLowerCase().endsWith(".png") ? "png" : "svg");

  let targetDesignId = options.designId;
  let createdTempId: string | null = null;

  try {
    if (!targetDesignId && options.pushTemp) {
      const tempDesign = await client.designs.create({
        ...(compiled as unknown as CreateDesignInput),
        name: `${compiled.name} (CLI Temp Preview)`,
      });
      createdTempId = tempDesign.id;
      targetDesignId = tempDesign.id;
    }

    if (!targetDesignId) {
      return { compiled };
    }

    const preview = await client.designs.preview(targetDesignId, {
      format,
      sampleData: options.sampleData,
    });

    if (options.outPath) {
      mkdirSync(path.dirname(path.resolve(options.outPath)), { recursive: true });
      if (format === "png") {
        const b64 = preview.dataUrlOrSvg.replace(/^data:image\/png;base64,/, "");
        writeFileSync(options.outPath, Buffer.from(b64, "base64"));
      } else {
        writeFileSync(options.outPath, preview.dataUrlOrSvg, "utf8");
      }
    }

    return { compiled, preview, outPath: options.outPath };
  } finally {
    if (createdTempId) {
      await client.designs.delete(createdTempId).catch(() => undefined);
    }
  }
}
