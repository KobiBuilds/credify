export {
  ConfigurationChecker,
  type ConfigIssue,
  type ConfigSeverity,
} from "./configuration/configuration.checker.js";

export {
  SLUG_REGEX,
  type CredentialEvidenceItem,
  type CredentialStandardKey,
  type CredentialStatusKey,
  type Ed25519PublicJwk,
  type IssuedCredentialDto,
  type OrgKeyOriginKey,
  type OrgKeyStatusKey,
  type OrganizationDidSummaryDto,
  type PaginatedCredentialsDto,
  type PublicCredentialResponseDto,
  type PublicOrganizationKeyDto,
  type VerificationResultDto,
  type VerificationStatusKey,
} from "./contracts/credentials.contracts.js";
