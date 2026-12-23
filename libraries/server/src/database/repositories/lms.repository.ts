import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { LmsIssuanceStatus, LmsTriggerSource, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const LMS_REGISTRATION_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  provider: true,
  name: true,
  issuer: true,
  clientId: true,
  deploymentId: true,
  authLoginUrl: true,
  authTokenUrl: true,
  jwksUrl: true,
  platformInstanceOrigin: true,
  toolKeyKid: true,
  toolPublicKeyJwkJson: true,
  isActive: true,
  lastLaunchedAt: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const LMS_REGISTRATION_INTERNAL_SELECT = {
  ...LMS_REGISTRATION_PUBLIC_SELECT,
  encryptedToolPrivateKey: true,
} as const;

export const LMS_COURSE_RULE_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  registrationId: true,
  achievementId: true,
  contextId: true,
  contextTitle: true,
  resourceLinkId: true,
  minimumScorePct: true,
  agsLineItemUrl: true,
  isTest: true,
  sendRecipientEmail: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const LMS_COURSE_RULE_INTERNAL_SELECT = {
  ...LMS_COURSE_RULE_PUBLIC_SELECT,
  encryptedWebhookSecret: true,
} as const;

export const LMS_ISSUANCE_EVENT_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  registrationId: true,
  ruleId: true,
  triggerSource: true,
  externalEventId: true,
  lmsUserSub: true,
  recipientEmail: true,
  recipientName: true,
  status: true,
  scorePct: true,
  credentialId: true,
  errorMessage: true,
  processedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type LmsRegistrationPublicRecord = Prisma.LmsRegistrationGetPayload<{
  select: typeof LMS_REGISTRATION_PUBLIC_SELECT;
}>;

export type LmsRegistrationInternalRecord = Prisma.LmsRegistrationGetPayload<{
  select: typeof LMS_REGISTRATION_INTERNAL_SELECT;
}>;

export type LmsCourseRulePublicRecord = Prisma.LmsCourseRuleGetPayload<{
  select: typeof LMS_COURSE_RULE_PUBLIC_SELECT;
}>;

export type LmsCourseRuleInternalRecord = Prisma.LmsCourseRuleGetPayload<{
  select: typeof LMS_COURSE_RULE_INTERNAL_SELECT;
}>;

export type LmsIssuanceEventRecord = Prisma.LmsIssuanceEventGetPayload<{
  select: typeof LMS_ISSUANCE_EVENT_SELECT;
}>;

@Injectable()
export class LmsRepository {
  constructor(private readonly prisma: PrismaService) {}

  // --- Registrations ---

  async listRegistrationsInWorkspace(
    organizationId: string,
    workspaceId: string,
  ): Promise<LmsRegistrationPublicRecord[]> {
    return this.prisma.lmsRegistration.findMany({
      where: { organizationId, workspaceId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      select: LMS_REGISTRATION_PUBLIC_SELECT,
    });
  }

  async findRegistrationByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
  ): Promise<LmsRegistrationPublicRecord | null> {
    return this.prisma.lmsRegistration.findFirst({
      where: { id, organizationId, workspaceId, deletedAt: null },
      select: LMS_REGISTRATION_PUBLIC_SELECT,
    });
  }

  async findActiveRegistrationInternalById(
    id: string,
  ): Promise<LmsRegistrationInternalRecord | null> {
    return this.prisma.lmsRegistration.findFirst({
      where: {
        id,
        deletedAt: null,
        isActive: true,
        organization: { deletedAt: null },
        workspace: { deletedAt: null },
      },
      select: LMS_REGISTRATION_INTERNAL_SELECT,
    });
  }

  async findActiveRegistrationsForOidcFallback(params: {
    issuer: string;
    clientId?: string | null;
    deploymentId?: string | null;
  }): Promise<LmsRegistrationInternalRecord[]> {
    return this.prisma.lmsRegistration.findMany({
      where: {
        issuer: params.issuer,
        ...(params.clientId ? { clientId: params.clientId } : {}),
        ...(params.deploymentId
          ? { OR: [{ deploymentId: params.deploymentId }, { deploymentId: null }] }
          : {}),
        deletedAt: null,
        isActive: true,
        organization: { deletedAt: null },
        workspace: { deletedAt: null },
      },
      take: 2,
      select: LMS_REGISTRATION_INTERNAL_SELECT,
    });
  }

  async listActivePublicToolJwks(limit = 500): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.lmsRegistration.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        organization: { deletedAt: null },
        workspace: { deletedAt: null },
      },
      take: limit,
      orderBy: { createdAt: "asc" },
      select: { toolPublicKeyJwkJson: true },
    });
    return rows.map((r) => r.toolPublicKeyJwkJson as Record<string, unknown>);
  }

  async createRegistration(data: {
    id: string;
    organizationId: string;
    workspaceId: string;
    provider: string;
    name: string;
    issuer: string;
    clientId: string;
    deploymentId: string | null;
    authLoginUrl: string;
    authTokenUrl: string;
    jwksUrl: string;
    platformInstanceOrigin: string | null;
    toolKeyKid: string;
    toolPublicKeyJwkJson: Prisma.InputJsonValue;
    encryptedToolPrivateKey: string;
  }): Promise<LmsRegistrationPublicRecord> {
    return this.prisma.lmsRegistration.create({
      data,
      select: LMS_REGISTRATION_PUBLIC_SELECT,
    });
  }

  async updateRegistration(
    id: string,
    data: {
      name?: string;
      deploymentId?: string | null;
      authLoginUrl?: string;
      authTokenUrl?: string;
      jwksUrl?: string;
      platformInstanceOrigin?: string | null;
      isActive?: boolean;
    },
  ): Promise<LmsRegistrationPublicRecord> {
    return this.prisma.lmsRegistration.update({
      where: { id },
      data,
      select: LMS_REGISTRATION_PUBLIC_SELECT,
    });
  }

  async pinDeploymentIdIfNull(id: string, deploymentId: string): Promise<number> {
    const res = await this.prisma.lmsRegistration.updateMany({
      where: { id, deploymentId: null, deletedAt: null },
      data: { deploymentId },
    });
    return res.count;
  }

  async touchLastLaunchedAt(id: string): Promise<void> {
    await this.prisma.lmsRegistration.updateMany({
      where: { id, deletedAt: null },
      data: { lastLaunchedAt: new Date() },
    });
  }

  async softDeleteRegistrationCascade(
    organizationId: string,
    workspaceId: string,
    id: string,
  ): Promise<boolean> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const regRes = await tx.lmsRegistration.updateMany({
        where: { id, organizationId, workspaceId, deletedAt: null },
        data: { deletedAt: now, isActive: false },
      });
      if (regRes.count === 0) {
        return false;
      }
      await tx.lmsCourseRule.updateMany({
        where: { registrationId: id, organizationId, workspaceId, deletedAt: null },
        data: { deletedAt: now, isActive: false },
      });
      return true;
    });
  }

  // --- Course Rules ---

  async listRulesInWorkspace(
    organizationId: string,
    workspaceId: string,
    registrationId?: string,
  ): Promise<LmsCourseRulePublicRecord[]> {
    return this.prisma.lmsCourseRule.findMany({
      where: {
        organizationId,
        workspaceId,
        deletedAt: null,
        ...(registrationId ? { registrationId } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: LMS_COURSE_RULE_PUBLIC_SELECT,
    });
  }

  async findRuleByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
  ): Promise<LmsCourseRulePublicRecord | null> {
    return this.prisma.lmsCourseRule.findFirst({
      where: { id, organizationId, workspaceId, deletedAt: null },
      select: LMS_COURSE_RULE_PUBLIC_SELECT,
    });
  }

  async findActiveRuleWithRegistrationForWebhook(ruleId: string): Promise<
    | (LmsCourseRuleInternalRecord & {
        registration: { id: string; provider: string; isActive: boolean; deletedAt: Date | null };
      })
    | null
  > {
    return this.prisma.lmsCourseRule.findFirst({
      where: {
        id: ruleId,
        deletedAt: null,
        isActive: true,
        registration: { deletedAt: null, isActive: true },
        organization: { deletedAt: null },
        workspace: { deletedAt: null },
      },
      select: {
        ...LMS_COURSE_RULE_INTERNAL_SELECT,
        registration: {
          select: { id: true, provider: true, isActive: true, deletedAt: true },
        },
      },
    });
  }

  async findActiveRuleForLaunch(params: {
    registrationId: string;
    customRuleId?: string | null;
    contextId?: string | null;
    resourceLinkId?: string | null;
  }): Promise<LmsCourseRulePublicRecord | null> {
    if (params.customRuleId) {
      const byCustom = await this.prisma.lmsCourseRule.findFirst({
        where: {
          id: params.customRuleId,
          registrationId: params.registrationId,
          deletedAt: null,
          isActive: true,
        },
        select: LMS_COURSE_RULE_PUBLIC_SELECT,
      });
      if (byCustom) return byCustom;
    }

    if (params.contextId && params.resourceLinkId) {
      const exact = await this.prisma.lmsCourseRule.findFirst({
        where: {
          registrationId: params.registrationId,
          contextId: params.contextId,
          resourceLinkId: params.resourceLinkId,
          deletedAt: null,
          isActive: true,
        },
        orderBy: { createdAt: "desc" },
        select: LMS_COURSE_RULE_PUBLIC_SELECT,
      });
      if (exact) return exact;
    }

    if (params.contextId) {
      return this.prisma.lmsCourseRule.findFirst({
        where: {
          registrationId: params.registrationId,
          contextId: params.contextId,
          resourceLinkId: null,
          deletedAt: null,
          isActive: true,
        },
        orderBy: { createdAt: "desc" },
        select: LMS_COURSE_RULE_PUBLIC_SELECT,
      });
    }

    return null;
  }

  async createRule(data: {
    id: string;
    organizationId: string;
    workspaceId: string;
    registrationId: string;
    achievementId: string;
    contextId: string;
    contextTitle: string | null;
    resourceLinkId: string | null;
    minimumScorePct: number | null;
    agsLineItemUrl: string | null;
    isTest: boolean;
    sendRecipientEmail: boolean;
    encryptedWebhookSecret: string;
  }): Promise<LmsCourseRulePublicRecord> {
    return this.prisma.lmsCourseRule.create({
      data,
      select: LMS_COURSE_RULE_PUBLIC_SELECT,
    });
  }

  async updateRule(
    id: string,
    data: {
      achievementId?: string;
      contextTitle?: string | null;
      resourceLinkId?: string | null;
      minimumScorePct?: number | null;
      agsLineItemUrl?: string | null;
      isTest?: boolean;
      sendRecipientEmail?: boolean;
      isActive?: boolean;
      encryptedWebhookSecret?: string;
    },
  ): Promise<LmsCourseRulePublicRecord> {
    return this.prisma.lmsCourseRule.update({
      where: { id },
      data,
      select: LMS_COURSE_RULE_PUBLIC_SELECT,
    });
  }

  async softDeleteRule(organizationId: string, workspaceId: string, id: string): Promise<boolean> {
    const res = await this.prisma.lmsCourseRule.updateMany({
      where: { id, organizationId, workspaceId, deletedAt: null },
      data: { deletedAt: new Date(), isActive: false },
    });
    return res.count > 0;
  }

  // --- Issuance Events (Concurrency Lock & Audit Ledger) ---

  async findEventByRuleAndUser(
    ruleId: string,
    lmsUserSub: string,
  ): Promise<LmsIssuanceEventRecord | null> {
    return this.prisma.lmsIssuanceEvent.findUnique({
      where: { ruleId_lmsUserSub: { ruleId, lmsUserSub } },
      select: LMS_ISSUANCE_EVENT_SELECT,
    });
  }

  async createEvent(data: {
    organizationId: string;
    workspaceId: string;
    registrationId: string;
    ruleId: string;
    triggerSource: LmsTriggerSource;
    externalEventId: string;
    lmsUserSub: string;
    recipientEmail: string;
    recipientName: string;
    status: LmsIssuanceStatus;
    scorePct?: number | null;
    credentialId?: string | null;
    errorMessage?: string | null;
    processedAt?: Date | null;
  }): Promise<LmsIssuanceEventRecord> {
    return this.prisma.lmsIssuanceEvent.create({
      data: {
        id: generatePrefixedId("lme"),
        ...data,
      },
      select: LMS_ISSUANCE_EVENT_SELECT,
    });
  }

  async promoteExistingEventToProcessing(params: {
    ruleId: string;
    lmsUserSub: string;
    staleBefore: Date;
    triggerSource: LmsTriggerSource;
    externalEventId: string;
    recipientEmail: string;
    recipientName: string;
    scorePct: number | null;
  }): Promise<boolean> {
    const res = await this.prisma.lmsIssuanceEvent.updateMany({
      where: {
        ruleId: params.ruleId,
        lmsUserSub: params.lmsUserSub,
        OR: [
          { status: { in: ["SKIPPED_SCORE", "FAILED"] } },
          { status: "PROCESSING", updatedAt: { lt: params.staleBefore } },
        ],
      },
      data: {
        status: "PROCESSING",
        triggerSource: params.triggerSource,
        externalEventId: params.externalEventId,
        recipientEmail: params.recipientEmail,
        recipientName: params.recipientName,
        scorePct: params.scorePct,
        errorMessage: null,
        processedAt: null,
      },
    });
    return res.count > 0;
  }

  async upsertSkippedScoreEvent(params: {
    organizationId: string;
    workspaceId: string;
    registrationId: string;
    ruleId: string;
    triggerSource: LmsTriggerSource;
    externalEventId: string;
    lmsUserSub: string;
    recipientEmail: string;
    recipientName: string;
    scorePct: number | null;
    errorMessage: string;
  }): Promise<LmsIssuanceEventRecord> {
    const guardedUpdate = async (
      existing: LmsIssuanceEventRecord,
    ): Promise<LmsIssuanceEventRecord> => {
      if (existing.status === "ISSUED" || existing.status === "PROCESSING") {
        return existing;
      }
      await this.prisma.lmsIssuanceEvent.updateMany({
        where: {
          id: existing.id,
          status: { notIn: ["ISSUED", "PROCESSING"] },
        },
        data: {
          triggerSource: params.triggerSource,
          externalEventId: params.externalEventId,
          recipientEmail: params.recipientEmail,
          recipientName: params.recipientName,
          status: "SKIPPED_SCORE",
          scorePct: params.scorePct,
          errorMessage: params.errorMessage.slice(0, 500),
          processedAt: new Date(),
        },
      });
      const updated = await this.findEventByRuleAndUser(params.ruleId, params.lmsUserSub);
      return updated ?? existing;
    };

    const existing = await this.findEventByRuleAndUser(params.ruleId, params.lmsUserSub);
    if (existing) {
      return guardedUpdate(existing);
    }

    try {
      return await this.createEvent({
        organizationId: params.organizationId,
        workspaceId: params.workspaceId,
        registrationId: params.registrationId,
        ruleId: params.ruleId,
        triggerSource: params.triggerSource,
        externalEventId: params.externalEventId,
        lmsUserSub: params.lmsUserSub,
        recipientEmail: params.recipientEmail,
        recipientName: params.recipientName,
        status: "SKIPPED_SCORE",
        scorePct: params.scorePct,
        errorMessage: params.errorMessage.slice(0, 500),
        processedAt: new Date(),
      });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code !== "P2002") {
        throw err;
      }
      const raced = await this.findEventByRuleAndUser(params.ruleId, params.lmsUserSub);
      if (!raced) {
        throw err;
      }
      return guardedUpdate(raced);
    }
  }

  async finalizeEvent(
    ruleId: string,
    lmsUserSub: string,
    data: {
      status: LmsIssuanceStatus;
      credentialId?: string | null;
      scorePct?: number | null;
      errorMessage?: string | null;
      processedAt: Date;
    },
  ): Promise<LmsIssuanceEventRecord> {
    return this.prisma.lmsIssuanceEvent.update({
      where: { ruleId_lmsUserSub: { ruleId, lmsUserSub } },
      data: {
        status: data.status,
        credentialId: data.credentialId ?? undefined,
        scorePct: data.scorePct !== undefined ? data.scorePct : undefined,
        errorMessage: data.errorMessage ? data.errorMessage.slice(0, 500) : null,
        processedAt: data.processedAt,
      },
      select: LMS_ISSUANCE_EVENT_SELECT,
    });
  }

  async listEventsInWorkspace(params: {
    organizationId: string;
    workspaceId: string;
    ruleId?: string;
    status?: LmsIssuanceStatus;
    page: number;
    limit: number;
  }): Promise<{ items: LmsIssuanceEventRecord[]; total: number }> {
    const where: Prisma.LmsIssuanceEventWhereInput = {
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      ...(params.ruleId ? { ruleId: params.ruleId } : {}),
      ...(params.status ? { status: params.status } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.lmsIssuanceEvent.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (params.page - 1) * params.limit,
        take: params.limit,
        select: LMS_ISSUANCE_EVENT_SELECT,
      }),
      this.prisma.lmsIssuanceEvent.count({ where }),
    ]);
    return { items, total };
  }
}
