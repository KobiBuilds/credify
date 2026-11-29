import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { ALL_WEBHOOK_EVENTS, CREDIFY_API_VERSION } from "@credify/helpers";

export interface CredifyOpenApiDocument extends Omit<OpenAPIObject, "openapi"> {
  openapi: "3.1.0";
}

type SchemaObject = NonNullable<NonNullable<OpenAPIObject["components"]>["schemas"]>[string];

const CREDENTIAL_EVIDENCE_ITEM_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    id: { type: "string", format: "uri" },
    name: { type: "string" },
    narrative: { type: "string" },
  },
};

const CUSTOM_FIELDS_SCHEMA: SchemaObject = {
  type: "object",
  additionalProperties: {
    oneOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }],
  },
};

const BATCH_CREDENTIAL_ITEM_SCHEMA: SchemaObject = {
  type: "object",
  required: ["recipientName", "recipientEmail"],
  properties: {
    recipientName: { type: "string", minLength: 1, maxLength: 200 },
    recipientEmail: { type: "string", format: "email", maxLength: 320 },
    achievementName: { type: "string", minLength: 1, maxLength: 200 },
    achievementDescription: { type: "string", minLength: 1, maxLength: 4000 },
    achievementCriteriaNarrative: { type: "string", maxLength: 4000 },
    achievementImageUrl: { type: "string", format: "uri", maxLength: 2048 },
    expiresAt: { type: "string", format: "date-time" },
    customFields: CUSTOM_FIELDS_SCHEMA,
    evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA },
    sendRecipientEmail: { type: "boolean" },
  },
};

const V1_DTO_SCHEMA_OVERRIDES: Record<string, SchemaObject> = {
  IssueV1CredentialDto: {
    type: "object",
    required: ["recipientName", "recipientEmail"],
    properties: {
      standardType: { type: "string", enum: ["OBV3"] },
      templateId: { type: "string", format: "uuid" },
      recipientName: { type: "string", minLength: 1, maxLength: 200 },
      recipientEmail: { type: "string", format: "email", maxLength: 320 },
      achievementName: { type: "string", minLength: 1, maxLength: 200 },
      achievementDescription: { type: "string", minLength: 1, maxLength: 4000 },
      achievementCriteriaNarrative: { type: "string", maxLength: 4000 },
      achievementImageUrl: { type: "string", format: "uri", maxLength: 2048 },
      expiresAt: { type: "string", format: "date-time" },
      customFields: CUSTOM_FIELDS_SCHEMA,
      evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA },
      isTest: { type: "boolean" },
      sendRecipientEmail: { type: "boolean" },
    },
  },
  BatchIssueCredentialsDto: {
    type: "object",
    required: ["items"],
    properties: {
      templateId: { type: "string", format: "uuid" },
      isTest: { type: "boolean" },
      sendRecipientEmail: { type: "boolean" },
      items: {
        type: "array",
        minItems: 1,
        maxItems: 500,
        items: BATCH_CREDENTIAL_ITEM_SCHEMA,
      },
    },
  },
  PatchCredentialDto: {
    type: "object",
    properties: {
      recipientName: { type: "string", minLength: 1, maxLength: 200 },
      recipientEmail: { type: "string", format: "email", maxLength: 320 },
      achievementName: { type: "string", minLength: 1, maxLength: 200 },
      achievementDescription: { type: "string", minLength: 1, maxLength: 4000 },
      achievementCriteriaNarrative: { type: "string", maxLength: 4000, nullable: true },
      achievementImageUrl: { type: "string", format: "uri", nullable: true },
      expiresAt: { type: "string", format: "date-time", nullable: true },
      customFields: { ...CUSTOM_FIELDS_SCHEMA, nullable: true },
      evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA, nullable: true },
    },
  },
  RevokeCredentialDto: {
    type: "object",
    required: ["reason"],
    properties: {
      reason: { type: "string", minLength: 1, maxLength: 500 },
    },
  },
  CreateWebhookEndpointDto: {
    type: "object",
    required: ["url", "events"],
    properties: {
      url: { type: "string", format: "uri", minLength: 8, maxLength: 2048 },
      description: { type: "string", maxLength: 500 },
      events: {
        type: "array",
        minItems: 1,
        items: { type: "string", enum: [...ALL_WEBHOOK_EVENTS] },
      },
      isActive: { type: "boolean" },
    },
  },
  UpdateWebhookEndpointDto: {
    type: "object",
    properties: {
      url: { type: "string", format: "uri", minLength: 8, maxLength: 2048 },
      description: { type: "string", maxLength: 500, nullable: true },
      events: {
        type: "array",
        minItems: 1,
        items: { type: "string", enum: [...ALL_WEBHOOK_EVENTS] },
      },
      isActive: { type: "boolean" },
    },
  },
  RosterMappingEntryDto: {
    type: "object",
    required: ["sourceHeader"],
    properties: {
      columnIndex: { type: "integer", minimum: 0 },
      sourceHeader: { type: "string", maxLength: 256 },
      targetField: { type: "string", maxLength: 128, nullable: true },
    },
  },
  CreateRosterPreflightDto: {
    type: "object",
    properties: {
      fileName: { type: "string", maxLength: 255 },
      csvText: { type: "string" },
      templateId: { type: "string", format: "uuid" },
      isTest: { type: "boolean" },
      sheetName: { type: "string", maxLength: 128 },
      mappingJson: { type: "string" },
      mapping: {
        type: "array",
        items: { $ref: "#/components/schemas/RosterMappingEntryDto" },
      },
    },
  },
  UpdateRosterMappingDto: {
    type: "object",
    required: ["mappings"],
    properties: {
      templateId: { type: "string", format: "uuid", nullable: true },
      isTest: { type: "boolean" },
      mappings: {
        type: "array",
        items: { $ref: "#/components/schemas/RosterMappingEntryDto" },
      },
    },
  },
  PatchRosterRowDto: {
    type: "object",
    properties: {
      recipientName: { type: "string", maxLength: 200 },
      recipientEmail: { type: "string", maxLength: 320 },
      achievementName: { type: "string", maxLength: 200 },
      achievementDescription: { type: "string", maxLength: 4000 },
      achievementCriteriaNarrative: { type: "string", maxLength: 4000, nullable: true },
      achievementImageUrl: { type: "string", format: "uri", maxLength: 2048, nullable: true },
      expiresAt: { type: "string", maxLength: 128, nullable: true },
      sendRecipientEmail: { type: "boolean", nullable: true },
      customFields: { ...CUSTOM_FIELDS_SCHEMA, nullable: true },
    },
  },
  DispatchRosterDto: {
    type: "object",
    properties: {
      skipInvalidRows: { type: "boolean" },
      deduplicateEmails: { type: "boolean" },
      sendRecipientEmail: { type: "boolean" },
    },
  },
};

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
    .addServer("/", "Credify API Server")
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
    const schema = V1_DTO_SCHEMA_OVERRIDES[name] ?? allSchemas[name];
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
    const schema = V1_DTO_SCHEMA_OVERRIDES[key] ?? allSchemas[key];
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
