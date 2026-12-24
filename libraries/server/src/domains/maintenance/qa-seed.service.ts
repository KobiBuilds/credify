import { randomBytes } from "node:crypto";
import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  SLUG_REGEX,
  generatePrefixedId,
  type DesignOverlayElement,
} from "@credify/helpers";
import { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import { DesignTemplateRepository } from "../../database/repositories/design-template.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { UserRepository } from "../../database/repositories/user.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { LocalScryptProvider } from "../../providers/auth/local-scrypt.provider.js";
import { StarterAssetService } from "../../rendering/starter-asset.service.js";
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
  designsCount: number;
  achievementsCount: number;
  credentialsCount: number;
  batchesCount: number;
  asyncJobsCount: number;
  auditLogsCount: number;
}

const DEFAULT_QA_ORG_SLUG = "credify-qa-demo";
const DEFAULT_QA_ADMIN_EMAIL = "qa-admin@credify.demo";

function buildScriptDesignElements(
  fontFamily: "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK",
  widthPx: number,
  kind: "CERTIFICATE" | "BADGE",
): DesignOverlayElement[] {
  const direction = fontFamily === "NotoSansArabic" ? "rtl" : "ltr";
  if (kind === "BADGE") {
    return [
      {
        id: "badge-logo",
        type: "logo",
        x: Math.round(widthPx * 0.4),
        y: Math.round(widthPx * 0.17),
        width: Math.round(widthPx * 0.2),
        height: Math.round(widthPx * 0.14),
        objectFit: "contain",
      },
      {
        id: "badge-title",
        type: "text",
        binding: "{{achievement_name}}",
        x: Math.round(widthPx * 0.18),
        y: Math.round(widthPx * 0.42),
        width: Math.round(widthPx * 0.64),
        height: Math.round(widthPx * 0.18),
        fontFamily,
        minFontSize: 22,
        maxFontSize: 44,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        direction,
      },
      {
        id: "badge-issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: Math.round(widthPx * 0.22),
        y: Math.round(widthPx * 0.64),
        width: Math.round(widthPx * 0.56),
        height: Math.round(widthPx * 0.1),
        fontFamily,
        minFontSize: 16,
        maxFontSize: 24,
        fontWeight: 500,
        color: "#334155",
        align: "center",
        direction,
      },
    ];
  }

  const centerX = Math.round(widthPx * 0.1);
  const contentWidth = Math.round(widthPx * 0.8);
  return [
    {
      id: "org-logo",
      type: "logo",
      x: Math.round(widthPx * 0.42),
      y: 72,
      width: Math.round(widthPx * 0.16),
      height: 76,
      objectFit: "contain",
    },
    {
      id: "title",
      type: "text",
      binding: "{{achievement_name}}",
      x: centerX,
      y: 170,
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
      y: 310,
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
      y: 470,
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
      y: 620,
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
    private readonly designRepository: DesignTemplateRepository,
    private readonly achievementRepository: AchievementRepository,
    private readonly localScryptProvider: LocalScryptProvider,
    private readonly signingKeyService: SigningKeyService,
    private readonly credentialsService: CredentialsService,
    @Optional() private readonly starterAssetService?: StarterAssetService,
    @Optional() private readonly asyncJobsService?: AsyncJobsService,
    @Optional() private readonly auditLogService?: AuditLogService,
  ) {}

  /**
   * Idempotently seeds a multi-script QA showcase organization (Latin, Georgian, Arabic RTL, CJK),
   * starter-backed Certificate & Badge designs, paired & badge-only Achievements, representative
   * credentials (ACTIVE, REVOKED, EXPIRED, TEST), batches, AsyncJobs, and AuditLogs.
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
        emailVerifiedAt: new Date(),
      });
      createdAdminUser = true;
      generatedPassword =
        configuredPassword && configuredPassword.length >= 12 ? null : rawPassword;
    } else if (
      existingAdmin.emailVerifiedAt === null &&
      typeof this.userRepository.markEmailVerified === "function"
    ) {
      existingAdmin = await this.userRepository.markEmailVerified(existingAdmin.id, new Date());
    }
    const adminUser = existingAdmin;

    // 3. Idempotently ensure QA showcase organization & default workspace
    const existingOrg = await this.organizationRepository.findActiveBySlug(orgSlug);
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
          id: generatePrefixedId("om"),
          organizationId,
          userId: adminUser.id,
          roleId: ownerRole.id,
        },
        select: { id: true },
      });
    }

    // 4. Ensure active Ed25519 signing key exists
    await this.signingKeyService.ensureOrganizationHasActiveKey(organizationId);

    // 5. Idempotently seed multi-script & starter-backed Designs (Certificates + Badges)
    const classicStarter = this.starterAssetService?.getStarterDefinition("cert_classic_academic");
    const techHexStarter = this.starterAssetService?.getStarterDefinition("badge_tech_hex");

    const designSpecs: Array<{
      name: string;
      kind: "CERTIFICATE" | "BADGE";
      preset: "A4_LANDSCAPE" | "BADGE_SQUARE";
      widthPx: number;
      heightPx: number;
      transparentBg: boolean;
      starterKey: string | null;
      tintMode: "ORG_BRAND" | "ORIGINAL";
      elements: DesignOverlayElement[];
      description: string;
    }> = [
      {
        name: "QA Latin Classic Certificate",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: classicStarter?.widthPx ?? 1400,
        heightPx: classicStarter?.heightPx ?? 990,
        transparentBg: false,
        starterKey: classicStarter ? "cert_classic_academic" : null,
        tintMode: classicStarter ? "ORG_BRAND" : "ORIGINAL",
        elements: classicStarter
          ? classicStarter.defaultElements
          : buildScriptDesignElements("NotoSans", 1400, "CERTIFICATE"),
        description: "Starter-backed QA Latin certificate design.",
      },
      {
        name: "QA Tech Hex Badge",
        kind: "BADGE",
        preset: "BADGE_SQUARE",
        widthPx: techHexStarter?.widthPx ?? 1000,
        heightPx: techHexStarter?.heightPx ?? 1000,
        transparentBg: true,
        starterKey: techHexStarter ? "badge_tech_hex" : null,
        tintMode: techHexStarter ? "ORG_BRAND" : "ORIGINAL",
        elements: techHexStarter
          ? techHexStarter.defaultElements
          : buildScriptDesignElements("NotoSans", 1000, "BADGE"),
        description: "Starter-backed QA transparent hexagonal badge design.",
      },
      {
        name: "QA Georgian Diploma (ქართული)",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: 1400,
        heightPx: 990,
        transparentBg: false,
        starterKey: null,
        tintMode: "ORIGINAL",
        elements: buildScriptDesignElements("NotoSansGeorgian", 1400, "CERTIFICATE"),
        description: "Deterministic QA showcase design (NotoSansGeorgian).",
      },
      {
        name: "QA Arabic RTL Certificate (العربية)",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: 1400,
        heightPx: 990,
        transparentBg: false,
        starterKey: null,
        tintMode: "ORIGINAL",
        elements: buildScriptDesignElements("NotoSansArabic", 1400, "CERTIFICATE"),
        description: "Deterministic QA showcase design (NotoSansArabic).",
      },
      {
        name: "QA CJK Achievement Badge (中文)",
        kind: "BADGE",
        preset: "BADGE_SQUARE",
        widthPx: 1000,
        heightPx: 1000,
        transparentBg: true,
        starterKey: techHexStarter ? "badge_tech_hex" : null,
        tintMode: techHexStarter ? "ORG_BRAND" : "ORIGINAL",
        elements: buildScriptDesignElements("NotoSansCJK", 1000, "BADGE"),
        description: "Deterministic QA showcase badge design (NotoSansCJK).",
      },
    ];

    const existingDesigns = await this.designRepository.listInWorkspace(
      organizationId,
      workspaceId,
    );
    const designByName = new Map<string, string>(existingDesigns.map((d) => [d.name, d.id]));

    for (const spec of designSpecs) {
      if (!designByName.has(spec.name)) {
        const createdDesign = await this.designRepository.create({
          id: generatePrefixedId("dsn"),
          organizationId,
          workspaceId,
          kind: spec.kind,
          name: spec.name,
          description: spec.description,
          preset: spec.preset,
          widthPx: spec.widthPx,
          heightPx: spec.heightPx,
          transparentBg: spec.transparentBg,
          backgroundStorageKey: null,
          backgroundContentType: null,
          starterKey: spec.starterKey,
          tintMode: spec.tintMode,
          accentColorHex: null,
          elementsJson: spec.elements as unknown as Prisma.InputJsonValue,
        });
        designByName.set(spec.name, createdDesign.id);
      }
    }

    // 6. Idempotently seed 4 Achievements (paired Latin cert+badge, Georgian cert, Arabic cert, CJK badge-only)
    const achievementSpecs = [
      {
        name: "Distributed Systems Engineering Honors",
        description:
          "Awarded for completing the Credify QA Latin curriculum with dual certificate and badge.",
        criteriaNarrative: "Complete all distributed consensus labs and pass the capstone review.",
        achievementType: "Certificate",
        certificateDesignId: designByName.get("QA Latin Classic Certificate") ?? null,
        badgeDesignId: designByName.get("QA Tech Hex Badge") ?? null,
      },
      {
        name: "სისტემების არქიტექტურის სერტიფიკატი",
        description: "მინიჭებულია ქართული ტიპოგრაფიისა და დიპლომის ტესტირებისთვის.",
        criteriaNarrative: "Verified completion in Credify QA Georgian showcase.",
        achievementType: "Diploma",
        certificateDesignId: designByName.get("QA Georgian Diploma (ქართული)") ?? null,
        badgeDesignId: null,
      },
      {
        name: "شهادة هندسة النظم الموزعة",
        description: "ممنوحة لاجتياز برنامج الشهادات الرقمية باللغة العربية.",
        criteriaNarrative: "Verified completion in Credify QA Arabic RTL showcase.",
        achievementType: "Certificate",
        certificateDesignId: designByName.get("QA Arabic RTL Certificate (العربية)") ?? null,
        badgeDesignId: null,
      },
      {
        name: "云原生分布式系统架构师认证",
        description: "用于验证中文及东亚字体的可验证数字徽章。",
        criteriaNarrative: "Verified completion in Credify QA CJK badge showcase.",
        achievementType: "Badge",
        certificateDesignId: null,
        badgeDesignId: designByName.get("QA CJK Achievement Badge (中文)") ?? null,
      },
    ];

    const existingAchievements = await this.achievementRepository.listInWorkspace(
      organizationId,
      workspaceId,
    );
    const achievementByName = new Map<
      string,
      { id: string; certificateDesignId: string | null; badgeDesignId: string | null }
    >(
      existingAchievements.map((a) => [
        a.name,
        {
          id: a.id,
          certificateDesignId: a.certificateDesignId,
          badgeDesignId: a.badgeDesignId,
        },
      ]),
    );

    for (const spec of achievementSpecs) {
      if (!achievementByName.has(spec.name)) {
        const createdAch = await this.achievementRepository.create({
          id: generatePrefixedId("ach"),
          organizationId,
          workspaceId,
          name: spec.name,
          description: spec.description,
          criteriaNarrative: spec.criteriaNarrative,
          achievementType: spec.achievementType,
          certificateDesignId: spec.certificateDesignId,
          badgeDesignId: spec.badgeDesignId,
        });
        achievementByName.set(spec.name, {
          id: createdAch.id,
          certificateDesignId: createdAch.certificateDesignId,
          badgeDesignId: createdAch.badgeDesignId,
        });
      }
    }

    // 7. Idempotently issue 4 representative credentials (ACTIVE paired, REVOKED Georgian, EXPIRED Arabic, TEST CJK badge-only)
    const latinAch = achievementByName.get("Distributed Systems Engineering Honors");
    const georgianAch = achievementByName.get("სისტემების არქიტექტურის სერტიფიკატი");
    const arabicAch = achievementByName.get("شهادة هندسة النظم الموزعة");
    const cjkAch = achievementByName.get("云原生分布式系统架构师认证");

    const credentialSeeds = [
      {
        externalId: "qa-seed-active-latin",
        achievement: latinAch,
        dto: {
          recipientName: "Ada Lovelace",
          recipientEmail: "ada.qa@credify.demo",
          achievementName: "Distributed Systems Engineering Honors",
          achievementDescription: "Active paired showcase credential in Latin script.",
        },
        options: { isTest: false, sendRecipientEmail: false },
      },
      {
        externalId: "qa-seed-revoked-georgian",
        achievement: georgianAch,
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
        achievement: arabicAch,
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
        achievement: cjkAch,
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
          achievementId: seed.achievement?.id ?? null,
          certificateDesignId: seed.achievement?.certificateDesignId ?? null,
          badgeDesignId: seed.achievement?.badgeDesignId ?? null,
          externalId: seed.externalId,
          skipQuotaReservation: true,
        },
      );
    }

    // 8. Idempotently seed 1 COMPLETED & 1 PARTIAL_FAILURE IssuanceBatch + AsyncJob timelines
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
        const batchId = generatePrefixedId("bat");
        existingBatch = await this.prisma.issuanceBatch.create({
          data: {
            id: batchId,
            organizationId,
            workspaceId,
            achievementId: latinAch?.id ?? null,
            certificateDesignId: latinAch?.certificateDesignId ?? null,
            badgeDesignId: latinAch?.badgeDesignId ?? null,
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

    // 9. Ensure at least one showcase AuditLog entry exists for /audit-logs inspection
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
      designsCount: designSpecs.length,
      achievementsCount: achievementSpecs.length,
      credentialsCount: totalCredentials,
      batchesCount,
      asyncJobsCount,
      auditLogsCount,
    };
  }
}
