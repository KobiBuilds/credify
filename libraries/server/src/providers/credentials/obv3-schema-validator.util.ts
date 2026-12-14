import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2019, type ErrorObject, type ValidateFunction } from "ajv/dist/2019.js";
import addFormatsMod from "ajv-formats";

export const OBV3_ACHIEVEMENT_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredential_schema.json";
export const OBV3_ANY_ACHIEVEMENT_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyachievementcredential_schema.json";
export const OBV3_PROFILE_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_profile_schema.json";
export const OBV3_ENDORSEMENT_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_endorsementcredential_schema.json";
export const OBV3_ANY_ENDORSEMENT_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyendorsementcredential_schema.json";
export const OBV3_SDD_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_servicedescriptiondocument_schema.json";
export const OBV3_GET_CREDENTIALS_SCHEMA_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_getopenbadgecredentialsresponse_schema.json";

const OBV3_ACHIEVEMENT_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredential-jsonschema1.json";
const OBV3_ANY_ACHIEVEMENT_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyachievementcredential-jsonschema1.json";
const OBV3_ACHIEVEMENT_V1P1_SCHEMA_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredentialv1p1_schema.json";
const OBV3_ACHIEVEMENT_V1P1_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredentialv1p1-jsonschema1.json";

const OBV3_ENDORSEMENT_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_endorsementcredential-jsonschema1.json";
const OBV3_ANY_ENDORSEMENT_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyendorsementcredential-jsonschema1.json";
const OBV3_ENDORSEMENT_V1P1_SCHEMA_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_endorsementcredentialv1p1_schema.json";
const OBV3_ENDORSEMENT_V1P1_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_endorsementcredentialv1p1-jsonschema1.json";

const addFormats = ("default" in addFormatsMod ? addFormatsMod.default : addFormatsMod) as (
  ajv: Ajv2019,
) => Ajv2019;

function createAjv2019(): Ajv2019 {
  return addFormats(new Ajv2019({ strict: false, allErrors: true }));
}

function loadBundledSchema(relativePath: string): Record<string, unknown> {
  const absPath = fileURLToPath(new URL(relativePath, import.meta.url));
  return JSON.parse(readFileSync(absPath, "utf8")) as Record<string, unknown>;
}

function widenObjectOrArrayRef(ref: string): Record<string, unknown> {
  return {
    oneOf: [
      { $ref: ref },
      {
        type: "array",
        items: { $ref: ref },
        minItems: 1,
      },
    ],
  };
}

function widenCredentialStatusAndRefreshOnBranch(branch: Record<string, unknown>): void {
  const props = branch.properties;
  if (typeof props !== "object" || props === null || Array.isArray(props)) {
    return;
  }
  const propMap = props as Record<string, unknown>;
  const credStatus = propMap.credentialStatus;
  if (
    typeof credStatus === "object" &&
    credStatus !== null &&
    !Array.isArray(credStatus) &&
    typeof (credStatus as Record<string, unknown>).$ref === "string"
  ) {
    propMap.credentialStatus = widenObjectOrArrayRef(
      String((credStatus as Record<string, unknown>).$ref),
    );
  }
  const refreshService = propMap.refreshService;
  if (
    typeof refreshService === "object" &&
    refreshService !== null &&
    !Array.isArray(refreshService) &&
    typeof (refreshService as Record<string, unknown>).$ref === "string"
  ) {
    propMap.refreshService = widenObjectOrArrayRef(
      String((refreshService as Record<string, unknown>).$ref),
    );
  }
}

function widenEmbeddedEndorsementDefs(schema: Record<string, unknown>): void {
  const defs = schema.$defs;
  if (typeof defs !== "object" || defs === null || Array.isArray(defs)) {
    return;
  }
  const defMap = defs as Record<string, unknown>;
  for (const key of ["EndorsementCredential", "EndorsementCredentialv1p1"]) {
    const def = defMap[key];
    if (typeof def === "object" && def !== null && !Array.isArray(def)) {
      widenCredentialStatusAndRefreshOnBranch(def as Record<string, unknown>);
    }
  }
}

let cachedStrictAchievementV2: ValidateFunction | null = null;
let cachedStrictProfile: ValidateFunction | null = null;
let cachedStrictEndorsementV2: ValidateFunction | null = null;
let cachedVerifierAchievementV2: ValidateFunction | null = null;
let cachedVerifierAnyAchievement: ValidateFunction | null = null;
let cachedVerifierAchievementV1p1: ValidateFunction | null = null;
let cachedVerifierEndorsementV2: ValidateFunction | null = null;
let cachedVerifierAnyEndorsement: ValidateFunction | null = null;
let cachedVerifierEndorsementV1p1: ValidateFunction | null = null;

function getStrictAchievementV2(): ValidateFunction {
  if (!cachedStrictAchievementV2) {
    const raw = loadBundledSchema("./obv3-schemas/ob_v3p0_achievementcredential_schema.json");
    cachedStrictAchievementV2 = createAjv2019().compile(raw);
  }
  return cachedStrictAchievementV2;
}

function getStrictProfile(): ValidateFunction {
  if (!cachedStrictProfile) {
    const raw = loadBundledSchema("./obv3-schemas/ob_v3p0_profile_schema.json");
    cachedStrictProfile = createAjv2019().compile(raw);
  }
  return cachedStrictProfile;
}

function getStrictEndorsementV2(): ValidateFunction {
  if (!cachedStrictEndorsementV2) {
    const raw = loadBundledSchema("./obv3-schemas/ob_v3p0_endorsementcredential_schema.json");
    cachedStrictEndorsementV2 = createAjv2019().compile(raw);
  }
  return cachedStrictEndorsementV2;
}

function getVerifierAchievementV2(): ValidateFunction {
  if (!cachedVerifierAchievementV2) {
    const schema = loadBundledSchema("./obv3-schemas/ob_v3p0_achievementcredential_schema.json");
    delete schema.$id;
    widenCredentialStatusAndRefreshOnBranch(schema);
    widenEmbeddedEndorsementDefs(schema);
    cachedVerifierAchievementV2 = createAjv2019().compile(schema);
  }
  return cachedVerifierAchievementV2;
}

function getVerifierAnyAchievement(): ValidateFunction {
  if (!cachedVerifierAnyAchievement) {
    const schema = loadBundledSchema("./obv3-schemas/ob_v3p0_anyachievementcredential_schema.json");
    delete schema.$id;
    if (Array.isArray(schema.anyOf)) {
      for (const branch of schema.anyOf) {
        if (typeof branch === "object" && branch !== null && !Array.isArray(branch)) {
          widenCredentialStatusAndRefreshOnBranch(branch as Record<string, unknown>);
        }
      }
    }
    widenEmbeddedEndorsementDefs(schema);
    cachedVerifierAnyAchievement = createAjv2019().compile(schema);
  }
  return cachedVerifierAnyAchievement;
}

function getVerifierAchievementV1p1(): ValidateFunction {
  if (!cachedVerifierAchievementV1p1) {
    const rawAny = loadBundledSchema("./obv3-schemas/ob_v3p0_anyachievementcredential_schema.json");
    const rawAnyOf = Array.isArray(rawAny.anyOf) ? rawAny.anyOf : [];
    const rawV1p1Branch = rawAnyOf[0];
    if (
      typeof rawV1p1Branch !== "object" ||
      rawV1p1Branch === null ||
      Array.isArray(rawV1p1Branch)
    ) {
      throw new Error("Bundled AnyAchievementCredential schema is missing anyOf[0] VC 1.1 branch.");
    }
    const relaxedV1p1Branch = structuredClone(rawV1p1Branch) as Record<string, unknown>;
    widenCredentialStatusAndRefreshOnBranch(relaxedV1p1Branch);
    const verifierV1p1Schema: Record<string, unknown> = {
      $schema: rawAny.$schema,
      $defs: structuredClone(rawAny.$defs),
      ...relaxedV1p1Branch,
    };
    widenEmbeddedEndorsementDefs(verifierV1p1Schema);
    cachedVerifierAchievementV1p1 = createAjv2019().compile(verifierV1p1Schema);
  }
  return cachedVerifierAchievementV1p1;
}

function getVerifierEndorsementV2(): ValidateFunction {
  if (!cachedVerifierEndorsementV2) {
    const schema = loadBundledSchema("./obv3-schemas/ob_v3p0_endorsementcredential_schema.json");
    delete schema.$id;
    widenCredentialStatusAndRefreshOnBranch(schema);
    widenEmbeddedEndorsementDefs(schema);
    cachedVerifierEndorsementV2 = createAjv2019().compile(schema);
  }
  return cachedVerifierEndorsementV2;
}

function getVerifierAnyEndorsement(): ValidateFunction {
  if (!cachedVerifierAnyEndorsement) {
    const schema = loadBundledSchema("./obv3-schemas/ob_v3p0_anyendorsementcredential_schema.json");
    delete schema.$id;
    if (Array.isArray(schema.anyOf)) {
      for (const branch of schema.anyOf) {
        if (typeof branch === "object" && branch !== null && !Array.isArray(branch)) {
          widenCredentialStatusAndRefreshOnBranch(branch as Record<string, unknown>);
        }
      }
    }
    widenEmbeddedEndorsementDefs(schema);
    cachedVerifierAnyEndorsement = createAjv2019().compile(schema);
  }
  return cachedVerifierAnyEndorsement;
}

function getVerifierEndorsementV1p1(): ValidateFunction {
  if (!cachedVerifierEndorsementV1p1) {
    const rawAny = loadBundledSchema("./obv3-schemas/ob_v3p0_anyendorsementcredential_schema.json");
    const rawAnyOf = Array.isArray(rawAny.anyOf) ? rawAny.anyOf : [];
    // Note: ob_v3p0_anyendorsementcredential_schema.json has anyOf[0] = VC 2.0, anyOf[1] = VC 1.1
    const rawV1p1Branch = rawAnyOf[1];
    if (
      typeof rawV1p1Branch !== "object" ||
      rawV1p1Branch === null ||
      Array.isArray(rawV1p1Branch)
    ) {
      throw new Error("Bundled AnyEndorsementCredential schema is missing anyOf[1] VC 1.1 branch.");
    }
    const relaxedV1p1Branch = structuredClone(rawV1p1Branch) as Record<string, unknown>;
    widenCredentialStatusAndRefreshOnBranch(relaxedV1p1Branch);
    const verifierV1p1Schema: Record<string, unknown> = {
      $schema: rawAny.$schema,
      $defs: structuredClone(rawAny.$defs),
      ...relaxedV1p1Branch,
    };
    widenEmbeddedEndorsementDefs(verifierV1p1Schema);
    cachedVerifierEndorsementV1p1 = createAjv2019().compile(verifierV1p1Schema);
  }
  return cachedVerifierEndorsementV1p1;
}

function formatAjvErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors || errors.length === 0) {
    return [];
  }
  return errors.slice(0, 12).map((err) => {
    const path = err.instancePath && err.instancePath.length > 0 ? err.instancePath : "/";
    return `${path}: ${err.message ?? err.keyword}`;
  });
}

export interface SchemaValidationOutcome {
  valid: boolean;
  errors: string[];
}

export interface VerifierSchemaValidationOutcome extends SchemaValidationOutcome {
  matchedBundledSchema: string | null;
}

/**
 * Validates a credential strictly against the verbatim bundled 1EdTech OB 3.0 VC 2.0 schema
 * (single-object `credentialStatus` & `refreshService`). Used for issuance conformance tests.
 */
export function validateStrictIssuanceSchema(
  payload: Record<string, unknown>,
): SchemaValidationOutcome {
  const fn = getStrictAchievementV2();
  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

/**
 * Validates a Profile document strictly against the verbatim bundled 1EdTech OB 3.0 Profile schema.
 */
export function validateStrictProfileSchema(
  payload: Record<string, unknown>,
): SchemaValidationOutcome {
  const fn = getStrictProfile();
  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

/**
 * Validates an EndorsementCredential strictly against the verbatim bundled 1EdTech OB 3.0 VC 2.0
 * EndorsementCredential schema (used in issuance conformance tests and JSON-LD attachment pre-flight).
 */
export function validateStrictEndorsementSchema(
  payload: Record<string, unknown>,
): SchemaValidationOutcome {
  const fn = getStrictEndorsementV2();
  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

/**
 * Offline verifier-mode schema validation (`OB-30 §9.1` Step 1, `1EdTechJsonSchemaValidator2019`).
 * Never fetches or compiles untrusted remote schemas.
 */
export function validateAchievementForVerifier(
  payload: Record<string, unknown>,
  schemaUri?: string,
): VerifierSchemaValidationOutcome {
  const normalizedUri = schemaUri?.trim();

  let fn: ValidateFunction;
  let matchedBundledSchema: string | null;

  if (!normalizedUri) {
    fn = getVerifierAnyAchievement();
    matchedBundledSchema = OBV3_ANY_ACHIEVEMENT_SCHEMA_URL;
  } else if (
    normalizedUri === OBV3_ACHIEVEMENT_SCHEMA_URL ||
    normalizedUri === OBV3_ACHIEVEMENT_JSONSCHEMA1_ALIAS
  ) {
    fn = getVerifierAchievementV2();
    matchedBundledSchema = OBV3_ACHIEVEMENT_SCHEMA_URL;
  } else if (
    normalizedUri === OBV3_ANY_ACHIEVEMENT_SCHEMA_URL ||
    normalizedUri === OBV3_ANY_ACHIEVEMENT_JSONSCHEMA1_ALIAS
  ) {
    fn = getVerifierAnyAchievement();
    matchedBundledSchema = OBV3_ANY_ACHIEVEMENT_SCHEMA_URL;
  } else if (
    normalizedUri === OBV3_ACHIEVEMENT_V1P1_SCHEMA_ALIAS ||
    normalizedUri === OBV3_ACHIEVEMENT_V1P1_JSONSCHEMA1_ALIAS
  ) {
    fn = getVerifierAchievementV1p1();
    matchedBundledSchema = OBV3_ACHIEVEMENT_V1P1_SCHEMA_ALIAS;
  } else {
    // Unbundled third-party schema URI: never fetch remotely; validate against AnyAchievementCredential offline
    fn = getVerifierAnyAchievement();
    matchedBundledSchema = null;
  }

  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    matchedBundledSchema,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

/**
 * Offline verifier-mode schema validation for `EndorsementCredential` (`OB-30 §9.2`).
 * Never fetches or compiles untrusted remote schemas.
 */
export function validateEndorsementForVerifier(
  payload: Record<string, unknown>,
  schemaUri?: string,
): VerifierSchemaValidationOutcome {
  const normalizedUri = schemaUri?.trim();

  let fn: ValidateFunction;
  let matchedBundledSchema: string | null;

  if (!normalizedUri) {
    fn = getVerifierAnyEndorsement();
    matchedBundledSchema = OBV3_ANY_ENDORSEMENT_SCHEMA_URL;
  } else if (
    normalizedUri === OBV3_ENDORSEMENT_SCHEMA_URL ||
    normalizedUri === OBV3_ENDORSEMENT_JSONSCHEMA1_ALIAS
  ) {
    fn = getVerifierEndorsementV2();
    matchedBundledSchema = OBV3_ENDORSEMENT_SCHEMA_URL;
  } else if (
    normalizedUri === OBV3_ANY_ENDORSEMENT_SCHEMA_URL ||
    normalizedUri === OBV3_ANY_ENDORSEMENT_JSONSCHEMA1_ALIAS
  ) {
    fn = getVerifierAnyEndorsement();
    matchedBundledSchema = OBV3_ANY_ENDORSEMENT_SCHEMA_URL;
  } else if (
    normalizedUri === OBV3_ENDORSEMENT_V1P1_SCHEMA_ALIAS ||
    normalizedUri === OBV3_ENDORSEMENT_V1P1_JSONSCHEMA1_ALIAS
  ) {
    fn = getVerifierEndorsementV1p1();
    matchedBundledSchema = OBV3_ENDORSEMENT_V1P1_SCHEMA_ALIAS;
  } else {
    fn = getVerifierAnyEndorsement();
    matchedBundledSchema = null;
  }

  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    matchedBundledSchema,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

let cachedStrictServiceDescriptionDocument: ValidateFunction | null = null;
let cachedStrictGetOpenBadgeCredentialsResponse: ValidateFunction | null = null;

function getStrictServiceDescriptionDocument(): ValidateFunction {
  if (!cachedStrictServiceDescriptionDocument) {
    const raw = loadBundledSchema("./obv3-schemas/ob_v3p0_servicedescriptiondocument_schema.json");
    cachedStrictServiceDescriptionDocument = createAjv2019().compile(raw);
  }
  return cachedStrictServiceDescriptionDocument;
}

function getStrictGetOpenBadgeCredentialsResponse(): ValidateFunction {
  if (!cachedStrictGetOpenBadgeCredentialsResponse) {
    const raw = loadBundledSchema(
      "./obv3-schemas/ob_v3p0_getopenbadgecredentialsresponse_schema.json",
    );
    cachedStrictGetOpenBadgeCredentialsResponse = createAjv2019().compile(raw);
  }
  return cachedStrictGetOpenBadgeCredentialsResponse;
}

/**
 * Validates an OB 3.0 ServiceDescriptionDocument against the verbatim bundled 1EdTech schema.
 */
export function validateServiceDescriptionDocument(
  payload: Record<string, unknown>,
): SchemaValidationOutcome {
  const fn = getStrictServiceDescriptionDocument();
  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

/**
 * Validates a GET /ims/ob/v3p0/credentials response against the verbatim bundled 1EdTech schema.
 */
export function validateGetOpenBadgeCredentialsResponse(payload: unknown): SchemaValidationOutcome {
  const fn = getStrictGetOpenBadgeCredentialsResponse();
  const ok = Boolean(fn(payload));
  return {
    valid: ok,
    errors: ok ? [] : formatAjvErrors(fn.errors),
  };
}

/**
 * Validates an OB 3.0 Profile payload against the verbatim bundled 1EdTech Profile schema.
 */
export function validateObv3Profile(payload: Record<string, unknown>): SchemaValidationOutcome {
  return validateStrictProfileSchema(payload);
}

/**
 * Structural conformance check for W3C `ecdsa-sd-2023` derived proofs (`0xd9 0x5d 0x01`)
 * where optional fields and recipient identifiers may be intentionally redacted by the holder.
 */
export function validateEcdsaSdDerivedConformance(
  payload: Record<string, unknown>,
): SchemaValidationOutcome {
  const errors: string[] = [];

  const contexts = Array.isArray(payload["@context"])
    ? payload["@context"].map((c) => String(c))
    : typeof payload["@context"] === "string"
      ? [payload["@context"]]
      : [];
  if (
    !contexts.some((c) => c === "https://www.w3.org/ns/credentials/v2") ||
    !contexts.some((c) => c.includes("purl.imsglobal.org/spec/ob/v3p0"))
  ) {
    errors.push("/@context: derived OB 3.0 credential must include W3C VC v2 and OB 3.0 contexts.");
  }

  if (typeof payload.id !== "string" || payload.id.trim().length === 0) {
    errors.push("/id: must be a non-empty URI string.");
  }

  const types = Array.isArray(payload.type)
    ? payload.type.map((t) => String(t))
    : typeof payload.type === "string"
      ? [payload.type]
      : [];
  if (
    !types.includes("VerifiableCredential") ||
    (!types.includes("OpenBadgeCredential") && !types.includes("AchievementCredential"))
  ) {
    errors.push(
      '/type: must include "VerifiableCredential" and "OpenBadgeCredential" (or "AchievementCredential").',
    );
  }

  const issuer = payload.issuer;
  const hasIssuer =
    (typeof issuer === "string" && issuer.trim().length > 0) ||
    (typeof issuer === "object" &&
      issuer !== null &&
      !Array.isArray(issuer) &&
      typeof (issuer as Record<string, unknown>).id === "string" &&
      ((issuer as Record<string, unknown>).id as string).trim().length > 0);
  if (!hasIssuer) {
    errors.push("/issuer: must provide a non-empty issuer URI or Profile object with id.");
  }

  if (typeof payload.validFrom !== "string" || !Number.isFinite(Date.parse(payload.validFrom))) {
    errors.push("/validFrom: must be a valid ISO-8601 timestamp.");
  }

  const subject =
    typeof payload.credentialSubject === "object" &&
    payload.credentialSubject !== null &&
    !Array.isArray(payload.credentialSubject)
      ? (payload.credentialSubject as Record<string, unknown>)
      : null;
  if (!subject) {
    errors.push("/credentialSubject: must be an object.");
  } else {
    const subjectTypes = Array.isArray(subject.type)
      ? subject.type.map((t) => String(t))
      : typeof subject.type === "string"
        ? [subject.type]
        : [];
    if (!subjectTypes.includes("AchievementSubject")) {
      errors.push('/credentialSubject/type: must include "AchievementSubject".');
    }
    const ach =
      typeof subject.achievement === "object" &&
      subject.achievement !== null &&
      !Array.isArray(subject.achievement)
        ? (subject.achievement as Record<string, unknown>)
        : null;
    if (!ach) {
      errors.push("/credentialSubject/achievement: must be an object.");
    } else {
      if (typeof ach.id !== "string" || ach.id.trim().length === 0) {
        errors.push("/credentialSubject/achievement/id: must be a non-empty URI.");
      }
      if (typeof ach.name !== "string" || ach.name.trim().length === 0) {
        errors.push("/credentialSubject/achievement/name: must be a non-empty string.");
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
