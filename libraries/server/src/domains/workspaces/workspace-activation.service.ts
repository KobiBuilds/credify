import { Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { QuickIssueSelfResponseDto, WorkspaceActivationStatusDto } from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { PublicUser } from "../../database/repositories/user.repository.js";
import { AchievementsService } from "../achievements/achievements.service.js";
import { B2bCredentialsService } from "../b2b/b2b-credentials.service.js";
import { PlanLimitExceededException } from "../billing/plan-limit-exceeded.exception.js";
import { SafetyLimitExceededException } from "../billing/safety-limit-exceeded.exception.js";
import { DesignsService } from "../designs/designs.service.js";
import { DidService } from "../keys/did.service.js";
import { PortalUrlService } from "../portal/portal-url.service.js";
import { StarterAssetService } from "../../rendering/starter-asset.service.js";

const QUICK_START_DESIGN_NAME = "Starter Certificate";
const QUICK_START_ACHIEVEMENT_NAME = "Verified Member Credential";
const QUICK_START_ACHIEVEMENT_DESCRIPTION =
  "Issued via Credify 60-Second Activation to preview live Open Badges 3.0 signing and portal verification.";

@Injectable()
export class WorkspaceActivationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly starterAssetService: StarterAssetService,
    private readonly designsService: DesignsService,
    private readonly achievementsService: AchievementsService,
    private readonly b2bCredentialsService: B2bCredentialsService,
    private readonly didService: DidService,
    @Optional() private readonly portalUrlService?: PortalUrlService,
  ) {}

  async getActivationStatus(
    organizationId: string,
    workspaceId: string,
  ): Promise<WorkspaceActivationStatusDto> {
    const [
      branding,
      designCount,
      achievementCount,
      credentialCount,
      latestNonRevokedCredential,
      latestAnyCredential,
      viewedCredentialCount,
      analyticsViewsCount,
    ] = await Promise.all([
      this.organizationRepository.findBrandingById(organizationId),
      this.prisma.designTemplate.count({
        where: { organizationId, workspaceId, deletedAt: null },
      }),
      this.prisma.achievement.count({
        where: { organizationId, workspaceId, deletedAt: null },
      }),
      this.prisma.issuedCredential.count({
        where: { organizationId, workspaceId, deletedAt: null },
      }),
      this.prisma.issuedCredential.findFirst({
        where: {
          organizationId,
          workspaceId,
          deletedAt: null,
          status: { not: "REVOKED" },
        },
        select: { publicCode: true },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.issuedCredential.findFirst({
        where: { organizationId, workspaceId, deletedAt: null },
        select: { publicCode: true },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.issuedCredential.count({
        where: {
          organizationId,
          workspaceId,
          deletedAt: null,
          firstViewedAt: { not: null },
        },
      }),
      this.prisma.credentialAnalyticsDaily.count({
        where: {
          organizationId,
          workspaceId,
          viewsCount: { gt: 0 },
        },
      }),
    ]);

    if (!branding) {
      throw new NotFoundException("Organization not found.");
    }

    const hasBranding = Boolean(branding.logoUrl || branding.brandPrimaryColor);
    const hasDesign = designCount >= 1;
    const hasAchievement = achievementCount >= 1;
    const hasIssuedCredential = credentialCount >= 1;
    const hasViewedPortal = viewedCredentialCount > 0 || analyticsViewsCount > 0;
    const firstCredentialPublicCode =
      latestNonRevokedCredential?.publicCode ?? latestAnyCredential?.publicCode ?? null;

    const completedSteps = [hasBranding, hasDesign, hasIssuedCredential, hasViewedPortal].filter(
      Boolean,
    ).length;

    return {
      hasBranding,
      hasDesign,
      hasAchievement,
      hasIssuedCredential,
      hasViewedPortal,
      firstCredentialPublicCode,
      completedSteps,
      totalSteps: 4,
    };
  }

  async quickIssueSelf(
    organizationId: string,
    workspaceId: string,
    actorUser: PublicUser,
  ): Promise<QuickIssueSelfResponseDto> {
    // 1. Reuse workspace's first active Achievement if one exists
    const existingAchievement = await this.prisma.achievement.findFirst({
      where: { organizationId, workspaceId, deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });

    let achievementId: string | undefined = existingAchievement?.id;
    let fallbackCertificateDesignId: string | undefined;
    let fallbackBadgeDesignId: string | undefined;

    if (!achievementId) {
      // 2. Reuse existing active Certificate design, or fall back to an existing Badge design
      // (e.g. imported from /try) before creating a tinted Starter Certificate (F041 §4.3).
      const existingCertDesign = await this.prisma.designTemplate.findFirst({
        where: { organizationId, workspaceId, deletedAt: null, kind: "CERTIFICATE" },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      let certDesignId: string | undefined = existingCertDesign?.id;
      let badgeDesignId: string | undefined;

      if (!certDesignId) {
        const existingBadgeDesign = await this.prisma.designTemplate.findFirst({
          where: { organizationId, workspaceId, deletedAt: null, kind: "BADGE" },
          select: { id: true },
          orderBy: { createdAt: "asc" },
        });
        badgeDesignId = existingBadgeDesign?.id;
      }

      if (!certDesignId && !badgeDesignId) {
        const starter = this.starterAssetService.getStarterDefinition("cert_classic_academic");
        if (starter) {
          try {
            const createdDesign = await this.designsService.createDesign(
              organizationId,
              workspaceId,
              {
                name: QUICK_START_DESIGN_NAME,
                description: starter.description,
                kind: "CERTIFICATE",
                preset: starter.preset,
                transparentBg: starter.transparentBg,
                starterKey: starter.key,
                tintMode: "ORG_BRAND",
                elements: starter.defaultElements,
              },
            );
            certDesignId = createdDesign.id;
          } catch (err) {
            if (
              !(err instanceof PlanLimitExceededException) &&
              !(err instanceof SafetyLimitExceededException)
            ) {
              throw err;
            }
          }
        }
      }

      fallbackCertificateDesignId = certDesignId;
      fallbackBadgeDesignId = badgeDesignId;

      // 3. Create 1 starter Achievement (falling back cleanly to headless ad-hoc issuance if plan/safety quota is full)
      try {
        const createdAchievement = await this.achievementsService.createAchievement(
          organizationId,
          workspaceId,
          {
            name: QUICK_START_ACHIEVEMENT_NAME,
            description: QUICK_START_ACHIEVEMENT_DESCRIPTION,
            ...(certDesignId ? { certificateDesignId: certDesignId } : {}),
            ...(badgeDesignId ? { badgeDesignId } : {}),
          },
        );
        achievementId = createdAchievement.id;
      } catch (err) {
        if (
          !(err instanceof PlanLimitExceededException) &&
          !(err instanceof SafetyLimitExceededException)
        ) {
          throw err;
        }
      }
    }

    // 4. Issue 1 real live credential to the authenticated user's own email (respecting F036 soft-gate & F035 quotas)
    const issued = await this.b2bCredentialsService.issueCredentialV1(
      organizationId,
      workspaceId,
      {
        ...(achievementId
          ? { achievementId }
          : {
              achievementName: QUICK_START_ACHIEVEMENT_NAME,
              achievementDescription: QUICK_START_ACHIEVEMENT_DESCRIPTION,
              ...(fallbackCertificateDesignId
                ? { certificateDesignId: fallbackCertificateDesignId }
                : {}),
              ...(fallbackBadgeDesignId ? { badgeDesignId: fallbackBadgeDesignId } : {}),
            }),
        recipientName: actorUser.name,
        recipientEmail: actorUser.email,
        isTest: false,
        sendRecipientEmail: true,
      },
      undefined,
      { actorUser },
    );

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const portalUrl = this.portalUrlService
      ? await this.portalUrlService.buildCredentialPortalUrl(
          organizationId,
          issued.publicCode,
          baseOrigin,
        )
      : `${baseOrigin}/c/${encodeURIComponent(issued.publicCode)}`;

    return {
      credentialId: issued.id,
      publicCode: issued.publicCode,
      portalUrl,
    };
  }
}
