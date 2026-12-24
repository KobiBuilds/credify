import { ForbiddenException, Injectable, Optional } from "@nestjs/common";
import type { ApiKeyModeValue } from "@credify/helpers";
import type { PublicUser } from "../../database/repositories/user.repository.js";
import { SafetyLimitExceededException } from "../billing/safety-limit-exceeded.exception.js";
import { RateLimiterService } from "./rate-limiter.service.js";

const SELF_PREVIEW_LIMIT_PER_HOUR = 5;
const SELF_PREVIEW_WINDOW_SECONDS = 3600;

export type EmailVerificationActorUser = Pick<PublicUser, "id" | "email" | "emailVerifiedAt">;

function isUnverifiedActor(
  actorUser: EmailVerificationActorUser | null | undefined,
): actorUser is EmailVerificationActorUser {
  return Boolean(actorUser && actorUser.emailVerifiedAt === null);
}

function throwEmailVerificationRequired(message: string): never {
  throw new ForbiddenException({
    code: "EMAIL_VERIFICATION_REQUIRED",
    message,
  });
}

@Injectable()
export class EmailVerificationGateService {
  constructor(@Optional() private readonly rateLimiter?: RateLimiterService) {}

  /**
   * Vector #1 (F036 §4.3): Live single credential with sendRecipientEmail !== false.
   * Unverified users may send strictly to their own signup email (5/hr rate-limited);
   * external recipients fail with 403 EMAIL_VERIFICATION_REQUIRED.
   */
  async assertCanSendLiveSingleCredentialEmail(
    actorUser: EmailVerificationActorUser | null | undefined,
    recipientEmail: string,
  ): Promise<void> {
    if (!isUnverifiedActor(actorUser)) {
      return;
    }

    const normalizedRecipient = recipientEmail.trim().toLowerCase();
    const normalizedActor = actorUser.email.trim().toLowerCase();
    if (normalizedRecipient !== normalizedActor) {
      throwEmailVerificationRequired(
        "Please verify your email address before sending live credentials to external recipients. You can still issue test credentials or send a live preview to your own email address.",
      );
    }

    if (this.rateLimiter) {
      const rl = await this.rateLimiter.consume(
        `email-verify-self-preview:${actorUser.id}`,
        SELF_PREVIEW_LIMIT_PER_HOUR,
        SELF_PREVIEW_WINDOW_SECONDS,
      );
      if (!rl.allowed) {
        throw new SafetyLimitExceededException({
          code: "RATE_LIMIT_EXCEEDED",
          metric: "unverifiedSelfPreviewEmailsPerHour",
          currentUsage: SELF_PREVIEW_LIMIT_PER_HOUR,
          effectiveLimit: SELF_PREVIEW_LIMIT_PER_HOUR,
          retryAfterSeconds: rl.retryAfterSeconds,
          message:
            "Unverified accounts are limited to 5 live self-preview emails per hour. Verify your email address to lift this limit.",
        });
      }
    }
  }

  /**
   * Vector #2 (F036 §4.3): Live batch issuance with ANY row having sendRecipientEmail !== false
   * (including self-email rows, closing 500-row inbox-bombing bypasses).
   */
  assertCanDispatchLiveBatchEmails(
    actorUser: EmailVerificationActorUser | null | undefined,
    isTest: boolean,
    items: ReadonlyArray<{ sendRecipientEmail?: boolean }>,
  ): void {
    if (isTest || !isUnverifiedActor(actorUser)) {
      return;
    }
    if (items.some((item) => item.sendRecipientEmail !== false)) {
      throwEmailVerificationRequired(
        "Please verify your email address before dispatching live batch emails.",
      );
    }
  }

  /**
   * Vector #3 (F036 §4.3): Live roster dispatch with ANY row having sendRecipientEmail !== false
   * (including self-email rows, closing 5,000-row inbox-bombing bypasses).
   */
  assertCanDispatchLiveRosterEmails(
    actorUser: EmailVerificationActorUser | null | undefined,
    isTest: boolean,
    items: ReadonlyArray<{ sendRecipientEmail?: boolean }>,
  ): void {
    if (isTest || !isUnverifiedActor(actorUser)) {
      return;
    }
    if (items.some((item) => item.sendRecipientEmail !== false)) {
      throwEmailVerificationRequired(
        "Please verify your email address before dispatching live roster emails.",
      );
    }
  }

  /**
   * Vector #4 (F036 §4.3): Organization member invites.
   */
  assertCanSendOrgInvite(actorUser: EmailVerificationActorUser | null | undefined): void {
    if (!isUnverifiedActor(actorUser)) {
      return;
    }
    throwEmailVerificationRequired(
      "Please verify your email address before inviting team members to your organization.",
    );
  }

  /**
   * Vector #5 (F036 §4.3): LIVE API key creation and LIVE MCP OAuth grant approval
   * (TEST mode remains permitted unverified).
   */
  assertCanCreateLiveApiKeyOrMcpGrant(
    actorUser: EmailVerificationActorUser | null | undefined,
    mode: ApiKeyModeValue,
  ): void {
    if (mode !== "LIVE" || !isUnverifiedActor(actorUser)) {
      return;
    }
    throwEmailVerificationRequired(
      "Please verify your email address before creating LIVE API keys or approving LIVE MCP grants. TEST mode remains available.",
    );
  }

  /**
   * Vector #6 (F036 §4.3): Dashboard LmsCourseRule create/update when merged state
   * produces live recipient emails (isTest === false && sendRecipientEmail !== false).
   */
  assertCanSaveLiveEmailLmsRule(
    actorUser: EmailVerificationActorUser | null | undefined,
    effectiveIsTest: boolean,
    effectiveSendRecipientEmail: boolean,
  ): void {
    if (!isUnverifiedActor(actorUser)) {
      return;
    }
    if (!effectiveIsTest && effectiveSendRecipientEmail !== false) {
      throwEmailVerificationRequired(
        "Please verify your email address before enabling live recipient emails on an LMS course rule.",
      );
    }
  }
}
