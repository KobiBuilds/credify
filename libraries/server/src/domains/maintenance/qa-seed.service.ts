import { randomBytes, randomUUID } from "node:crypto";
import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import { AUDIT_ACTIONS, SLUG_REGEX, type TemplateOverlayElement } from "@credify/helpers";
import { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { CredentialTemplateRepository } from "../../database/repositories/credential-template.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { UserRepository } from "../../database/repositories/user.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { LocalScryptProvider } from "../../providers/auth/local-scrypt.provider.js";
import { CredentialsService } from "../credentials/credentials.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import { RolesService } from "../rbac/roles.service.js";

export interface QaSeedOptions {
  orgSlug?: string;
  env?: Record<string, string | undefined>;
}

export interface QaSeedResult {
  orgSlug: string;
  organizationId: string;
  workspaceId: string;
  adminEmail: string;
  createdAdminUser: boolean;
  generatedPassword: string | null;
  templatesCount: number;
  credentialsCount: number;
  batchesCount: number;
  asyncJobsCount: number;
  auditLogsCount: number;
}

const DEFAULT_QA_ORG_SLUG = "credify-qa-demo";
const DEFAULT_QA_ADMIN_EMAIL = "qa-admin@credify.demo";

function buildScriptTemplateElements(
  fontFamily: "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK",
  widthPx: number,
): TemplateOverlayElement[] {
  const centerX = Math.round(widthPx * 0.1);
  const contentWidth = Math.round(widthPx * 0.8);
  const direction = fontFamily === "NotoSansArabic" ? "rtl" : "ltr";
  return [
    {
      id: "title",
      type: "text",
      binding: "{{achievement_name}}",
      x: centerX,
      y: 120,
      width: contentWidth,
      height: 80,
      fontFamily,
      minFontSize: 20,
      maxFontSize: 42,
      fontWeight: 700,
      color: "#0f172a",
      align: "center",
      direction,
    },
    {
      id: "recipient",
      type: "text",
      binding: "{{recipient_name}}",
      x: centerX,
      y: 260,
      width: contentWidth,
      height: 90,
      fontFamily,
      minFontSize: 22,
      maxFontSize: 52,
      fontWeight: 700,
      color: "#1e3a8a",
      align: "center",
      direction,
    },
    {
      id: "issuer",
      type: "text",
      binding: "{{issuer_name}}",
      x: centerX,
      y: 420,
      width: contentWidth,
      height: 50,
      fontFamily,
      minFontSize: 14,
      maxFontSize: 24,
      fontWeight: 400,
      color: "#334155",
      align: "center",
      direction,
    },
    {
      id: "qr",
      type: "qr",
      x: Math.round(widthPx - 200),
      y: 560,
      size: 130,
      foregroundColor: "#0f172a",
    },
  ];
}

export function assertQaSeedAllowed(env: Record<string, string | undefined> = process.env): void {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const allowOverride = env.CREDIFY_QA_SEED_ALLOW?.trim() === "true";
  if (nodeEnv === "production" && !allowOverride) {
    throw new Error(
      "Refusing to run qa:seed when NODE_ENV=production unless CREDIFY_QA_SEED_ALLOW=true is explicitly set.",
    );
  }
}

@Injectable()
export class QaSeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rolesService: RolesService,
    private readonly userRepository: UserRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly templateRepository: CredentialTemplateRepository,
    private readonly localScryptProvider: LocalScryptProvider,
    private readonly signingKeyService: SigningKeyService,
    private readonly credentialsService: CredentialsService,
    @Optional() private readonly asyncJobsService?: AsyncJobsService,
    @Optional() private readonly auditLogService?: AuditLogService,
  ) {}

  /**
   * Idempotently seeds a multi-script QA showcase organization (Latin, Georgian, Arabic RTL, CJK),
   * representative credentials (ACTIVE, REVOKED, EXPIRED, TEST), batches, AsyncJobs, and AuditLogs.
   * Fails closed when NODE_ENV=production unless CREDIFY_QA_SEED_ALLOW=true (F024 §4.3, AC-3).
   */
  async runSeed(options: QaSeedOptions = {}): Promise<QaSeedResult> {
    const env = options.env ?? process.env;
    assertQaSeedAllowed(env);

    const orgSlug = (options.orgSlug?.trim() || DEFAULT_QA_ORG_SLUG).toLowerCase();
    if (!SLUG_REGEX.test(orgSlug)) {
      throw new BadRequestException(
        `Invalid --org-slug "${orgSlug}". Must match ${SLUG_REGEX.source}.`,
      );
    }

    // 1. Ensure system RBAC roles exist even on a freshly migrated database
    await this.rolesService.ensureSystemRoles();
    const ownerRole = await this.rolesService.getRequiredRoleByKey("OWNER");

    // 2. Idempotently create demo admin user with runtime-generated CSPRNG password (zero hardcoded passwords)
    const adminEmail = DEFAULT_QA_ADMIN_EMAIL;
    let existingAdmin = await this.userRepository.findPublicByEmail(adminEmail);
    let createdAdminUser = false;
    let generatedPassword: string | null = null;

    if (!existingAdmin) {
      const configuredPassword = env.QA_SEED_ADMIN_PASSWORD?.trim();
      const rawPassword =
        configuredPassword && configuredPassword.length >= 12
          ? configuredPassword
          : `CredifyQA!${randomBytes(16).toString("base64url")}`;
      const passwordHash = await this.localScryptProvider.hashPassword(rawPassword);
      existingAdmin = await this.userRepository.createUser({
        email: adminEmail,
        name: "Credify QA Admin",
        passwordHash,
      });
      createdAdminUser = true;
      generatedPassword =
        configuredPassword && configuredPassword.length >= 12 ? null : rawPassword;
    }
    const adminUser = existingAdmin;

    // 3. Idempotently ensure QA showcase organization & default workspace
    const existingOrg = await this.organizationRepository.findAnyBySlug(orgSlug);
    let organizationId: string;
    let workspaceId: string;

    if (!existingOrg) {
      const created = await this.organizationRepository.createWithDefaultWorkspaceAndOwner({
        name: "Credify QA Showcase Academy",
        slug: orgSlug,
        logoUrl: null,
        ownerUserId: adminUser.id,
        ownerRoleId: ownerRole.id,
      });
      organizationId = created.organization.id;
      workspaceId = created.defaultWorkspace.id;
    } else {
      organizationId = existingOrg.id;
      const defaultWs = await this.workspaceRepository.findDefaultInOrg(organizationId);
      if (!defaultWs) {
        const createdWs = await this.workspaceRepository.create({
          organizationId,
          name: "Default",
          slug: "default",
          isDefault: true,
        });
        workspaceId = createdWs.id;
      } else {
        workspaceId = defaultWs.id;
      }
      await this.prisma.orgMember.upsert({
        where: {
          organizationId_userId: {
            organizationId,
            userId: adminUser.id,
          },
        },
        update: { roleId: ownerRole.id },
        create: {
          organizationId,
          userId: adminUser.id,
          roleId: ownerRole.id,
        },
        select: { id: true },
      });
    }

    // 4. Ensure active Ed25519 signing key exists
    await this.signingKeyService.ensureOrganizationHasActiveKey(organizationId);

    // 5. Idempotently seed 4 multi-script templates (Latin, Georgian, Arabic RTL, CJK)
    const templateSpecs: Array<{
      name: string;
      format: "CERTIFICATE_A4_LANDSCAPE" | "BADGE_SQUARE";
      widthPx: number;
      heightPx: number;
      fontFamily: "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK";
      achievementName: string;
      achievementDescription: string;
    }> = [
      {
        name: "QA Latin Certificate",
        format: "CERTIFICATE_A4_LANDSCAPE",
        widthPx: 1400,
        heightPx: 990,
        fontFamily: "NotoSans",
        achievementName: "Distributed Systems Engineering Honors",
        achievementDescription: "Awarded for completing the Credify QA Latin curriculum.",
      },
      {
        name: "QA Georgian Diploma (ქართული)",
        format: "CERTIFICATE_A4_LANDSCAPE",
        widthPx: 1400,
        heightPx: 990,
        fontFamily: "NotoSansGeorgian",
        achievementName: "სისტემების არქიტექტურის სერტიფიკატი",
        achievementDescription: "მინიჭებულია ქართული ტიპოგრაფიისა და დიპლომის ტესტირებისთვის.",
      },
      {
        name: "QA Arabic RTL Certificate (العربية)",
        format: "CERTIFICATE_A4_LANDSCAPE",
        widthPx: 1400,
        heightPx: 990,
        fontFamily: "NotoSansArabic",
        achievementName: "شهادة هندسة النظم الموزعة",
        achievementDescription: "ممنوحة لاجتياز برنامج الشهادات الرقمية باللغة العربية.",
      },
      {
        name: "QA CJK Achievement Badge (中文)",
        format: "BADGE_SQUARE",
        widthPx: 1000,
        heightPx: 1000,
        fontFamily: "NotoSansCJK",
        achievementName: "云原生分布式系统架构师认证",
        achievementDescription: "用于验证中文及东亚字体的可验证数字徽章。",
      },
    ];

    const existingTemplates = await this.templateRepository.listInWorkspace(
      organizationId,
      workspaceId,
    );
    const templateByName = new Map<string, string>(existingTemplates.map((t) => [t.name, t.id]));

    for (const spec of templateSpecs) {
      if (!templateByName.has(spec.name)) {
        const createdTpl = await this.templateRepository.create({
          id: randomUUID(),
          organizationId,
          workspaceId,
          name: spec.name,
          description: `Deterministic QA showcase template (${spec.fontFamily})`,
          format: spec.format,
          widthPx: spec.widthPx,
          heightPx: spec.heightPx,
          backgroundStorageKey: null,
          backgroundContentType: null,
          elementsJson: buildScriptTemplateElements(
            spec.fontFamily,
            spec.widthPx,
          ) as unknown as Prisma.InputJsonValue,
          defaultAchievementName: spec.achievementName,
          defaultAchievementDescription: spec.achievementDescription,
          defaultCriteriaNarrative: "Verified completion in Credify QA showcase.",
          defaultBadgeImageKey: null,
        });
        templateByName.set(spec.name, createdTpl.id);
      }
    }

    // 6. Idempotently issue 4 representative credentials (ACTIVE, REVOKED, EXPIRED, TEST)
    const credentialSeeds = [
      {
        externalId: "qa-seed-active-latin",
        templateId: templateByName.get("QA Latin Certificate") ?? null,
        dto: {
          recipientName: "Ada Lovelace",
          recipientEmail: "ada.qa@credify.demo",
          achievementName: "Distributed Systems Engineering Honors",
          achievementDescription: "Active showcase credential in Latin script.",
        },
        options: { isTest: false, sendRecipientEmail: false },
      },
      {
        externalId: "qa-seed-revoked-georgian",
        templateId: templateByName.get("QA Georgian Diploma (ქართული)") ?? null,
        dto: {
          recipientName: "გიორგი ბერიძე",
          recipientEmail: "giorgi.qa@credify.demo",
          achievementName: "სისტემების არქიტექტურის სერტიფიკატი",
          achievementDescription: "Pre-revoked showcase credential with Bitstring bit flipped.",
        },
        options: {
          isTest: false,
          sendRecipientEmail: false,
          issuedAt: "2026-01-15T10:00:00.000Z",
          revokedAt: "2026-02-01T10:00:00.000Z",
          revocationReason: "QA Showcase Revocation Demonstration",
        },
      },
      {
        externalId: "qa-seed-expired-arabic",
        templateId: templateByName.get("QA Arabic RTL Certificate (العربية)") ?? null,
        dto: {
          recipientName: "ليلى منصور",
          recipientEmail: "layla.qa@credify.demo",
          achievementName: "شهادة هندسة النظم الموزعة",
          achievementDescription: "Expired showcase credential in Arabic RTL script.",
          expiresAt: "2025-06-01T00:00:00.000Z",
        },
        options: {
          isTest: false,
          sendRecipientEmail: false,
          issuedAt: "2024-06-01T00:00:00.000Z",
        },
      },
      {
        externalId: "qa-seed-test-cjk",
        templateId: templateByName.get("QA CJK Achievement Badge (中文)") ?? null,
        dto: {
          recipientName: "张伟",
          recipientEmail: "zhangwei.qa@credify.demo",
          achievementName: "云原生分布式系统架构师认证",
          achievementDescription: "Sandbox test-mode badge in CJK script.",
        },
        options: { isTest: true, sendRecipientEmail: false },
      },
    ];

    for (const seed of credentialSeeds) {
      await this.credentialsService.issueDirectCredentialWithMeta(
        organizationId,
        workspaceId,
        seed.dto,
        {
          ...seed.options,
          templateId: seed.templateId,
          externalId: seed.externalId,
          skipQuotaReservation: true,
        },
      );
    }

    // 7. Idempotently seed 1 COMPLETED & 1 PARTIAL_FAILURE IssuanceBatch + AsyncJob timelines
    const batchDefs = [
      {
        sourceFileName: "qa-seed-completed.csv",
        status: "COMPLETED" as const,
        jobStatus: "SUCCEEDED" as const,
        totalCount: 3,
        processedCount: 3,
        failedCount: 0,
        errorsJson: [] as Array<{ index: number; recipientEmail: string; reason: string }>,
        title: "QA Showcase Completed Roster (3 credentials)",
      },
      {
        sourceFileName: "qa-seed-partial.csv",
        status: "PARTIAL_FAILURE" as const,
        jobStatus: "PARTIAL_FAILURE" as const,
        totalCount: 3,
        processedCount: 2,
        failedCount: 1,
        errorsJson: [
          {
            index: 2,
            recipientEmail: "invalid-row@credify.demo",
            reason: "Missing required achievementDescription column.",
          },
        ],
        title: "QA Showcase Partial Roster (2 succeeded, 1 failed)",
      },
    ];

    let batchesCount = 0;
    let asyncJobsCount = 0;
    for (const def of batchDefs) {
      let existingBatch = await this.prisma.issuanceBatch.findFirst({
        where: { organizationId, workspaceId, sourceFileName: def.sourceFileName },
        select: { id: true },
      });
      if (!existingBatch) {
        const batchId = randomUUID();
        existingBatch = await this.prisma.issuanceBatch.create({
          data: {
            id: batchId,
            organizationId,
            workspaceId,
            templateId: templateByName.get("QA Latin Certificate") ?? null,
            status: def.status,
            isTest: false,
            sourceFileName: def.sourceFileName,
            totalCount: def.totalCount,
            processedCount: def.processedCount,
            failedCount: def.failedCount,
            itemsStorageKey: `batches/${organizationId}/${batchId}/items.json`,
            errorsJson: def.errorsJson as unknown as Prisma.InputJsonValue,
            createdByUserId: adminUser.id,
          },
          select: { id: true },
        });
      }
      batchesCount += 1;

      if (this.asyncJobsService) {
        const existingJob = await this.asyncJobsService.findLatestByResource({
          organizationId,
          workspaceId,
          type: "BATCH_ISSUANCE",
          resourceType: "batch",
          resourceId: existingBatch.id,
        });
        if (!existingJob) {
          await this.asyncJobsService.createJob({
            organizationId,
            workspaceId,
            type: "BATCH_ISSUANCE",
            status: def.jobStatus,
            isTest: false,
            resourceType: "batch",
            resourceId: existingBatch.id,
            title: def.title,
            progressCurrent: def.processedCount,
            progressTotal: def.totalCount,
            failedCount: def.failedCount,
            createdByUserId: adminUser.id,
            initialStep: {
              step: def.failedCount > 0 ? "partial_failure" : "completed",
              status: def.failedCount > 0 ? "warning" : "ok",
              message:
                def.failedCount > 0
                  ? "Seeded partial-failure batch for QA /jobs inspection."
                  : "Seeded completed batch for QA /jobs inspection.",
            },
          });
        }
        asyncJobsCount += 1;
      }
    }

    // 8. Ensure at least one showcase AuditLog entry exists for /audit-logs inspection
    let auditLogsCount = await this.prisma.auditLog.count({ where: { organizationId } });
    if (auditLogsCount === 0 && this.auditLogService) {
      await this.auditLogService.record({
        organizationId,
        workspaceId: null,
        actorType: "SYSTEM",
        actorId: "qa-seed",
        actorLabel: "system:qa-seed",
        action: AUDIT_ACTIONS.ORG_UPDATED,
        resourceType: "organization",
        resourceId: organizationId,
        metadata: { source: "qa:seed", orgSlug },
      });
      auditLogsCount = 1;
    }

    const totalCredentials = await this.prisma.issuedCredential.count({
      where: { organizationId, workspaceId },
    });

    return {
      orgSlug,
      organizationId,
      workspaceId,
      adminEmail,
      createdAdminUser,
      generatedPassword,
      templatesCount: templateSpecs.length,
      credentialsCount: totalCredentials,
      batchesCount,
      asyncJobsCount,
      auditLogsCount,
    };
  }
}
