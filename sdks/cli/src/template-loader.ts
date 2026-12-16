import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isValidElement, type ReactElement } from "react";
import { transform } from "sucrase";
import {
  compileCertificateTemplate,
  type CompiledCertificateTemplate,
} from "@credify/react-certificate";
import {
  CredifyClient,
  type CreateTemplateInput,
  type CredentialTemplate,
  type TemplatePreviewResponse,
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

export async function loadCompiledTemplateFile(
  inputPath: string,
): Promise<CompiledCertificateTemplate> {
  const absPath = path.resolve(inputPath);
  const ext = path.extname(absPath).toLowerCase();

  if (ext === ".json") {
    const parsed = JSON.parse(readFileSync(absPath, "utf8")) as CompiledCertificateTemplate;
    if (!parsed || typeof parsed !== "object" || !parsed.name || !Array.isArray(parsed.elements)) {
      throw new Error(`Invalid JSON template payload in "${absPath}".`);
    }
    return parsed;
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

  const exported = mod.default ?? mod.template;
  if (!exported) {
    throw new Error(
      `Template module "${absPath}" must default-export a <Certificate> ReactElement or component function.`,
    );
  }

  let element: unknown = exported;
  if (typeof exported === "function") {
    element = (exported as () => unknown)();
  }

  if (isValidElement(element)) {
    return compileCertificateTemplate(element as ReactElement);
  }

  if (
    typeof element === "object" &&
    element !== null &&
    "name" in element &&
    "elements" in element
  ) {
    return element as CompiledCertificateTemplate;
  }

  throw new Error(
    `Template module "${absPath}" did not export a valid <Certificate> ReactElement or compiled template object.`,
  );
}

export interface TemplatePushOptions {
  inputPath: string;
  apiKey: string;
  baseUrl?: string;
  templateId?: string;
  fetchFn?: typeof globalThis.fetch;
}

export async function runTemplatePush(
  options: TemplatePushOptions,
): Promise<{ template: CredentialTemplate; action: "created" | "updated" }> {
  const compiled = await loadCompiledTemplateFile(options.inputPath);
  const resolvedBaseUrl = (options.baseUrl ?? process.env.CREDIFY_BASE_URL)?.trim();
  if (!resolvedBaseUrl) {
    throw new Error(
      "--base-url (or CREDIFY_BASE_URL) is required to push templates (for example, https://your-credify.example.com/api/v1).",
    );
  }
  const client = new CredifyClient({
    apiKey: options.apiKey,
    baseUrl: resolvedBaseUrl,
    fetch: options.fetchFn,
  });

  if (options.templateId) {
    const template = await client.templates.update(options.templateId, compiled);
    return { template, action: "updated" };
  }

  const template = await client.templates.create(compiled as unknown as CreateTemplateInput);
  return { template, action: "created" };
}

export interface TemplatePreviewOptions {
  inputPath: string;
  apiKey?: string;
  baseUrl?: string;
  templateId?: string;
  pushTemp?: boolean;
  format?: "svg" | "png";
  outPath?: string;
  sampleData?: Record<string, unknown>;
  fetchFn?: typeof globalThis.fetch;
}

export async function runTemplatePreview(options: TemplatePreviewOptions): Promise<{
  compiled: CompiledCertificateTemplate;
  preview?: TemplatePreviewResponse;
  outPath?: string;
}> {
  const compiled = await loadCompiledTemplateFile(options.inputPath);

  if (!options.apiKey || (!options.templateId && !options.pushTemp)) {
    return { compiled };
  }

  const resolvedBaseUrl = (options.baseUrl ?? process.env.CREDIFY_BASE_URL)?.trim();
  if (!resolvedBaseUrl) {
    throw new Error(
      "--base-url (or CREDIFY_BASE_URL) is required for server-side template previews (for example, https://your-credify.example.com/api/v1).",
    );
  }

  const client = new CredifyClient({
    apiKey: options.apiKey,
    baseUrl: resolvedBaseUrl,
    fetch: options.fetchFn,
  });

  const format =
    options.format ?? (options.outPath?.toLowerCase().endsWith(".png") ? "png" : "svg");

  let targetTemplateId = options.templateId;
  let createdTempId: string | null = null;

  try {
    if (!targetTemplateId && options.pushTemp) {
      const tempTemplate = await client.templates.create({
        ...(compiled as unknown as CreateTemplateInput),
        name: `${compiled.name} (CLI Temp Preview)`,
      });
      createdTempId = tempTemplate.id;
      targetTemplateId = tempTemplate.id;
    }

    if (!targetTemplateId) {
      return { compiled };
    }

    const preview = await client.templates.preview(targetTemplateId, {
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
      await client.templates.delete(createdTempId).catch(() => undefined);
    }
  }
}
