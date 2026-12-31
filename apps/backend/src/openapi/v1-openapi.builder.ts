import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import {
  ALL_ARTIFACT_KINDS,
  ALL_CREDENTIAL_STATUS_MODES,
  ALL_CREDENTIAL_VISIBILITIES,
  ALL_DESIGN_DATE_FORMATS,
  ALL_DESIGN_FONT_FAMILIES,
  ALL_DESIGN_KINDS,
  ALL_DESIGN_PRESETS,
  ALL_DESIGN_STARTER_CATEGORIES,
  ALL_DESIGN_STARTER_KEYS,
  ALL_DESIGN_TINT_MODES,
  ALL_WEBHOOK_EVENTS,
  CREDIFY_API_VERSION,
} from "@credify/helpers";

export interface CredifyOpenApiDocument extends Omit<OpenAPIObject, "openapi"> {
  openapi: "3.1.0";
}

type SchemaObject = NonNullable<NonNullable<OpenAPIObject["components"]>["schemas"]>[string];
type ParameterObject = {
  name: string;
  in: "query" | "header" | "path";
  required: boolean;
  description?: string;
  schema: SchemaObject;
};

const DESIGN_KINDS = [...ALL_DESIGN_KINDS];
const DESIGN_PRESETS = [...ALL_DESIGN_PRESETS];
const DESIGN_STARTER_KEYS = [...ALL_DESIGN_STARTER_KEYS];
const DESIGN_STARTER_CATEGORIES = [...ALL_DESIGN_STARTER_CATEGORIES];
const DESIGN_FONT_FAMILIES = [...ALL_DESIGN_FONT_FAMILIES];
const DESIGN_DATE_FORMATS = [...ALL_DESIGN_DATE_FORMATS];
const DESIGN_TINT_MODES = [...ALL_DESIGN_TINT_MODES];

const CREDENTIAL_STATUS_MODES = [...ALL_CREDENTIAL_STATUS_MODES];
const CREDENTIAL_VISIBILITIES = [...ALL_CREDENTIAL_VISIBILITIES];
const ARTIFACT_KINDS = [...ALL_ARTIFACT_KINDS];
const CREDENTIAL_STATUSES = [
  "PENDING",
  "PROCESSING",
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
  "EXPIRED",
  "FAILED",
];
const EFFECTIVE_CREDENTIAL_STATUSES = [...CREDENTIAL_STATUSES, "NOT_YET_VALID"];

const BATCH_STATUSES = [
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "PARTIAL_FAILURE",
  "FAILED",
  "CANCELLED",
];

const ASYNC_JOB_TYPES = [
  "BATCH_ISSUANCE",
  "CREDENTIAL_RENDER",
  "CREDENTIAL_RERENDER",
  "RECIPIENT_EMAIL",
  "WEBHOOK_DELIVERY",
  "LMS_ISSUANCE",
  "DATA_EXPORT",
];

const ASYNC_JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "PARTIAL_FAILURE",
  "FAILED",
  "CANCELLED",
];

const AUDIT_ACTOR_TYPES = ["USER", "API_KEY", "MCP_OAUTH", "SYSTEM", "LMS", "WEBHOOK"];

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

const DESIGN_TEXT_ELEMENT_SCHEMA: SchemaObject = {
  type: "object",
  required: [
    "id",
    "type",
    "binding",
    "x",
    "y",
    "width",
    "height",
    "fontFamily",
    "minFontSize",
    "maxFontSize",
    "fontWeight",
    "color",
    "align",
  ],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 100 },
    type: { type: "string", enum: ["text"] },
    binding: { type: "string", minLength: 1 },
    x: { type: "number", minimum: 0, maximum: 4096 },
    y: { type: "number", minimum: 0, maximum: 4096 },
    width: { type: "number", minimum: 1, maximum: 4096 },
    height: { type: "number", minimum: 1, maximum: 4096 },
    fontFamily: {
      anyOf: [
        {
          type: "string",
          enum: DESIGN_FONT_FAMILIES,
        },
        {
          type: "string",
          pattern: "^org_font:[a-z0-9_-]{4,64}$",
        },
      ],
    },
    minFontSize: { type: "number", minimum: 4, maximum: 400 },
    maxFontSize: { type: "number", minimum: 6, maximum: 400 },
    fontWeight: { type: "integer", enum: [400, 500, 600, 700] },
    color: { type: "string" },
    align: { type: "string", enum: ["left", "center", "right"] },
    direction: { type: "string", enum: ["ltr", "rtl", "auto"] },
    maxLines: { type: "integer", minimum: 1, maximum: 20 },
    dateFormat: { type: "string", enum: DESIGN_DATE_FORMATS },
  },
};

const DESIGN_QR_ELEMENT_SCHEMA: SchemaObject = {
  type: "object",
  required: ["id", "type", "x", "y", "size"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 100 },
    type: { type: "string", enum: ["qr"] },
    x: { type: "number", minimum: 0, maximum: 4096 },
    y: { type: "number", minimum: 0, maximum: 4096 },
    size: { type: "number", minimum: 24, maximum: 2048 },
    foregroundColor: { type: "string" },
    backgroundColor: { type: "string" },
  },
};

const DESIGN_LOGO_ELEMENT_SCHEMA: SchemaObject = {
  type: "object",
  required: ["id", "type", "x", "y", "width", "height"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 100 },
    type: { type: "string", enum: ["logo"] },
    x: { type: "number", minimum: 0, maximum: 4096 },
    y: { type: "number", minimum: 0, maximum: 4096 },
    width: { type: "number", minimum: 1, maximum: 4096 },
    height: { type: "number", minimum: 1, maximum: 4096 },
    objectFit: { type: "string", enum: ["contain", "cover"] },
  },
};

const DESIGN_IMAGE_ELEMENT_SCHEMA: SchemaObject = {
  type: "object",
  required: ["id", "type", "x", "y", "width", "height"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 100 },
    type: { type: "string", enum: ["image"] },
    source: { type: "string", enum: ["storage", "binding"] },
    storageKey: { type: "string", minLength: 1, maxLength: 512 },
    binding: { type: "string", pattern: "^\\{\\{custom\\.[a-zA-Z0-9_.-]+\\}\\}$" },
    x: { type: "number", minimum: 0, maximum: 4096 },
    y: { type: "number", minimum: 0, maximum: 4096 },
    width: { type: "number", minimum: 1, maximum: 4096 },
    height: { type: "number", minimum: 1, maximum: 4096 },
    objectFit: { type: "string", enum: ["contain", "cover"] },
    borderRadius: { type: "number", minimum: 0, maximum: 512 },
  },
};

const OBV3_ALIGNMENT_ITEM_SCHEMA: SchemaObject = {
  type: "object",
  required: ["targetName", "targetUrl"],
  properties: {
    targetName: { type: "string", minLength: 1, maxLength: 200 },
    targetUrl: { type: "string", format: "uri", maxLength: 2048 },
    targetCode: { type: "string", maxLength: 100 },
    targetDescription: { type: "string", maxLength: 1000 },
    targetFramework: { type: "string", maxLength: 200 },
    targetType: { type: "string", maxLength: 100 },
  },
};

const OBV3_RESULT_DESCRIPTION_ITEM_SCHEMA: SchemaObject = {
  type: "object",
  required: ["name", "resultType"],
  properties: {
    id: { type: "string", maxLength: 2048 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    resultType: { type: "string", maxLength: 100 },
    valueMin: { type: "string", maxLength: 100 },
    valueMax: { type: "string", maxLength: 100 },
    requiredValue: { type: "string", maxLength: 100 },
    requiredLevel: { type: "string", maxLength: 2048 },
    allowedValue: { type: "array", maxItems: 50, items: { type: "string", maxLength: 100 } },
    alignment: { type: "array", maxItems: 10, items: OBV3_ALIGNMENT_ITEM_SCHEMA },
  },
};

const OBV3_RESULT_ITEM_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    value: { type: "string", maxLength: 100 },
    achievedLevel: { type: "string", maxLength: 2048 },
    status: {
      type: "string",
      enum: ["Completed", "Enrolled", "Failed", "InProgress", "OnHold", "Provisional", "Withdrew"],
    },
    resultDescription: { type: "string", maxLength: 2048 },
    alignment: { type: "array", maxItems: 10, items: OBV3_ALIGNMENT_ITEM_SCHEMA },
  },
};

const ACHIEVEMENT_METADATA_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    criteriaUrl: { type: "string", format: "uri", maxLength: 2048 },
    externalAchievementId: { type: "string", format: "uri", maxLength: 2048 },
    creditsAvailable: { type: "number", minimum: 0, maximum: 10000 },
    humanCode: { type: "string", maxLength: 100 },
    fieldOfStudy: { type: "string", maxLength: 200 },
    specialization: { type: "string", maxLength: 200 },
    tag: { type: "array", maxItems: 25, items: { type: "string", maxLength: 100 } },
    version: { type: "string", maxLength: 64 },
    inLanguage: { type: "string", maxLength: 32 },
    alignment: { type: "array", maxItems: 25, items: OBV3_ALIGNMENT_ITEM_SCHEMA },
    resultDescription: { type: "array", maxItems: 25, items: OBV3_RESULT_DESCRIPTION_ITEM_SCHEMA },
  },
};

const ACHIEVEMENT_SUBJECT_METADATA_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    recipientDid: { type: "string", maxLength: 512 },
    creditsEarned: { type: "number", minimum: 0, maximum: 10000 },
    activityStartDate: { type: "string", format: "date-time" },
    activityEndDate: { type: "string", format: "date-time" },
    licenseNumber: { type: "string", maxLength: 128 },
    role: { type: "string", maxLength: 200 },
    term: { type: "string", maxLength: 100 },
    narrative: { type: "string", maxLength: 4000 },
    result: { type: "array", maxItems: 25, items: OBV3_RESULT_ITEM_SCHEMA },
  },
};

const EXTENSIBLE_STANDARD_TYPE_SCHEMA: SchemaObject = {
  type: "string",
  description:
    "Credential standard identifier (known values: OBV3; extensible for future standards).",
  examples: ["OBV3"],
};

const EXTENSIBLE_PROOF_FORMAT_SCHEMA: SchemaObject = {
  type: "string",
  description:
    "Cryptographic proof envelope format (known values: DATA_INTEGRITY, VC_JWT; extensible for future formats such as SD_JWT_VC).",
  examples: ["DATA_INTEGRITY", "VC_JWT"],
};

const EXTENSIBLE_CRYPTOSUITE_SCHEMA: SchemaObject = {
  type: "string",
  description:
    "Cryptographic signing suite (known values: eddsa-rdfc-2022, ecdsa-sd-2023; extensible for future suites).",
  examples: ["eddsa-rdfc-2022", "ecdsa-sd-2023"],
};

const MANDATORY_POINTERS_SCHEMA: SchemaObject = {
  type: "array",
  maxItems: 30,
  items: {
    type: "string",
    pattern: "^(/([^/~]|~0|~1)*)+$",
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
    achievementType: { type: "string", maxLength: 100 },
    achievementMetadata: ACHIEVEMENT_METADATA_SCHEMA,
    subjectMetadata: ACHIEVEMENT_SUBJECT_METADATA_SCHEMA,
    issuedAt: { type: "string", format: "date-time" },
    validFrom: { type: "string", format: "date-time" },
    statusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
    expiresAt: { type: "string", format: "date-time", nullable: true },
    externalId: { type: "string", minLength: 1, maxLength: 255 },
    revokedAt: { type: "string", format: "date-time" },
    revocationReason: { type: "string", minLength: 1, maxLength: 500 },
    customFields: CUSTOM_FIELDS_SCHEMA,
    evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA },
    cryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
    mandatoryPointers: MANDATORY_POINTERS_SCHEMA,
    visibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
    sendRecipientEmail: { type: "boolean" },
  },
};

const V1_DTO_SCHEMA_OVERRIDES: Record<string, SchemaObject> = {
  AchievementMetadataDto: ACHIEVEMENT_METADATA_SCHEMA,
  AchievementSubjectMetadataDto: ACHIEVEMENT_SUBJECT_METADATA_SCHEMA,
  IssuedCredentialArtifactDto: {
    type: "object",
    required: [
      "id",
      "kind",
      "label",
      "locale",
      "sortOrder",
      "visibility",
      "hasPdf",
      "hasPng",
      "hasSvg",
      "createdAt",
    ],
    properties: {
      id: { type: "string" },
      kind: { type: "string", enum: ARTIFACT_KINDS },
      label: { type: "string" },
      locale: { type: "string", nullable: true },
      sortOrder: { type: "integer" },
      visibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      hasPdf: { type: "boolean" },
      hasPng: { type: "boolean" },
      hasSvg: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  AttachedEndorsementRecordDto: {
    type: "object",
    required: [
      "id",
      "credentialId",
      "format",
      "endorserDid",
      "endorserName",
      "endorsementComment",
      "payload",
      "attachedAt",
    ],
    properties: {
      id: { type: "string" },
      credentialId: { type: "string" },
      format: { type: "string", enum: ["DATA_INTEGRITY", "VC_JWT"] },
      endorserDid: { type: "string" },
      endorserName: { type: "string", nullable: true },
      endorsementComment: { type: "string", nullable: true },
      payload: {
        oneOf: [{ type: "object", additionalProperties: true }, { type: "string" }],
      },
      attachedAt: { type: "string", format: "date-time" },
    },
  },
  AttachEndorsementDto: {
    type: "object",
    required: ["endorsement"],
    properties: {
      endorsement: {
        oneOf: [{ type: "object", additionalProperties: true }, { type: "string" }],
      },
    },
  },
  AttachEndorsementResponseDto: {
    type: "object",
    required: ["attachment", "items"],
    properties: {
      attachment: { $ref: "#/components/schemas/AttachedEndorsementRecordDto" },
      items: {
        type: "array",
        items: { $ref: "#/components/schemas/AttachedEndorsementRecordDto" },
      },
    },
  },
  DetachEndorsementResponseDto: {
    type: "object",
    required: ["deleted", "items"],
    properties: {
      deleted: { type: "boolean", enum: [true] },
      items: {
        type: "array",
        items: { $ref: "#/components/schemas/AttachedEndorsementRecordDto" },
      },
    },
  },
  CreateEndorsementDto: {
    type: "object",
    required: ["name", "endorsedTargetId", "endorsedTargetType"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      description: { type: "string", maxLength: 2000 },
      endorsedTargetId: { type: "string", maxLength: 2048 },
      endorsedTargetType: { type: "string", enum: ["PROFILE", "ACHIEVEMENT", "CREDENTIAL"] },
      endorsementComment: { type: "string", maxLength: 2000 },
      expiresAt: { type: "string", format: "date-time" },
      isTest: { type: "boolean" },
      externalId: { type: "string", minLength: 1, maxLength: 255 },
    },
  },
  IssuedEndorsementDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "status",
      "name",
      "description",
      "endorsedTargetId",
      "endorsedTargetType",
      "endorsementComment",
      "publicUrl",
      "signedPayloadJson",
      "issuedAt",
      "expiresAt",
      "revokedAt",
      "revocationReason",
      "externalId",
      "isTest",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      status: { type: "string", enum: CREDENTIAL_STATUSES },
      name: { type: "string" },
      description: { type: "string", nullable: true },
      endorsedTargetId: { type: "string" },
      endorsedTargetType: { type: "string", enum: ["PROFILE", "ACHIEVEMENT", "CREDENTIAL"] },
      endorsementComment: { type: "string", nullable: true },
      publicUrl: { type: "string", format: "uri" },
      signedPayloadJson: { type: "object", additionalProperties: true },
      issuedAt: { type: "string", format: "date-time" },
      expiresAt: { type: "string", format: "date-time", nullable: true },
      revokedAt: { type: "string", format: "date-time", nullable: true },
      revocationReason: { type: "string", nullable: true },
      externalId: { type: "string", nullable: true },
      isTest: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  PaginatedEndorsementsDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: { type: "array", items: { $ref: "#/components/schemas/IssuedEndorsementDto" } },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  DesignOverlayElementDto: {
    oneOf: [
      DESIGN_TEXT_ELEMENT_SCHEMA,
      DESIGN_QR_ELEMENT_SCHEMA,
      DESIGN_LOGO_ELEMENT_SCHEMA,
      DESIGN_IMAGE_ELEMENT_SCHEMA,
    ],
  },
  RenderWarningDto: {
    type: "object",
    required: ["elementId", "binding", "reason", "fittedFontSize"],
    properties: {
      elementId: { type: "string" },
      binding: { type: "string" },
      reason: { type: "string", enum: ["TEXT_OVERFLOW", "MIN_FONT_REACHED"] },
      fittedFontSize: { type: "number" },
    },
  },
  DesignStarterCatalogItemDto: {
    type: "object",
    required: [
      "key",
      "kind",
      "category",
      "name",
      "description",
      "preset",
      "widthPx",
      "heightPx",
      "transparentBg",
      "defaultAccentColorHex",
      "supportsBrandTint",
      "defaultElements",
    ],
    properties: {
      key: { type: "string", enum: DESIGN_STARTER_KEYS },
      kind: { type: "string", enum: DESIGN_KINDS },
      category: { type: "string", enum: DESIGN_STARTER_CATEGORIES },
      name: { type: "string" },
      description: { type: "string" },
      preset: { type: "string", enum: DESIGN_PRESETS },
      widthPx: { type: "integer" },
      heightPx: { type: "integer" },
      transparentBg: { type: "boolean" },
      defaultAccentColorHex: { type: "string" },
      supportsBrandTint: { type: "boolean" },
      defaultElements: {
        type: "array",
        items: { $ref: "#/components/schemas/DesignOverlayElementDto" },
      },
    },
  },
  ListDesignStartersResponseDto: {
    type: "object",
    required: ["items"],
    properties: {
      items: {
        type: "array",
        items: { $ref: "#/components/schemas/DesignStarterCatalogItemDto" },
      },
    },
  },
  CreateDesignDto: {
    type: "object",
    required: ["name"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 160 },
      description: { type: "string", maxLength: 1000 },
      kind: { type: "string", enum: DESIGN_KINDS },
      preset: { type: "string", enum: DESIGN_PRESETS },
      widthPx: { type: "integer", minimum: 256, maximum: 4096 },
      heightPx: { type: "integer", minimum: 256, maximum: 4096 },
      transparentBg: { type: "boolean" },
      starterKey: { type: "string", enum: DESIGN_STARTER_KEYS },
      tintMode: { type: "string", enum: DESIGN_TINT_MODES },
      accentColorHex: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
      backgroundSvg: { type: "string" },
      backgroundPngBase64: { type: "string" },
      backgroundStorageKey: { type: "string", maxLength: 512 },
      elements: {
        type: "array",
        maxItems: 50,
        items: { $ref: "#/components/schemas/DesignOverlayElementDto" },
      },
    },
  },
  UpdateDesignDto: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 160 },
      description: { type: "string", maxLength: 1000, nullable: true },
      preset: { type: "string", enum: DESIGN_PRESETS },
      widthPx: { type: "integer", minimum: 256, maximum: 4096 },
      heightPx: { type: "integer", minimum: 256, maximum: 4096 },
      transparentBg: { type: "boolean" },
      starterKey: { type: "string", enum: DESIGN_STARTER_KEYS, nullable: true },
      tintMode: { type: "string", enum: DESIGN_TINT_MODES },
      accentColorHex: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$", nullable: true },
      backgroundSvg: { type: "string" },
      backgroundPngBase64: { type: "string" },
      backgroundStorageKey: { type: "string", maxLength: 512, nullable: true },
      elements: {
        type: "array",
        maxItems: 50,
        items: { $ref: "#/components/schemas/DesignOverlayElementDto" },
      },
    },
  },
  PreviewDesignDraftDto: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 160 },
      widthPx: { type: "integer", minimum: 256, maximum: 4096 },
      heightPx: { type: "integer", minimum: 256, maximum: 4096 },
      transparentBg: { type: "boolean" },
      starterKey: { type: ["string", "null"], enum: [...DESIGN_STARTER_KEYS, null] },
      tintMode: { type: "string", enum: DESIGN_TINT_MODES },
      accentColorHex: { type: ["string", "null"], pattern: "^#[0-9a-fA-F]{6}$" },
      elements: {
        type: "array",
        maxItems: 50,
        items: { $ref: "#/components/schemas/DesignOverlayElementDto" },
      },
    },
  },
  PreviewDesignDto: {
    type: "object",
    properties: {
      sampleData: {
        type: "object",
        additionalProperties: true,
      },
      format: { type: "string", enum: ["png", "svg", "pdf"] },
      isTest: { type: "boolean" },
      draft: { $ref: "#/components/schemas/PreviewDesignDraftDto" },
    },
  },
  UploadDesignAssetDto: {
    type: "object",
    required: ["mimeType", "dataBase64"],
    properties: {
      fileName: { type: "string", maxLength: 200 },
      mimeType: {
        type: "string",
        enum: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
      },
      dataBase64: { type: "string", minLength: 1, maxLength: 4500000 },
    },
  },
  UploadDesignAssetResponseDto: {
    type: "object",
    required: ["storageKey", "contentType", "sizeBytes", "url"],
    properties: {
      storageKey: { type: "string" },
      contentType: { type: "string" },
      sizeBytes: { type: "integer", minimum: 1 },
      url: { type: "string" },
    },
  },
  DesignTemplateDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "name",
      "description",
      "kind",
      "preset",
      "widthPx",
      "heightPx",
      "transparentBg",
      "starterKey",
      "tintMode",
      "accentColorHex",
      "backgroundStorageKey",
      "backgroundContentType",
      "backgroundUrl",
      "elements",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      name: { type: "string" },
      description: { type: "string", nullable: true },
      kind: { type: "string", enum: DESIGN_KINDS },
      preset: { type: "string", enum: DESIGN_PRESETS },
      widthPx: { type: "integer" },
      heightPx: { type: "integer" },
      transparentBg: { type: "boolean" },
      starterKey: { type: "string", enum: DESIGN_STARTER_KEYS, nullable: true },
      tintMode: { type: "string", enum: DESIGN_TINT_MODES },
      accentColorHex: { type: "string", nullable: true },
      backgroundStorageKey: { type: "string", nullable: true },
      backgroundContentType: { type: "string", nullable: true },
      backgroundUrl: { type: "string", nullable: true },
      elements: {
        type: "array",
        items: { $ref: "#/components/schemas/DesignOverlayElementDto" },
      },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  DesignSummaryDto: {
    type: "object",
    required: [
      "id",
      "name",
      "kind",
      "preset",
      "widthPx",
      "heightPx",
      "starterKey",
      "tintMode",
      "accentColorHex",
      "backgroundUrl",
    ],
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      kind: { type: "string", enum: DESIGN_KINDS },
      preset: { type: "string", enum: DESIGN_PRESETS },
      widthPx: { type: "integer" },
      heightPx: { type: "integer" },
      starterKey: { type: "string", enum: DESIGN_STARTER_KEYS, nullable: true },
      tintMode: { type: "string", enum: DESIGN_TINT_MODES },
      accentColorHex: { type: "string", nullable: true },
      backgroundUrl: { type: "string", nullable: true },
    },
  },
  ListDesignsResponseDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: {
        type: "array",
        items: { $ref: "#/components/schemas/DesignTemplateDto" },
      },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  DesignPreviewResponseDto: {
    type: "object",
    required: ["contentType", "dataUrlOrSvg", "warnings"],
    properties: {
      contentType: { type: "string" },
      dataUrlOrSvg: { type: "string" },
      warnings: {
        type: "array",
        items: { $ref: "#/components/schemas/RenderWarningDto" },
      },
    },
  },
  CreateAchievementDto: {
    type: "object",
    required: ["name", "description"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      description: { type: "string", minLength: 1, maxLength: 4000 },
      criteriaNarrative: { type: "string", maxLength: 4000 },
      certificateDesignId: { type: "string", nullable: true },
      badgeDesignId: { type: "string", nullable: true },
      achievementType: { type: "string", maxLength: 100 },
      achievementMetadata: ACHIEVEMENT_METADATA_SCHEMA,
      defaultCryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
      defaultMandatoryPointers: MANDATORY_POINTERS_SCHEMA,
      defaultExpiresInDays: { type: "integer", minimum: 1, maximum: 36500, nullable: true },
      defaultStatusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
      defaultLocale: {
        type: "string",
        pattern: "^[a-z]{2,3}(-[A-Za-z]{2,4})?$",
        nullable: true,
      },
      searchEngineIndexing: { type: "boolean", nullable: true },
      defaultVisibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      preventDuplicateRecipientEmail: { type: "boolean" },
      isPublicCatalog: { type: "boolean" },
      enrollUrl: { type: "string", format: "uri", maxLength: 512, nullable: true },
      emailSubjectTemplate: { type: "string", maxLength: 200, nullable: true },
      emailIntroText: { type: "string", maxLength: 1000, nullable: true },
    },
  },
  UpdateAchievementDto: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      description: { type: "string", minLength: 1, maxLength: 4000 },
      criteriaNarrative: { type: "string", maxLength: 4000, nullable: true },
      certificateDesignId: { type: "string", nullable: true },
      badgeDesignId: { type: "string", nullable: true },
      achievementType: { type: "string", maxLength: 100, nullable: true },
      achievementMetadata: { ...ACHIEVEMENT_METADATA_SCHEMA, nullable: true },
      defaultCryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
      defaultMandatoryPointers: { ...MANDATORY_POINTERS_SCHEMA, nullable: true },
      defaultExpiresInDays: { type: "integer", minimum: 1, maximum: 36500, nullable: true },
      defaultStatusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
      defaultLocale: {
        type: "string",
        pattern: "^[a-z]{2,3}(-[A-Za-z]{2,4})?$",
        nullable: true,
      },
      searchEngineIndexing: { type: "boolean", nullable: true },
      defaultVisibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      preventDuplicateRecipientEmail: { type: "boolean" },
      isPublicCatalog: { type: "boolean" },
      enrollUrl: { type: "string", format: "uri", maxLength: 512, nullable: true },
      emailSubjectTemplate: { type: "string", maxLength: 200, nullable: true },
      emailIntroText: { type: "string", maxLength: 1000, nullable: true },
    },
  },
  AchievementDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "name",
      "description",
      "criteriaNarrative",
      "certificateDesignId",
      "badgeDesignId",
      "certificateDesign",
      "badgeDesign",
      "achievementType",
      "achievementMetadata",
      "defaultCryptosuite",
      "defaultMandatoryPointers",
      "defaultExpiresInDays",
      "defaultStatusMode",
      "defaultLocale",
      "searchEngineIndexing",
      "defaultVisibility",
      "preventDuplicateRecipientEmail",
      "isPublicCatalog",
      "enrollUrl",
      "emailSubjectTemplate",
      "emailIntroText",
      "attachedEndorsements",
      "publicAchievementUrl",
      "publicBadgeImageUrl",
      "canonicalAchievementId",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      name: { type: "string" },
      description: { type: "string" },
      criteriaNarrative: { type: "string", nullable: true },
      certificateDesignId: { type: "string", nullable: true },
      badgeDesignId: { type: "string", nullable: true },
      certificateDesign: { $ref: "#/components/schemas/DesignSummaryDto", nullable: true },
      badgeDesign: { $ref: "#/components/schemas/DesignSummaryDto", nullable: true },
      achievementType: { type: "string", nullable: true },
      achievementMetadata: { ...ACHIEVEMENT_METADATA_SCHEMA, nullable: true },
      defaultCryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
      defaultMandatoryPointers: { ...MANDATORY_POINTERS_SCHEMA, nullable: true },
      defaultExpiresInDays: { type: "integer", nullable: true },
      defaultStatusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
      defaultLocale: { type: "string", nullable: true },
      searchEngineIndexing: { type: "boolean", nullable: true },
      defaultVisibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      preventDuplicateRecipientEmail: { type: "boolean" },
      isPublicCatalog: { type: "boolean" },
      enrollUrl: { type: "string", format: "uri", nullable: true },
      emailSubjectTemplate: { type: "string", nullable: true },
      emailIntroText: { type: "string", nullable: true },
      attachedEndorsements: {
        type: "array",
        items: { $ref: "#/components/schemas/AttachedEndorsementRecordDto" },
      },
      publicAchievementUrl: { type: "string", format: "uri" },
      publicBadgeImageUrl: { type: "string", format: "uri", nullable: true },
      canonicalAchievementId: { type: "string", format: "uri" },
      issuedCount: { type: "integer" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  ListAchievementsResponseDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: {
        type: "array",
        items: { $ref: "#/components/schemas/AchievementDto" },
      },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  DeletedResponseDto: {
    type: "object",
    required: ["deleted"],
    properties: {
      deleted: { type: "boolean", enum: [true] },
    },
  },
  IssueV1CredentialDto: {
    type: "object",
    required: ["recipientName", "recipientEmail"],
    properties: {
      standardType: EXTENSIBLE_STANDARD_TYPE_SCHEMA,
      achievementId: { type: "string" },
      certificateDesignId: { type: "string" },
      badgeDesignId: { type: "string" },
      recipientName: { type: "string", minLength: 1, maxLength: 200 },
      recipientEmail: { type: "string", format: "email", maxLength: 320 },
      achievementName: { type: "string", minLength: 1, maxLength: 200 },
      achievementDescription: { type: "string", minLength: 1, maxLength: 4000 },
      achievementCriteriaNarrative: { type: "string", maxLength: 4000 },
      achievementImageUrl: { type: "string", format: "uri", maxLength: 2048 },
      achievementType: { type: "string", maxLength: 100 },
      achievementMetadata: ACHIEVEMENT_METADATA_SCHEMA,
      subjectMetadata: ACHIEVEMENT_SUBJECT_METADATA_SCHEMA,
      issuedAt: { type: "string", format: "date-time" },
      validFrom: { type: "string", format: "date-time" },
      statusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
      visibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      expiresAt: { type: "string", format: "date-time", nullable: true },
      externalId: { type: "string", minLength: 1, maxLength: 255 },
      revokedAt: { type: "string", format: "date-time" },
      revocationReason: { type: "string", minLength: 1, maxLength: 500 },
      customFields: CUSTOM_FIELDS_SCHEMA,
      evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA },
      cryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
      mandatoryPointers: MANDATORY_POINTERS_SCHEMA,
      isTest: { type: "boolean" },
      sendRecipientEmail: { type: "boolean" },
    },
  },
  IssuedCredentialDto: {
    type: "object",
    required: [
      "id",
      "publicCode",
      "organizationId",
      "workspaceId",
      "issuerDid",
      "standardType",
      "proofFormat",
      "cryptosuite",
      "statusMode",
      "visibility",
      "status",
      "effectiveStatus",
      "revision",
      "recipientName",
      "recipientEmail",
      "achievementName",
      "achievementDescription",
      "achievementCriteriaNarrative",
      "achievementImageUrl",
      "achievementType",
      "achievementMetadata",
      "subjectMetadata",
      "evidence",
      "customFields",
      "signedPayloadJson",
      "proofSummaryJson",
      "publicCredentialUrl",
      "portalUrl",
      "issuedAt",
      "validFrom",
      "expiresAt",
      "revokedAt",
      "revocationReason",
      "suspendedAt",
      "suspensionReason",
      "certificatePdfKey",
      "certificatePngKey",
      "certificateSvgKey",
      "badgePngKey",
      "badgeSvgKey",
      "ogImageKey",
      "artifacts",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      publicCode: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      issuerDid: { type: "string" },
      standardType: EXTENSIBLE_STANDARD_TYPE_SCHEMA,
      proofFormat: EXTENSIBLE_PROOF_FORMAT_SCHEMA,
      cryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
      mandatoryPointers: { ...MANDATORY_POINTERS_SCHEMA, nullable: true },
      statusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
      visibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      status: { type: "string", enum: CREDENTIAL_STATUSES },
      effectiveStatus: { type: "string", enum: EFFECTIVE_CREDENTIAL_STATUSES },
      revision: { type: "integer" },
      recipientName: { type: "string" },
      recipientEmail: { type: "string", format: "email" },
      achievementName: { type: "string" },
      achievementDescription: { type: "string" },
      achievementCriteriaNarrative: { type: "string", nullable: true },
      achievementImageUrl: { type: "string", nullable: true },
      achievementType: { type: "string", nullable: true },
      achievementMetadata: { ...ACHIEVEMENT_METADATA_SCHEMA, nullable: true },
      subjectMetadata: { ...ACHIEVEMENT_SUBJECT_METADATA_SCHEMA, nullable: true },
      evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA, nullable: true },
      customFields: { ...CUSTOM_FIELDS_SCHEMA, nullable: true },
      signedPayloadJson: { type: "object", additionalProperties: true, nullable: true },
      signedPayloadCompact: { type: "string", nullable: true },
      proofSummaryJson: { type: "object", additionalProperties: true },
      publicCredentialUrl: { type: "string", format: "uri" },
      portalUrl: { type: "string", format: "uri" },
      issuedAt: { type: "string", format: "date-time" },
      validFrom: { type: "string", format: "date-time" },
      expiresAt: { type: "string", format: "date-time", nullable: true },
      revokedAt: { type: "string", format: "date-time", nullable: true },
      revocationReason: { type: "string", nullable: true },
      suspendedAt: { type: "string", format: "date-time", nullable: true },
      suspensionReason: { type: "string", nullable: true },
      certificatePdfKey: { type: "string", nullable: true },
      certificatePngKey: { type: "string", nullable: true },
      certificateSvgKey: { type: "string", nullable: true },
      badgePngKey: { type: "string", nullable: true },
      badgeSvgKey: { type: "string", nullable: true },
      ogImageKey: { type: "string", nullable: true },
      artifacts: {
        type: "array",
        items: { $ref: "#/components/schemas/IssuedCredentialArtifactDto" },
      },
      achievementId: { type: "string", nullable: true },
      certificateDesignId: { type: "string", nullable: true },
      badgeDesignId: { type: "string", nullable: true },
      batchId: { type: "string", nullable: true },
      externalId: { type: "string", nullable: true },
      isTest: { type: "boolean" },
      sendRecipientEmail: { type: "boolean" },
      temporalWorkflowId: { type: "string", nullable: true },
      firstViewedAt: { type: "string", format: "date-time", nullable: true },
      claimedAt: { type: "string", format: "date-time", nullable: true },
      erasedAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  PaginatedCredentialsDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: { type: "array", items: { $ref: "#/components/schemas/IssuedCredentialDto" } },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  DryRunCredentialResponseDto: {
    type: "object",
    required: [
      "dryRun",
      "valid",
      "isTest",
      "standardType",
      "issuerDid",
      "achievementId",
      "certificateDesignId",
      "badgeDesignId",
      "warnings",
      "previewPayloadJson",
    ],
    properties: {
      dryRun: { type: "boolean", enum: [true] },
      valid: { type: "boolean", enum: [true] },
      isTest: { type: "boolean" },
      standardType: EXTENSIBLE_STANDARD_TYPE_SCHEMA,
      cryptosuite: EXTENSIBLE_CRYPTOSUITE_SCHEMA,
      statusMode: { type: "string", enum: CREDENTIAL_STATUS_MODES },
      issuerDid: { type: "string" },
      achievementId: { type: "string", nullable: true },
      certificateDesignId: { type: "string", nullable: true },
      badgeDesignId: { type: "string", nullable: true },
      warnings: { type: "array", items: { $ref: "#/components/schemas/RenderWarningDto" } },
      previewPayloadJson: { type: "object", additionalProperties: true },
    },
  },
  BatchIssueCredentialsDto: {
    type: "object",
    required: ["items"],
    properties: {
      achievementId: { type: "string" },
      certificateDesignId: { type: "string" },
      badgeDesignId: { type: "string" },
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
  EnqueueBatchResponseDto: {
    type: "object",
    required: ["batchId", "status", "totalCount", "isTest"],
    properties: {
      batchId: { type: "string" },
      status: { type: "string", enum: ["QUEUED"] },
      totalCount: { type: "integer" },
      isTest: { type: "boolean" },
    },
  },
  IssuanceBatchErrorItemDto: {
    type: "object",
    required: ["index", "reason"],
    properties: {
      index: { type: "integer" },
      recipientEmail: { type: "string" },
      reason: { type: "string" },
    },
  },
  IssuanceBatchDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "achievementId",
      "certificateDesignId",
      "badgeDesignId",
      "status",
      "isTest",
      "totalCount",
      "processedCount",
      "failedCount",
      "temporalWorkflowId",
      "errors",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      achievementId: { type: "string", nullable: true },
      certificateDesignId: { type: "string", nullable: true },
      badgeDesignId: { type: "string", nullable: true },
      status: { type: "string", enum: BATCH_STATUSES },
      isTest: { type: "boolean" },
      sourceFileName: { type: "string", nullable: true },
      totalCount: { type: "integer" },
      processedCount: { type: "integer" },
      failedCount: { type: "integer" },
      temporalWorkflowId: { type: "string", nullable: true },
      errors: {
        type: "array",
        items: { $ref: "#/components/schemas/IssuanceBatchErrorItemDto" },
      },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  PaginatedBatchesDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: { type: "array", items: { $ref: "#/components/schemas/IssuanceBatchDto" } },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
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
      achievementType: { type: "string", maxLength: 100, nullable: true },
      achievementMetadata: { ...ACHIEVEMENT_METADATA_SCHEMA, nullable: true },
      subjectMetadata: { ...ACHIEVEMENT_SUBJECT_METADATA_SCHEMA, nullable: true },
      validFrom: { type: "string", format: "date-time" },
      expiresAt: { type: "string", format: "date-time", nullable: true },
      visibility: { type: "string", enum: CREDENTIAL_VISIBILITIES },
      customFields: { ...CUSTOM_FIELDS_SCHEMA, nullable: true },
      evidence: { type: "array", items: CREDENTIAL_EVIDENCE_ITEM_SCHEMA, nullable: true },
      reRenderDesignSource: { type: "string", enum: ["snapshot", "live"] },
    },
  },
  ReRenderCredentialDto: {
    type: "object",
    properties: {
      designSource: { type: "string", enum: ["live", "snapshot"] },
    },
  },
  ReRenderCredentialResponseDto: {
    type: "object",
    required: ["credentialId", "jobId", "temporalWorkflowId", "designSource", "status"],
    properties: {
      credentialId: { type: "string" },
      jobId: { type: "string" },
      temporalWorkflowId: { type: "string" },
      designSource: { type: "string", enum: ["live", "snapshot"] },
      status: { type: "string", enum: ["QUEUED"] },
    },
  },
  ResendCredentialEmailResponseDto: {
    type: "object",
    required: ["credentialId", "jobId", "status"],
    properties: {
      credentialId: { type: "string" },
      jobId: { type: "string" },
      status: { type: "string", enum: ["QUEUED"] },
    },
  },
  RevokeCredentialDto: {
    type: "object",
    required: ["reason"],
    properties: {
      reason: { type: "string", minLength: 1, maxLength: 500 },
    },
  },
  SuspendCredentialDto: {
    type: "object",
    properties: {
      reason: { type: "string", maxLength: 500 },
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
  WebhookEndpointDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "url",
      "description",
      "events",
      "isActive",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      url: { type: "string", format: "uri" },
      description: { type: "string", nullable: true },
      events: { type: "array", items: { type: "string", enum: [...ALL_WEBHOOK_EVENTS] } },
      isActive: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  ListWebhookEndpointsResponseDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: { type: "array", items: { $ref: "#/components/schemas/WebhookEndpointDto" } },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  CreateWebhookEndpointResponseDto: {
    type: "object",
    required: ["endpoint", "secret"],
    properties: {
      endpoint: { $ref: "#/components/schemas/WebhookEndpointDto" },
      secret: { type: "string" },
    },
  },
  RotateWebhookSecretDto: {
    type: "object",
    properties: {
      gracePeriodHours: {
        type: "integer",
        minimum: 0,
        maximum: 168,
        description:
          "Dual-key signing grace window in hours (0 for immediate cutover; defaults to 24).",
      },
    },
  },
  RotateWebhookSecretResponseDto: {
    type: "object",
    required: ["endpoint", "secret", "previousSecretExpiresAt"],
    properties: {
      endpoint: { $ref: "#/components/schemas/WebhookEndpointDto" },
      secret: { type: "string" },
      previousSecretExpiresAt: { type: "string", format: "date-time", nullable: true },
    },
  },
  WebhookDeliveryDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "webhookEndpointId",
      "eventId",
      "eventType",
      "isTest",
      "payloadJson",
      "status",
      "attemptCount",
      "httpStatus",
      "responseBodyPreview",
      "errorMessage",
      "replayedFromDeliveryId",
      "nextAttemptAt",
      "deliveredAt",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      webhookEndpointId: { type: "string" },
      eventId: { type: "string" },
      eventType: { type: "string", enum: [...ALL_WEBHOOK_EVENTS] },
      isTest: { type: "boolean" },
      payloadJson: { type: "object", additionalProperties: true },
      status: { type: "string", enum: ["PENDING", "SUCCEEDED", "FAILED"] },
      attemptCount: { type: "integer" },
      httpStatus: { type: "integer", nullable: true },
      responseBodyPreview: { type: "string", nullable: true },
      errorMessage: { type: "string", nullable: true },
      replayedFromDeliveryId: { type: "string", nullable: true },
      nextAttemptAt: { type: "string", format: "date-time", nullable: true },
      deliveredAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  CursorPaginatedWebhookDeliveriesDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: { type: "array", items: { $ref: "#/components/schemas/WebhookDeliveryDto" } },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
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
  RosterColumnMappingDto: {
    type: "object",
    required: [
      "columnIndex",
      "sourceHeader",
      "targetField",
      "confidence",
      "matchSource",
      "sampleValues",
    ],
    properties: {
      columnIndex: { type: "integer" },
      sourceHeader: { type: "string" },
      targetField: { type: "string", nullable: true },
      confidence: { type: "number" },
      matchSource: { type: "string", enum: ["exact", "synonym", "fuzzy", "manual", "unmapped"] },
      sampleValues: { type: "array", items: { type: "string" } },
    },
  },
  RosterRowIssueDto: {
    type: "object",
    required: ["code", "severity", "field", "message"],
    properties: {
      code: { type: "string" },
      severity: { type: "string", enum: ["warning", "error"] },
      field: { type: "string" },
      message: { type: "string" },
      rawValue: { type: "string" },
    },
  },
  RosterNormalizedRowDto: {
    type: "object",
    required: [
      "rowIndex",
      "severity",
      "recipientName",
      "recipientEmail",
      "achievementName",
      "achievementDescription",
      "issues",
      "renderWarnings",
      "hasInlineOverride",
    ],
    properties: {
      rowIndex: { type: "integer" },
      severity: { type: "string", enum: ["valid", "warning", "error"] },
      recipientName: { type: "string" },
      recipientEmail: { type: "string" },
      achievementName: { type: "string" },
      achievementDescription: { type: "string" },
      achievementCriteriaNarrative: { type: "string" },
      achievementImageUrl: { type: "string" },
      expiresAt: { type: "string" },
      rawExpiresAt: { type: "string" },
      sendRecipientEmail: { type: "boolean" },
      customFields: CUSTOM_FIELDS_SCHEMA,
      issues: { type: "array", items: { $ref: "#/components/schemas/RosterRowIssueDto" } },
      renderWarnings: { type: "array", items: { $ref: "#/components/schemas/RenderWarningDto" } },
      hasInlineOverride: { type: "boolean" },
    },
  },
  RosterOverflowPreviewDto: {
    type: "object",
    required: [
      "rowIndex",
      "recipientName",
      "achievementName",
      "warnings",
      "contentType",
      "previewDataUrl",
    ],
    properties: {
      rowIndex: { type: "integer" },
      recipientName: { type: "string" },
      achievementName: { type: "string" },
      warnings: { type: "array", items: { $ref: "#/components/schemas/RenderWarningDto" } },
      contentType: { type: "string" },
      previewDataUrl: { type: "string" },
    },
  },
  RosterPreflightSummaryDto: {
    type: "object",
    required: [
      "totalRows",
      "validCount",
      "warningCount",
      "errorCount",
      "duplicateEmailCount",
      "overflowRowCount",
    ],
    properties: {
      totalRows: { type: "integer" },
      validCount: { type: "integer" },
      warningCount: { type: "integer" },
      errorCount: { type: "integer" },
      duplicateEmailCount: { type: "integer" },
      overflowRowCount: { type: "integer" },
    },
  },
  RosterPreflightDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "achievementId",
      "status",
      "isTest",
      "fileName",
      "fileFormat",
      "sheetName",
      "availableSheets",
      "headers",
      "mappings",
      "summary",
      "overflowPreviews",
      "dispatchedBatchId",
      "expiresAt",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string" },
      achievementId: { type: "string", nullable: true },
      status: { type: "string", enum: ["STAGED", "DISPATCHED", "EXPIRED"] },
      isTest: { type: "boolean" },
      fileName: { type: "string" },
      fileFormat: { type: "string", enum: ["csv", "xlsx"] },
      sheetName: { type: "string", nullable: true },
      availableSheets: { type: "array", items: { type: "string" }, nullable: true },
      headers: { type: "array", items: { type: "string" } },
      mappings: { type: "array", items: { $ref: "#/components/schemas/RosterColumnMappingDto" } },
      summary: { $ref: "#/components/schemas/RosterPreflightSummaryDto" },
      overflowPreviews: {
        type: "array",
        items: { $ref: "#/components/schemas/RosterOverflowPreviewDto" },
      },
      dispatchedBatchId: { type: "string", nullable: true },
      expiresAt: { type: "string", format: "date-time" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  PaginatedRosterRowsDto: {
    type: "object",
    required: ["preflightId", "data", "nextCursor", "hasMore"],
    properties: {
      preflightId: { type: "string" },
      data: { type: "array", items: { $ref: "#/components/schemas/RosterNormalizedRowDto" } },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  PatchRosterRowResponseDto: {
    type: "object",
    required: ["row", "summary"],
    properties: {
      row: { $ref: "#/components/schemas/RosterNormalizedRowDto" },
      summary: { $ref: "#/components/schemas/RosterPreflightSummaryDto" },
    },
  },
  DispatchRosterResponseDto: {
    type: "object",
    required: [
      "preflightId",
      "batchId",
      "status",
      "totalCount",
      "skippedErrorCount",
      "skippedDuplicateCount",
      "isTest",
    ],
    properties: {
      preflightId: { type: "string" },
      batchId: { type: "string" },
      status: { type: "string", enum: ["QUEUED"] },
      totalCount: { type: "integer" },
      skippedErrorCount: { type: "integer" },
      skippedDuplicateCount: { type: "integer" },
      isTest: { type: "boolean" },
    },
  },
  CreateRosterPreflightDto: {
    type: "object",
    properties: {
      fileName: { type: "string", maxLength: 255 },
      csvText: { type: "string" },
      achievementId: { type: "string" },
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
      achievementId: { type: "string", nullable: true },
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
      validFrom: { type: "string", format: "date-time" },
    },
  },
  AsyncJobEventDto: {
    type: "object",
    required: ["id", "jobId", "step", "status", "message", "detailJson", "createdAt"],
    properties: {
      id: { type: "string" },
      jobId: { type: "string" },
      step: { type: "string" },
      status: { type: "string", enum: ["info", "ok", "warning", "error"] },
      message: { type: "string" },
      detailJson: { type: "object", additionalProperties: true, nullable: true },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  AsyncJobDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "type",
      "status",
      "isTest",
      "resourceType",
      "resourceId",
      "title",
      "progressCurrent",
      "progressTotal",
      "failedCount",
      "attemptCount",
      "temporalWorkflowId",
      "createdByUserId",
      "errorSummary",
      "metadataJson",
      "cancelRequestedAt",
      "startedAt",
      "finishedAt",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string", nullable: true },
      type: { type: "string", enum: ASYNC_JOB_TYPES },
      status: { type: "string", enum: ASYNC_JOB_STATUSES },
      isTest: { type: "boolean" },
      resourceType: { type: "string" },
      resourceId: { type: "string" },
      title: { type: "string" },
      progressCurrent: { type: "integer" },
      progressTotal: { type: "integer" },
      failedCount: { type: "integer" },
      attemptCount: { type: "integer" },
      temporalWorkflowId: { type: "string", nullable: true },
      createdByUserId: { type: "string", nullable: true },
      errorSummary: { type: "string", nullable: true },
      metadataJson: { type: "object", additionalProperties: true, nullable: true },
      cancelRequestedAt: { type: "string", format: "date-time", nullable: true },
      startedAt: { type: "string", format: "date-time", nullable: true },
      finishedAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  AsyncJobDetailDto: {
    allOf: [
      { $ref: "#/components/schemas/AsyncJobDto" },
      {
        type: "object",
        required: ["events"],
        properties: {
          events: {
            type: "array",
            items: { $ref: "#/components/schemas/AsyncJobEventDto" },
          },
        },
      },
    ],
  },
  PaginatedAsyncJobsDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: {
        type: "array",
        items: { $ref: "#/components/schemas/AsyncJobDto" },
      },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
  AuditLogDto: {
    type: "object",
    required: [
      "id",
      "organizationId",
      "workspaceId",
      "actorType",
      "actorId",
      "actorLabel",
      "action",
      "resourceType",
      "resourceId",
      "metadataJson",
      "ipHash",
      "requestId",
      "traceId",
      "createdAt",
    ],
    properties: {
      id: { type: "string" },
      organizationId: { type: "string" },
      workspaceId: { type: "string", nullable: true },
      actorType: { type: "string", enum: AUDIT_ACTOR_TYPES },
      actorId: { type: "string", nullable: true },
      actorLabel: { type: "string", nullable: true },
      actorName: { type: "string", nullable: true },
      action: { type: "string" },
      resourceType: { type: "string" },
      resourceId: { type: "string", nullable: true },
      metadataJson: { type: "object", additionalProperties: true, nullable: true },
      ipHash: { type: "string", nullable: true },
      requestId: { type: "string", nullable: true },
      traceId: { type: "string", nullable: true },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  PaginatedAuditLogsDto: {
    type: "object",
    required: ["data", "nextCursor", "hasMore"],
    properties: {
      data: {
        type: "array",
        items: { $ref: "#/components/schemas/AuditLogDto" },
      },
      nextCursor: { type: "string", nullable: true },
      hasMore: { type: "boolean" },
    },
  },
};

interface OperationEnrichment {
  queryParams?: ParameterObject[];
  responses: Record<string, { description: string; schema?: SchemaObject; contentType?: string }>;
}

const CURSOR_QUERY_PARAM: ParameterObject = {
  name: "cursor",
  in: "query",
  required: false,
  description: "Opaque keyset pagination cursor returned as nextCursor from the previous page.",
  schema: { type: "string", maxLength: 256 },
};

const LIMIT_QUERY_PARAM: ParameterObject = {
  name: "limit",
  in: "query",
  required: false,
  schema: { type: "integer", minimum: 1, maximum: 100 },
};

const V1_OPERATION_ENRICHMENTS: Record<string, OperationEnrichment> = {
  V1AuditLogsController_list: {
    queryParams: [
      CURSOR_QUERY_PARAM,
      LIMIT_QUERY_PARAM,
      { name: "action", in: "query", required: false, schema: { type: "string" } },
      {
        name: "actorType",
        in: "query",
        required: false,
        schema: { type: "string", enum: AUDIT_ACTOR_TYPES },
      },
      {
        name: "workspaceId",
        in: "query",
        required: false,
        schema: { type: "string" },
      },
      { name: "resourceType", in: "query", required: false, schema: { type: "string" } },
      {
        name: "from",
        in: "query",
        required: false,
        schema: { type: "string", format: "date-time" },
      },
      {
        name: "to",
        in: "query",
        required: false,
        schema: { type: "string", format: "date-time" },
      },
    ],
    responses: {
      "200": {
        description: "Cursor-paginated immutable tenant audit log entries.",
        schema: { $ref: "#/components/schemas/PaginatedAuditLogsDto" },
      },
    },
  },
  V1CredentialsController_list: {
    queryParams: [
      CURSOR_QUERY_PARAM,
      LIMIT_QUERY_PARAM,
      {
        name: "status",
        in: "query",
        required: false,
        schema: { type: "string", enum: EFFECTIVE_CREDENTIAL_STATUSES },
      },
      { name: "q", in: "query", required: false, schema: { type: "string" } },
      {
        name: "achievementId",
        in: "query",
        required: false,
        schema: { type: "string" },
      },
      { name: "batchId", in: "query", required: false, schema: { type: "string" } },
      { name: "externalId", in: "query", required: false, schema: { type: "string" } },
      {
        name: "hasExternalId",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["true", "false"] },
      },
    ],
    responses: {
      "200": {
        description: "Cursor-paginated workspace credentials.",
        schema: { $ref: "#/components/schemas/PaginatedCredentialsDto" },
      },
    },
  },
  V1CredentialsController_dryRun: {
    responses: {
      "200": {
        description: "Dry-run credential preflight result.",
        schema: { $ref: "#/components/schemas/DryRunCredentialResponseDto" },
      },
    },
  },
  V1CredentialsController_issue: {
    responses: {
      "200": {
        description: "Deduplicated existing issued credential returned via externalId.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
      "201": {
        description: "Issued signed credential.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
    },
  },
  V1CredentialsController_issueBatch: {
    responses: {
      "202": {
        description: "Asynchronous batch queued.",
        schema: { $ref: "#/components/schemas/EnqueueBatchResponseDto" },
      },
    },
  },
  V1CredentialsController_getById: {
    responses: {
      "200": {
        description: "Issued credential record.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
    },
  },
  V1CredentialsController_patch: {
    responses: {
      "200": {
        description: "Updated issued credential record.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
    },
  },
  V1CredentialsController_reRender: {
    responses: {
      "202": {
        description: "Asynchronous dual-artifact re-render queued.",
        schema: { $ref: "#/components/schemas/ReRenderCredentialResponseDto" },
      },
    },
  },
  V1CredentialsController_resendEmail: {
    responses: {
      "202": {
        description: "Recipient claim email resend queued asynchronously.",
        schema: { $ref: "#/components/schemas/ResendCredentialEmailResponseDto" },
      },
    },
  },
  V1CredentialsController_revoke: {
    responses: {
      "200": {
        description: "Revoked credential record.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
    },
  },
  V1CredentialsController_suspend: {
    responses: {
      "200": {
        description: "Suspended credential record.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
    },
  },
  V1CredentialsController_reinstate: {
    responses: {
      "200": {
        description: "Reinstated credential record.",
        schema: { $ref: "#/components/schemas/IssuedCredentialDto" },
      },
    },
  },
  V1BatchesController_list: {
    queryParams: [
      CURSOR_QUERY_PARAM,
      LIMIT_QUERY_PARAM,
      {
        name: "isTest",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["true", "false"] },
      },
    ],
    responses: {
      "200": {
        description: "Cursor-paginated workspace issuance batches.",
        schema: { $ref: "#/components/schemas/PaginatedBatchesDto" },
      },
    },
  },
  V1BatchesController_getById: {
    responses: {
      "200": {
        description: "Issuance batch progress and failure summary.",
        schema: { $ref: "#/components/schemas/IssuanceBatchDto" },
      },
    },
  },
  V1DesignsController_listStarters: {
    queryParams: [
      {
        name: "kind",
        in: "query",
        required: false,
        schema: { type: "string", enum: DESIGN_KINDS },
      },
    ],
    responses: {
      "200": {
        description: "Built-in curated Certificate & Digital Badge starter designs.",
        schema: { $ref: "#/components/schemas/ListDesignStartersResponseDto" },
      },
    },
  },
  V1DesignsController_getStarterPreview: {
    responses: {
      "200": {
        description: "Live brand-tinted PNG thumbnail of a starter design.",
        contentType: "image/png",
        schema: { type: "string", format: "binary" },
      },
    },
  },
  V1DesignsController_uploadAsset: {
    responses: {
      "201": {
        description: "Uploaded design overlay image or signature asset.",
        schema: { $ref: "#/components/schemas/UploadDesignAssetResponseDto" },
      },
    },
  },
  V1DesignsController_list: {
    queryParams: [CURSOR_QUERY_PARAM, LIMIT_QUERY_PARAM],
    responses: {
      "200": {
        description: "Cursor-paginated active Certificate and Badge designs in workspace.",
        schema: { $ref: "#/components/schemas/ListDesignsResponseDto" },
      },
    },
  },
  V1DesignsController_getById: {
    responses: {
      "200": {
        description: "Visual design detail.",
        schema: { $ref: "#/components/schemas/DesignTemplateDto" },
      },
    },
  },
  V1DesignsController_create: {
    responses: {
      "201": {
        description: "Created visual design.",
        schema: { $ref: "#/components/schemas/DesignTemplateDto" },
      },
    },
  },
  V1DesignsController_update: {
    responses: {
      "200": {
        description: "Updated visual design.",
        schema: { $ref: "#/components/schemas/DesignTemplateDto" },
      },
    },
  },
  V1DesignsController_remove: {
    responses: {
      "200": {
        description: "Soft-deleted confirmation.",
        schema: { $ref: "#/components/schemas/DeletedResponseDto" },
      },
    },
  },
  V1DesignsController_preview: {
    responses: {
      "200": {
        description: "Rendered visual design preview artifact.",
        schema: { $ref: "#/components/schemas/DesignPreviewResponseDto" },
      },
    },
  },
  V1AchievementsController_list: {
    queryParams: [CURSOR_QUERY_PARAM, LIMIT_QUERY_PARAM],
    responses: {
      "200": {
        description: "Cursor-paginated active credential definitions (Achievements) in workspace.",
        schema: { $ref: "#/components/schemas/ListAchievementsResponseDto" },
      },
    },
  },
  V1AchievementsController_getById: {
    responses: {
      "200": {
        description: "Credential definition (Achievement) detail.",
        schema: { $ref: "#/components/schemas/AchievementDto" },
      },
    },
  },
  V1AchievementsController_create: {
    responses: {
      "201": {
        description: "Created credential definition (Achievement).",
        schema: { $ref: "#/components/schemas/AchievementDto" },
      },
    },
  },
  V1AchievementsController_update: {
    responses: {
      "200": {
        description: "Updated credential definition (Achievement).",
        schema: { $ref: "#/components/schemas/AchievementDto" },
      },
    },
  },
  V1AchievementsController_remove: {
    responses: {
      "200": {
        description: "Soft-deleted confirmation.",
        schema: { $ref: "#/components/schemas/DeletedResponseDto" },
      },
    },
  },
  V1RostersController_preflight: {
    responses: {
      "201": {
        description: "Created staged roster preflight.",
        schema: { $ref: "#/components/schemas/RosterPreflightDto" },
      },
    },
  },
  V1RostersController_getById: {
    responses: {
      "200": {
        description: "Staged roster preflight summary and mappings.",
        schema: { $ref: "#/components/schemas/RosterPreflightDto" },
      },
    },
  },
  V1RostersController_listRows: {
    queryParams: [
      CURSOR_QUERY_PARAM,
      LIMIT_QUERY_PARAM,
      {
        name: "severity",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["all", "valid", "warning", "error"] },
      },
      { name: "search", in: "query", required: false, schema: { type: "string" } },
    ],
    responses: {
      "200": {
        description: "Cursor-paginated normalized roster rows.",
        schema: { $ref: "#/components/schemas/PaginatedRosterRowsDto" },
      },
    },
  },
  V1RostersController_updateMapping: {
    responses: {
      "200": {
        description: "Re-evaluated staged roster preflight.",
        schema: { $ref: "#/components/schemas/RosterPreflightDto" },
      },
    },
  },
  V1RostersController_patchRow: {
    responses: {
      "200": {
        description: "Updated staged roster row and summary.",
        schema: { $ref: "#/components/schemas/PatchRosterRowResponseDto" },
      },
    },
  },
  V1RostersController_getRowPreview: {
    queryParams: [
      {
        name: "format",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["png", "svg"] },
      },
    ],
    responses: {
      "200": {
        description: "Rendered row preview.",
        schema: { $ref: "#/components/schemas/DesignPreviewResponseDto" },
      },
    },
  },
  V1RostersController_exportErrorsCsv: {
    responses: {
      "200": {
        description: "Formula-injection-neutralized CSV of warning and error rows.",
        contentType: "text/csv",
        schema: { type: "string" },
      },
    },
  },
  V1RostersController_dispatch: {
    responses: {
      "202": {
        description: "Dispatched roster batch summary.",
        schema: { $ref: "#/components/schemas/DispatchRosterResponseDto" },
      },
    },
  },
  V1WebhooksController_list: {
    queryParams: [CURSOR_QUERY_PARAM, LIMIT_QUERY_PARAM],
    responses: {
      "200": {
        description: "Cursor-paginated workspace webhook endpoints.",
        schema: { $ref: "#/components/schemas/ListWebhookEndpointsResponseDto" },
      },
    },
  },
  V1WebhooksController_create: {
    responses: {
      "201": {
        description: "Created webhook endpoint with one-time signing secret.",
        schema: { $ref: "#/components/schemas/CreateWebhookEndpointResponseDto" },
      },
    },
  },
  V1WebhooksController_update: {
    responses: {
      "200": {
        description: "Updated webhook endpoint.",
        schema: { $ref: "#/components/schemas/WebhookEndpointDto" },
      },
    },
  },
  V1WebhooksController_rotateSecret: {
    responses: {
      "200": {
        description: "Rotated webhook signing secret with optional dual-key grace window.",
        schema: { $ref: "#/components/schemas/RotateWebhookSecretResponseDto" },
      },
    },
  },
  V1WebhooksController_remove: {
    responses: {
      "200": {
        description: "Soft-deleted confirmation.",
        schema: { $ref: "#/components/schemas/DeletedResponseDto" },
      },
    },
  },
  V1WebhooksController_listDeliveries: {
    queryParams: [CURSOR_QUERY_PARAM, LIMIT_QUERY_PARAM],
    responses: {
      "200": {
        description: "Cursor-paginated webhook delivery attempts.",
        schema: { $ref: "#/components/schemas/CursorPaginatedWebhookDeliveriesDto" },
      },
    },
  },
  V1WebhooksController_replayDelivery: {
    responses: {
      "202": {
        description: "Replayed webhook delivery attempt.",
        schema: { $ref: "#/components/schemas/WebhookDeliveryDto" },
      },
      "410": {
        description:
          "Webhook delivery payload has expired past the 90-day retention window and cannot be replayed.",
      },
    },
  },
  V1JobsController_list: {
    queryParams: [
      CURSOR_QUERY_PARAM,
      LIMIT_QUERY_PARAM,
      {
        name: "type",
        in: "query",
        required: false,
        schema: { type: "string", enum: ASYNC_JOB_TYPES },
      },
      {
        name: "status",
        in: "query",
        required: false,
        schema: { type: "string", enum: ASYNC_JOB_STATUSES },
      },
      {
        name: "isTest",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["true", "false"] },
      },
      { name: "search", in: "query", required: false, schema: { type: "string" } },
    ],
    responses: {
      "200": {
        description: "Cursor-paginated workspace asynchronous jobs.",
        schema: { $ref: "#/components/schemas/PaginatedAsyncJobsDto" },
      },
    },
  },
  V1JobsController_getById: {
    responses: {
      "200": {
        description: "Asynchronous job detail and ordered step timeline.",
        schema: { $ref: "#/components/schemas/AsyncJobDetailDto" },
      },
    },
  },
  V1JobsController_retry: {
    responses: {
      "202": {
        description: "Queued retry asynchronous job.",
        schema: { $ref: "#/components/schemas/AsyncJobDto" },
      },
    },
  },
  V1JobsController_cancel: {
    responses: {
      "202": {
        description: "Cooperative cancellation signal accepted or job cancelled.",
        schema: { $ref: "#/components/schemas/AsyncJobDto" },
      },
    },
  },
  V1JobsController_exportErrorsCsv: {
    responses: {
      "200": {
        description: "Formula-injection-neutralized CSV of failed batch rows.",
        contentType: "text/csv",
        schema: { type: "string" },
      },
    },
  },
  V1AchievementsController_attachEndorsement: {
    responses: {
      "201": {
        description: "Verified and attached OB 3.0 EndorsementCredential to achievement.",
        schema: { $ref: "#/components/schemas/AttachEndorsementResponseDto" },
      },
    },
  },
  V1AchievementsController_detachEndorsement: {
    responses: {
      "200": {
        description: "Detached OB 3.0 EndorsementCredential from achievement.",
        schema: { $ref: "#/components/schemas/DetachEndorsementResponseDto" },
      },
    },
  },
  V1EndorsementsController_list: {
    queryParams: [
      CURSOR_QUERY_PARAM,
      LIMIT_QUERY_PARAM,
      {
        name: "status",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["ACTIVE", "REVOKED", "EXPIRED"] },
      },
      {
        name: "isTest",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["true", "false"] },
      },
      { name: "q", in: "query", required: false, schema: { type: "string" } },
    ],
    responses: {
      "200": {
        description: "Cursor-paginated issued OB 3.0 EndorsementCredentials.",
        schema: { $ref: "#/components/schemas/PaginatedEndorsementsDto" },
      },
    },
  },
  V1EndorsementsController_issue: {
    responses: {
      "201": {
        description: "Issued signed OB 3.0 EndorsementCredential.",
        schema: { $ref: "#/components/schemas/IssuedEndorsementDto" },
      },
    },
  },
  V1EndorsementsController_getById: {
    responses: {
      "200": {
        description: "Issued OB 3.0 EndorsementCredential.",
        schema: { $ref: "#/components/schemas/IssuedEndorsementDto" },
      },
    },
  },
  V1EndorsementsController_revoke: {
    responses: {
      "200": {
        description: "Revoked OB 3.0 EndorsementCredential.",
        schema: { $ref: "#/components/schemas/IssuedEndorsementDto" },
      },
    },
  },
};

let cachedDocument: CredifyOpenApiDocument | null = null;

function convertNodeToOpenApi31(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => convertNodeToOpenApi31(item));
  }
  if (!node || typeof node !== "object") {
    return node;
  }

  const input = node as Record<string, unknown>;
  const isNullable = input.nullable === true;
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(input)) {
    if (k === "nullable" && typeof v === "boolean") {
      continue;
    }
    out[k] = convertNodeToOpenApi31(v);
  }

  if (!isNullable) {
    return out;
  }

  if (typeof out.$ref === "string") {
    const { $ref, ...rest } = out;
    return {
      ...rest,
      anyOf: [{ $ref }, { type: "null" }],
    };
  }

  if (Array.isArray(out.enum) || out.oneOf || out.anyOf || out.allOf) {
    const { description, ...schemaRest } = out;
    return {
      ...(description !== undefined ? { description } : {}),
      anyOf: [schemaRest, { type: "null" }],
    };
  }

  if (typeof out.type === "string") {
    return {
      ...out,
      type: out.type === "null" ? "null" : [out.type, "null"],
    };
  }

  if (Array.isArray(out.type)) {
    const types = out.type.includes("null") ? out.type : [...out.type, "null"];
    return {
      ...out,
      type: types,
    };
  }

  return {
    anyOf: [out, { type: "null" }],
  };
}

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

function enrichOperation(op: Record<string, unknown>): void {
  const operationId = typeof op.operationId === "string" ? op.operationId : "";
  const spec = V1_OPERATION_ENRICHMENTS[operationId];
  if (!spec) return;

  if (spec.queryParams && spec.queryParams.length > 0) {
    const existing = Array.isArray(op.parameters) ? [...(op.parameters as ParameterObject[])] : [];
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < existing.length; i += 1) {
      const p = existing[i]!;
      indexByKey.set(`${p.in}:${p.name}`, i);
    }
    for (const qp of spec.queryParams) {
      const key = `${qp.in}:${qp.name}`;
      const existingIdx = indexByKey.get(key);
      if (existingIdx !== undefined) {
        existing[existingIdx] = qp;
      } else {
        indexByKey.set(key, existing.length);
        existing.push(qp);
      }
    }
    op.parameters = existing;
  }

  const responses =
    op.responses && typeof op.responses === "object"
      ? { ...(op.responses as Record<string, Record<string, unknown>>) }
      : {};
  for (const [code, respDef] of Object.entries(spec.responses)) {
    const contentType = respDef.contentType ?? "application/json";
    responses[code] = {
      description: respDef.description,
      ...(respDef.schema
        ? {
            content: {
              [contentType]: {
                schema: respDef.schema,
              },
            },
          }
        : {}),
    };
  }
  op.responses = responses;
}

export function buildV1OpenApiDocument(app: INestApplication): CredifyOpenApiDocument {
  const config = new DocumentBuilder()
    .setTitle("Credify B2B Issuance API")
    .setDescription(
      "Open-source Open Badges 3.0 & W3C Verifiable Credentials B2B Issuance, Batch, Designs, Achievements, and Webhooks API.",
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
      const pathItem = rawDoc.paths[pathKey] as Record<string, unknown>;
      for (const method of ["get", "post", "put", "patch", "delete"]) {
        if (pathItem[method] && typeof pathItem[method] === "object") {
          enrichOperation(pathItem[method] as Record<string, unknown>);
        }
      }
      filteredPaths[pathKey] = convertNodeToOpenApi31(pathItem) as OpenAPIObject["paths"][string];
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
      filteredSchemas[key] = convertNodeToOpenApi31(schema) as SchemaObject;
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
