import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { CREDIFY_API_VERSION } from "@credify/helpers";

export interface CredifyOpenApiDocument extends Omit<OpenAPIObject, "openapi"> {
  openapi: "3.1.0";
}

let cachedDocument: CredifyOpenApiDocument | null = null;

function collectSchemaRefs(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectSchemaRefs(item, out);
    }
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "$ref" && typeof v === "string" && v.startsWith("#/components/schemas/")) {
      out.add(v.slice("#/components/schemas/".length));
    } else {
      collectSchemaRefs(v, out);
    }
  }
}

export function buildV1OpenApiDocument(app: INestApplication): CredifyOpenApiDocument {
  const config = new DocumentBuilder()
    .setTitle("Credify B2B Issuance API")
    .setDescription(
      "Open-source Open Badges 3.0 & W3C Verifiable Credentials B2B Issuance, Batch, Templates, and Webhooks API.",
    )
    .setVersion(CREDIFY_API_VERSION)
    .addBearerAuth({
      type: "http",
      scheme: "bearer",
      bearerFormat: "cred_live_* / cred_test_* or JWT",
      description: "Workspace-scoped API key (`cred_live_*` / `cred_test_*`) or user JWT.",
    })
    .addServer("/api", "Credify API Server")
    .build();

  const rawDoc = SwaggerModule.createDocument(app, config, {
    deepScanRoutes: true,
  });

  const filteredPaths: OpenAPIObject["paths"] = {};
  for (const pathKey of Object.keys(rawDoc.paths).sort()) {
    if (pathKey.startsWith("/api/v1/") || pathKey.startsWith("/v1/")) {
      filteredPaths[pathKey] = rawDoc.paths[pathKey];
    }
  }

  // Transitively collect only schemas referenced by /api/v1/* paths for deterministic parity
  const allSchemas = rawDoc.components?.schemas ?? {};
  const needed = new Set<string>();
  collectSchemaRefs(filteredPaths, needed);
  const queue = Array.from(needed);
  while (queue.length > 0) {
    const name = queue.shift()!;
    const schema = allSchemas[name];
    if (!schema) continue;
    const nested = new Set<string>();
    collectSchemaRefs(schema, nested);
    for (const ref of nested) {
      if (!needed.has(ref)) {
        needed.add(ref);
        queue.push(ref);
      }
    }
  }

  const filteredSchemas: NonNullable<NonNullable<OpenAPIObject["components"]>["schemas"]> = {};
  for (const key of Array.from(needed).sort()) {
    const schema = allSchemas[key];
    if (schema) {
      filteredSchemas[key] = schema;
    }
  }

  const normalized: CredifyOpenApiDocument = {
    ...rawDoc,
    openapi: "3.1.0",
    paths: filteredPaths,
    components: {
      ...(rawDoc.components ?? {}),
      schemas: filteredSchemas,
    },
  };

  cachedDocument = normalized;
  return normalized;
}

export function getCachedV1OpenApiDocument(): CredifyOpenApiDocument | null {
  return cachedDocument;
}
