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

const OBV3_ACHIEVEMENT_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredential-jsonschema1.json";
const OBV3_ANY_ACHIEVEMENT_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyachievementcredential-jsonschema1.json";
const OBV3_ACHIEVEMENT_V1P1_SCHEMA_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredentialv1p1_schema.json";
const OBV3_ACHIEVEMENT_V1P1_JSONSCHEMA1_ALIAS =
  "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredentialv1p1-jsonschema1.json";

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

let cachedStrictAchievementV2: ValidateFunction | null = null;
let cachedStrictProfile: ValidateFunction | null = null;
let cachedVerifierAchievementV2: ValidateFunction | null = null;
let cachedVerifierAnyAchievement: ValidateFunction | null = null;
let cachedVerifierAchievementV1p1: ValidateFunction | null = null;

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

function getVerifierAchievementV2(): ValidateFunction {
  if (!cachedVerifierAchievementV2) {
    const schema = loadBundledSchema("./obv3-schemas/ob_v3p0_achievementcredential_schema.json");
    delete schema.$id;
    widenCredentialStatusAndRefreshOnBranch(schema);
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
    cachedVerifierAchievementV1p1 = createAjv2019().compile(verifierV1p1Schema);
  }
  return cachedVerifierAchievementV1p1;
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
