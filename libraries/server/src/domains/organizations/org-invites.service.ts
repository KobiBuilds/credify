import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { AUDIT_ACTIONS } from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import {
  OrgInviteRepository,
  type OrgInviteWithOrganization,
  type PublicOrgInvite,
} from "../../database/repositories/org-invite.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { UserRepository, type PublicUser } from "../../database/repositories/user.repository.js";
import { AUTH_MAILER_PORT, type AuthMailerPort } from "../../providers/mail/auth-mailer.port.js";
import { BillingService } from "../billing/billing.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { RolesService } from "../rbac/roles.service.js";
import {
  SYSTEM_ROLES,
  hasImplicitAllWorkspaceAccess,
  isSystemRoleKey,
} from "../rbac/rbac.constants.js";
import { generateOpaqueToken, hashOpaqueToken, normalizeEmail } from "../auth/auth.crypto.js";
import { EmailVerificationGateService } from "../auth/email-verification-gate.service.js";
import { EmailVelocityRampService } from "../mail/email-velocity-ramp.service.js";
import type { CreateOrgInviteDto } from "../../dtos/organizations/create-org-invite.dto.js";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function resolveActorPermissions(
  actorPermissionsOrRoleKey: readonly string[] | string,
): readonly string[] {
  if (typeof actorPermissionsOrRoleKey !== "string") {
    return actorPermissionsOrRoleKey;
  }
  return isSystemRoleKey(actorPermissionsOrRoleKey)
    ? SYSTEM_ROLES[actorPermissionsOrRoleKey].permissions
    : [];
}

export interface InspectOrgInviteResult {
  organizationName: string;
  roleKey: string;
  invitedEmail: string;
  workspaceName?: string;
  expiresAt: Date;
}

export interface AcceptOrgInviteResult {
  organizationId: string;
  workspaceId?: string;
  roleKey: string;
}

@Injectable()
export class OrgInvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orgInviteRepository: OrgInviteRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly userRepository: UserRepository,
    private readonly rolesService: RolesService,
    private readonly billingService: BillingService,
    @Inject(AUTH_MAILER_PORT) private readonly authMailer: AuthMailerPort,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly emailVerificationGate?: EmailVerificationGateService,
    @Optional() private readonly emailVelocityRampService?: EmailVelocityRampService,
  ) {}

  async listPendingInvites(organizationId: string): Promise<PublicOrgInvite[]> {
    return this.orgInviteRepository.listPendingByOrganization(organizationId);
  }

  async createInvite(
    organizationId: string,
    actorUserId: string,
    actorPermissionsOrRoleKey: readonly string[] | string,
    dto: CreateOrgInviteDto,
  ): Promise<{ invite: PublicOrgInvite; inviteUrl: string }> {
    const role = await this.rolesService.getRequiredRoleByKey(dto.roleKey, organizationId);
    const actorPermissions = resolveActorPermissions(actorPermissionsOrRoleKey);
    this.rolesService.assertCanManageTargetRole(
      actorPermissions,
      role.permissions,
      role.key,
      role.key === "OWNER" && role.isSystem !== false,
    );

    const organization = await this.organizationRepository.findActiveById(organizationId);
    if (!organization) {
      throw new NotFoundException("Organization not found.");
    }

    if (dto.workspaceId) {
      const workspace = await this.workspaceRepository.findActiveByIdInOrg(
        organizationId,
        dto.workspaceId,
      );
      if (!workspace) {
        throw new BadRequestException("Target workspace does not belong to this organization.");
      }
    }

    const inviter = await this.userRepository.findPublicById(actorUserId);

    this.emailVerificationGate?.assertCanSendOrgInvite(inviter);

    const normalizedEmail = normalizeEmail(dto.email);
    await this.emailVelocityRampService?.assertWithinVelocityRamp(
      organizationId,
      [normalizedEmail],
      {
        mode: "sync",
        excludeEmail: inviter?.email ?? null,
      },
    );

    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    const invite = await this.prisma.$transaction(async (tx) => {
      await this.billingService.assertMemberQuotaTx(tx, organizationId);

      return this.orgInviteRepository.create(
        {
          organizationId,
          workspaceId: dto.workspaceId ?? null,
          email: normalizedEmail,
          roleId: role.id,
          tokenHash,
          invitedByUserId: actorUserId,
          expiresAt,
        },
        tx,
      );
    });

    const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
    const inviteUrl = `${frontendUrl}/invites/accept?token=${encodeURIComponent(rawToken)}`;

    try {
      await this.authMailer.sendOrgInviteEmail({
        organizationId,
        to: normalizedEmail,
        organizationName: organization.name,
        invitedByName: inviter?.name ?? "A team administrator",
        roleName: role.displayName,
        inviteUrl,
        expiresAt,
      });
    } catch (err) {
      // Roll back the pending invite row if outbound email failed (e.g., emailsPerDay 429) so the org does not leak a members quota slot (F035 §4.1 #21)
      if (typeof this.orgInviteRepository.revokeById === "function") {
        await this.orgInviteRepository.revokeById(organizationId, invite.id).catch(() => undefined);
      }
      throw err;
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: dto.workspaceId ?? null,
      action: AUDIT_ACTIONS.MEMBER_INVITED,
      resourceType: "org_invite",
      resourceId: invite.id,
      metadata: {
        roleKey: dto.roleKey,
      },
    });

    return { invite, inviteUrl };
  }

  async revokeInvite(organizationId: string, inviteId: string): Promise<{ revoked: true }> {
    const revoked = await this.orgInviteRepository.revokeById(organizationId, inviteId);
    if (!revoked) {
      throw new NotFoundException("Pending organization invite not found.");
    }
    return { revoked: true };
  }

  async inspectInvite(rawToken: string): Promise<InspectOrgInviteResult> {
    const invite = await this.loadValidPendingInvite(rawToken);
    return {
      organizationName: invite.organization.name,
      roleKey: invite.role.key,
      invitedEmail: invite.email,
      ...(invite.workspace ? { workspaceName: invite.workspace.name } : {}),
      expiresAt: invite.expiresAt,
    };
  }

  async validatePendingInviteForEmail(
    rawToken: string,
    email: string,
  ): Promise<OrgInviteWithOrganization> {
    const invite = await this.loadValidPendingInvite(rawToken);
    if (normalizeEmail(email) !== normalizeEmail(invite.email)) {
      throw new ForbiddenException("This invite was issued for a different email address.");
    }
    return invite;
  }

  async acceptInvite(
    rawToken: string,
    user: Pick<PublicUser, "id" | "email">,
  ): Promise<AcceptOrgInviteResult> {
    const invite = await this.validatePendingInviteForEmail(rawToken, user.email);

    let targetWorkspaceId: string | null = invite.workspaceId;
    if (targetWorkspaceId) {
      const activeTarget = await this.workspaceRepository.findActiveByIdInOrg(
        invite.organizationId,
        targetWorkspaceId,
      );
      if (!activeTarget) {
        targetWorkspaceId = null;
      }
    }

    if (!targetWorkspaceId && !hasImplicitAllWorkspaceAccess(invite.role.permissions)) {
      const defaultWorkspace = await this.workspaceRepository.findDefaultInOrg(
        invite.organizationId,
      );
      targetWorkspaceId = defaultWorkspace?.id ?? null;
    }

    const accepted = await this.orgInviteRepository.acceptInviteAtomic({
      inviteId: invite.id,
      organizationId: invite.organizationId,
      userId: user.id,
      roleId: invite.roleId,
      targetWorkspaceId,
    });

    return {
      organizationId: accepted.organizationId,
      ...(accepted.workspaceId ? { workspaceId: accepted.workspaceId } : {}),
      roleKey: invite.role.key,
    };
  }

  private async loadValidPendingInvite(rawToken: string): Promise<OrgInviteWithOrganization> {
    const tokenHash = hashOpaqueToken(rawToken);
    const invite = await this.orgInviteRepository.findByTokenHash(tokenHash);
    if (!invite || invite.organization.deletedAt !== null) {
      throw new NotFoundException("Organization invite not found.");
    }

    if (invite.acceptedAt || invite.revokedAt || invite.expiresAt.getTime() <= Date.now()) {
      throw new GoneException("This organization invite is expired, revoked, or already accepted.");
    }

    return invite;
  }
}
