import { ForbiddenException, HttpException } from "@nestjs/common";

/**
 * Framework-neutral error thrown by domain services when an organization is suspended.
 * Temporal worker activities catch this and translate it into
 * `ApplicationFailure.nonRetryable("ORGANIZATION_SUSPENDED")` so in-flight workflows halt cleanly.
 */
export class OrganizationSuspendedError extends Error {
  readonly code = "ORGANIZATION_SUSPENDED" as const;
  readonly organizationId: string;

  constructor(organizationId: string, message = "Organization has been suspended.") {
    super(message);
    this.name = "OrganizationSuspendedError";
    this.organizationId = organizationId;
  }
}

export function createUserSuspendedException(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: "USER_SUSPENDED",
    message: "This user account has been suspended.",
  });
}

export function createOrganizationSuspendedException(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: "ORGANIZATION_SUSPENDED",
    message: "This organization has been suspended.",
  });
}

/**
 * HTTP 451 Unavailable For Legal Reasons returned on quarantined portal visual/binary routes
 * while cryptographic verification / JSON-LD / DID / status-list endpoints remain 200 (F035 §4.6, Law #5).
 */
export class PortalQuarantinedException extends HttpException {
  constructor(message = "This credential portal is temporarily unavailable under review.") {
    super(
      {
        statusCode: 451,
        code: "CREDENTIAL_PORTAL_QUARANTINED",
        message,
      },
      451,
    );
  }
}
