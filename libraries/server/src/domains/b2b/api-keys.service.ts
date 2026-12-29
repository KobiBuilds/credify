import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ALL_API_KEY_SCOPES,
  AUDIT_ACTIONS,
  CREDIFY_API_VERSION,
  SUPPORTED_CREDIFY_API_VERSIONS,
  type ApiKeyDto,
  type ApiKeyModeValue,
  type ApiKeyScope,
  type CreateApiKeyResponseDto,
} from "@credify/helpers";
import {
  ApiKeyRepository,
  type ApiKeyPublicRecord,
} from "../../database/repositories/api-key.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { UserRepository } from "../../database/repositories/user.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import type { CreateApiKeyDto } from "../../dtos/b2b/create-api-key.dto.js";
import {
  EmailVerificationGateService,
  type EmailVerificationActorUser,
} from "../auth/email-verification-gate.service.js";
import { BillingService } from "../billing/billing.service.js";
import { createOrganizationSuspendedException } from "../billing/suspension.exceptions.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import type { OrganizationContext } from "../organizations/organizations.service.js";
import type { Permission } from "../rbac/rbac.constants.js";
import type { WorkspaceContext } from "../workspaces/workspaces.service.js";

export const API_KEY_SCOPE_TO_PERMISSION: Record<ApiKeyScope, Permission> = {
  "credentials:read": "workspace:credentials:read",
  "credentials:write": "workspace:credentials:write",
  "credentials:revoke": "workspace:credentials:revoke",
  "designs:read": "workspace:designs:read",
  "designs:manage": "workspace:designs:manage",
  "achievements:read": "workspace:achievements:read",
  "achievements:manage": "workspace:achievements:manage",
  "rosters:write": "workspace:credentials:write",
  "webhooks:read": "workspace:webhooks:read",
  "webhooks:manage": "workspace:webhooks:manage",
  "analytics:read": "workspace:analytics:read",
  "jobs:read": "workspace:jobs:read",
  "jobs:manage": "workspace:jobs:manage",
  "audit:read": "org:audit:read",
};

export interface AuthenticatedApiKeyContext {
  apiKey: ApiKeyDto;
  mode: ApiKeyModeValue;
  orgContext: OrganizationContext;
  workspaceContext: WorkspaceContext;
}

export function hashApiKeyToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function isCredifyApiKeyToken(token: string): boolean {
  return token.startsWith("cred_live_") || token.startsWith("cred_test_");
}

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly apiKeyRepository: ApiKeyRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly emailVerificationGate?: EmailVerificationGateService,
    @Optional() private readonly userRepository?: UserRepository,
  ) {}

  toDto(row: ApiKeyPublicRecord): ApiKeyDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      name: row.name,
      mode: row.mode as ApiKeyModeValue,
      keyPrefix: row.keyPrefix,
      scopes: row.scopes as ApiKeyScope[],
      apiVersion: row.apiVersion,
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listKeys(organizationId: string, workspaceId: string): Promise<{ items: ApiKeyDto[] }> {
    const rows = await this.apiKeyRepository.listInWorkspace(organizationId, workspaceId);
    return { items: rows.map((row) => this.toDto(row)) };
  }

  async createKey(
    organizationId: string,
    workspaceId: string,
    createdByUserId: string | null,
    dto: CreateApiKeyDto,
    orgPermissions?: readonly string[],
    actorUser?: EmailVerificationActorUser | null,
  ): Promise<CreateApiKeyResponseDto> {
    const mode: ApiKeyModeValue = dto.mode ?? "LIVE";
    const apiVersion = dto.apiVersion ?? CREDIFY_API_VERSION;
    if (!SUPPORTED_CREDIFY_API_VERSIONS.includes(apiVersion)) {
      throw new BadRequestException(`Unsupported Credify API version "${apiVersion}".`);
    }

    if (mode === "LIVE" && this.emailVerificationGate) {
      const effectiveActor =
        actorUser !== undefined
          ? actorUser
          : createdByUserId && this.userRepository
            ? await this.userRepository.findPublicById(createdByUserId)
            : null;
      this.emailVerificationGate.assertCanCreateLiveApiKeyOrMcpGrant(effectiveActor, mode);
    }

    const dedupedScopes = Array.from(new Set(dto.scopes)).filter((s): s is ApiKeyScope =>
      (ALL_API_KEY_SCOPES as readonly string[]).includes(s),
    );
    if (dedupedScopes.length === 0) {
      throw new BadRequestException("At least one valid API key scope is required.");
    }

    // F023 §4.1 Anti-escalation boundary: `audit:read` requires org-level `org:audit:read` AND `LIVE` mode!
    if (dedupedScopes.includes("audit:read")) {
      if (mode !== "LIVE") {
        throw new ForbiddenException('The "audit:read" scope is restricted to LIVE mode API keys.');
      }
      if (!orgPermissions?.includes("org:audit:read")) {
        throw new ForbiddenException(
          'Creating an API key with "audit:read" requires organization-level org:audit:read permission (OWNER or ADMIN).',
        );
      }
    }

    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now())) {
      throw new BadRequestException("expiresAt must be a valid future ISO-8601 date.");
    }

    if (this.billingService) {
      await this.billingService.assertPlanLimit(organizationId, "apiKeys", 1);
    }

    const prefixBase = mode === "TEST" ? "cred_test_" : "cred_live_";
    const rawSecret = randomBytes(24).toString("hex");
    const rawKey = `${prefixBase}${rawSecret}`;
    const keyPrefix = rawKey.slice(0, prefixBase.length + 4);
    const keyHash = hashApiKeyToken(rawKey);

    const created = await this.apiKeyRepository.create({
      organizationId,
      workspaceId,
      name: dto.name.trim(),
      mode,
      keyPrefix,
      keyHash,
      scopes: dedupedScopes,
      apiVersion,
      createdByUserId,
      expiresAt,
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.API_KEY_CREATED,
      resourceType: "api_key",
      resourceId: created.id,
      metadata: {
        name: created.name,
        mode,
        keyPrefix,
        scopes: dedupedScopes,
      },
    });

    return {
      apiKey: this.toDto(created),
      rawKey,
    };
  }

  async revokeKey(organizationId: string, workspaceId: string, keyId: string): Promise<ApiKeyDto> {
    const existing = await this.apiKeyRepository.findByIdInWorkspace(
      organizationId,
      workspaceId,
      keyId,
    );
    if (!existing) {
      throw new NotFoundException("API key not found.");
    }
    if (existing.revokedAt) {
      return this.toDto(existing);
    }
    const revoked = await this.apiKeyRepository.revoke(existing.id);

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.API_KEY_REVOKED,
      resourceType: "api_key",
      resourceId: revoked.id,
      metadata: {
        name: revoked.name,
        keyPrefix: revoked.keyPrefix,
      },
    });

    return this.toDto(revoked);
  }

  async authenticateBearerToken(rawToken: string): Promise<AuthenticatedApiKeyContext> {
    if (!isCredifyApiKeyToken(rawToken)) {
      throw new UnauthorizedException("Invalid API key format.");
    }

    const keyHash = hashApiKeyToken(rawToken);
    const record = await this.apiKeyRepository.findActiveByKeyHash(keyHash);
    if (!record) {
      throw new UnauthorizedException("API key is invalid, expired, or revoked.");
    }

    const [orgRow, workspace] = await Promise.all([
      typeof this.organizationRepository.findContextById === "function"
        ? this.organizationRepository.findContextById(record.organizationId)
        : this.organizationRepository.findActiveById(record.organizationId),
      this.workspaceRepository.findActiveByIdInOrg(record.organizationId, record.workspaceId),
    ]);

    if (!orgRow || !workspace) {
      throw new UnauthorizedException("API key tenant is no longer active.");
    }

    if (
      "suspendedAt" in orgRow &&
      orgRow.suspendedAt !== null &&
      orgRow.suspendedAt !== undefined
    ) {
      throw createOrganizationSuspendedException();
    }

    const { suspendedAt: _suspendedAt, ...org } = orgRow as typeof orgRow & {
      suspendedAt?: Date | null;
    };

    await this.apiKeyRepository.touchLastUsed(record.id);

    const mappedPermissions: Permission[] = [];
    for (const scope of record.scopes as ApiKeyScope[]) {
      const perm = API_KEY_SCOPE_TO_PERMISSION[scope];
      if (perm) {
        mappedPermissions.push(perm);
      }
    }

    const syntheticRole = {
      id: `api-key:${record.id}`,
      organizationId: null,
      key: "API_KEY",
      displayName: "Scoped API Key",
      description: null,
      permissions: mappedPermissions,
      isSystem: false,
    };

    return {
      apiKey: this.toDto(record),
      mode: record.mode as ApiKeyModeValue,
      orgContext: {
        organization: org,
        role: syntheticRole,
        permissions: mappedPermissions,
      },
      workspaceContext: {
        workspace,
        effectiveRoleKey: "API_KEY",
        permissions: mappedPermissions,
      },
    };
  }
}
