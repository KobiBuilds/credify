import "reflect-metadata";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { Test } from "@nestjs/testing";
import {
  BadRequestException,
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import {
  BillingService,
  JwtTokenService,
  OrganizationsService,
  PlanLimitExceededException,
  RateLimiterService,
  SYSTEM_ROLES,
  UserRepository,
  WorkspaceActivationService,
  WorkspacesService,
} from "@credify/server";
import { WorkspacesController } from "./workspaces.controller.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";

describe("WorkspacesController (Workspace Headers, Isolation & RBAC)", () => {
  const jwtSecret = randomBytes(32).toString("hex");
  const orgId = "org_0196f8a2b3c47abc8def012345";
  const wsId = "ws_0196f8a2b3c47abc8def012346";
  const userId = "usr_0196f8a2b3c47abc8def012344";
  const now = new Date();
  const user = {
    id: userId,
    email: "alice@example.com",
    name: "Alice",
    avatarUrl: null,
    emailVerifiedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  let app: INestApplication;
  let jwtService: JwtTokenService;
  let authToken: string;
  let orgsServiceMock: { getOrganizationContext: ReturnType<typeof vi.fn> };
  let workspacesServiceMock: {
    listWorkspaces: ReturnType<typeof vi.fn>;
    createWorkspace: ReturnType<typeof vi.fn>;
    resolveWorkspaceContext: ReturnType<typeof vi.fn>;
    updateWorkspace: ReturnType<typeof vi.fn>;
    softDeleteWorkspace: ReturnType<typeof vi.fn>;
    listWorkspaceMembers: ReturnType<typeof vi.fn>;
    addWorkspaceMember: ReturnType<typeof vi.fn>;
    removeWorkspaceMember: ReturnType<typeof vi.fn>;
  };
  let userRepoMock: { findPublicById: ReturnType<typeof vi.fn> };
  let billingServiceMock: {
    isBillingEnabled: ReturnType<typeof vi.fn>;
    assertPlanLimit: ReturnType<typeof vi.fn>;
  };
  let activationServiceMock: {
    getActivationStatus: ReturnType<typeof vi.fn>;
    quickIssueSelf: ReturnType<typeof vi.fn>;
  };
  let rateLimiterMock: {
    consume: ReturnType<typeof vi.fn>;
  };

  const makeOrgCtx = (roleKey: keyof typeof SYSTEM_ROLES) => ({
    organization: {
      id: orgId,
      name: "Acme",
      slug: "acme",
      logoUrl: null,
      createdAt: now,
      updatedAt: now,
    },
    role: {
      id: `role-${roleKey}`,
      key: roleKey,
      displayName: SYSTEM_ROLES[roleKey].displayName,
      description: null,
      permissions: [...SYSTEM_ROLES[roleKey].permissions],
      isSystem: true,
    },
    permissions: [...SYSTEM_ROLES[roleKey].permissions],
  });

  beforeAll(async () => {
    process.env.JWT_SECRET = jwtSecret;
    jwtService = new JwtTokenService();
    authToken = await jwtService.signAccessToken({ id: user.id, email: user.email });

    orgsServiceMock = { getOrganizationContext: vi.fn() };
    workspacesServiceMock = {
      listWorkspaces: vi.fn(),
      createWorkspace: vi.fn(),
      resolveWorkspaceContext: vi.fn(),
      updateWorkspace: vi.fn(),
      softDeleteWorkspace: vi.fn(),
      listWorkspaceMembers: vi.fn(),
      addWorkspaceMember: vi.fn(),
      removeWorkspaceMember: vi.fn(),
    };
    userRepoMock = { findPublicById: vi.fn().mockResolvedValue(user) };
    billingServiceMock = {
      isBillingEnabled: vi.fn().mockReturnValue(false),
      assertPlanLimit: vi.fn().mockResolvedValue(undefined),
    };
    activationServiceMock = {
      getActivationStatus: vi.fn().mockResolvedValue({
        hasBranding: true,
        hasDesign: false,
        hasAchievement: false,
        hasIssuedCredential: false,
        hasViewedPortal: false,
        firstCredentialPublicCode: null,
        completedSteps: 1,
        totalSteps: 4,
      }),
      quickIssueSelf: vi.fn().mockResolvedValue({
        credentialId: "crd_0196f8a2b3c47abc8def012349",
        publicCode: "abc1234567",
        portalUrl: "http://localhost:3000/c/abc1234567",
      }),
    };
    rateLimiterMock = {
      consume: vi.fn().mockResolvedValue({
        allowed: true,
        limit: 5,
        remaining: 4,
        resetAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600,
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [WorkspacesController],
      providers: [
        AuthRateLimitGuard,
        JwtAuthGuard,
        OrgContextGuard,
        OrgRolesGuard,
        PlanGateGuard,
        WorkspaceContextGuard,
        WorkspaceRolesGuard,
        { provide: OrganizationsService, useValue: orgsServiceMock },
        { provide: WorkspacesService, useValue: workspacesServiceMock },
        { provide: WorkspaceActivationService, useValue: activationServiceMock },
        { provide: BillingService, useValue: billingServiceMock },
        { provide: RateLimiterService, useValue: rateLimiterMock },
        { provide: JwtTokenService, useValue: jwtService },
        { provide: UserRepository, useValue: userRepoMock },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    userRepoMock.findPublicById.mockResolvedValue(user);
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns 400 when x-credify-workspace is missing/invalid and 403 on unauthorized workspace (AC-5)", async () => {
    orgsServiceMock.getOrganizationContext.mockResolvedValue(makeOrgCtx("MEMBER"));

    await request(app.getHttpServer())
      .get("/api/workspaces/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(400);

    await request(app.getHttpServer())
      .get("/api/workspaces/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", "invalid")
      .expect(400);

    workspacesServiceMock.resolveWorkspaceContext.mockRejectedValueOnce(
      new ForbiddenException("Cross-org workspace forbidden"),
    );

    await request(app.getHttpServer())
      .get("/api/workspaces/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", wsId)
      .expect(403);
  });

  it("enforces workspace role guards and propagates 400 on deleting the last active workspace (AC-5, AC-7)", async () => {
    // MEMBER cannot PATCH workspace -> 403
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeOrgCtx("MEMBER"));
    workspacesServiceMock.resolveWorkspaceContext.mockResolvedValueOnce({
      workspace: {
        id: wsId,
        organizationId: orgId,
        name: "Default",
        slug: "default",
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
      effectiveRoleKey: "MEMBER",
      permissions: ["workspace:read", "workspace:credentials:write"],
    });

    await request(app.getHttpServer())
      .patch("/api/workspaces/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", wsId)
      .send({ name: "Renamed" })
      .expect(403);

    // OWNER deleting last active workspace -> 400
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeOrgCtx("OWNER"));
    workspacesServiceMock.resolveWorkspaceContext.mockResolvedValueOnce({
      workspace: {
        id: wsId,
        organizationId: orgId,
        name: "Default",
        slug: "default",
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
      effectiveRoleKey: "OWNER",
      permissions: [
        "workspace:read",
        "workspace:update",
        "workspace:delete",
        "workspace:members:manage",
      ],
    });
    workspacesServiceMock.softDeleteWorkspace.mockRejectedValueOnce(
      new BadRequestException("Cannot delete the last active workspace"),
    );

    await request(app.getHttpServer())
      .delete("/api/workspaces/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", wsId)
      .expect(400);
  });

  it("enforces PlanGateGuard on POST /api/workspaces and returns 402 when workspace limit is exceeded", async () => {
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeOrgCtx("OWNER"));
    billingServiceMock.isBillingEnabled.mockReturnValueOnce(true);
    billingServiceMock.assertPlanLimit.mockRejectedValueOnce(
      new PlanLimitExceededException({
        metric: "workspaces",
        planKey: "free",
        currentUsage: 2,
        requestedDelta: 1,
        effectiveLimit: 2,
      }),
    );

    await request(app.getHttpServer())
      .post("/api/workspaces")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .send({ name: "Third", slug: "third" })
      .expect(402);
  });

  it("enforces workspace:read vs workspace:credentials:write on F037 activation endpoints (AC-2)", async () => {
    const wsPayload = {
      id: wsId,
      organizationId: orgId,
      name: "Default",
      slug: "default",
      isDefault: true,
      createdAt: now,
      updatedAt: now,
    };

    // VIEWER can read activation status (200)
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeOrgCtx("VIEWER"));
    workspacesServiceMock.resolveWorkspaceContext.mockResolvedValueOnce({
      workspace: wsPayload,
      effectiveRoleKey: "VIEWER",
      permissions: [...SYSTEM_ROLES.VIEWER.permissions],
    });
    await request(app.getHttpServer())
      .get("/api/workspaces/current/activation-status")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", wsId)
      .expect(200);

    // VIEWER cannot invoke quick-issue-self (403)
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeOrgCtx("VIEWER"));
    workspacesServiceMock.resolveWorkspaceContext.mockResolvedValueOnce({
      workspace: wsPayload,
      effectiveRoleKey: "VIEWER",
      permissions: [...SYSTEM_ROLES.VIEWER.permissions],
    });
    await request(app.getHttpServer())
      .post("/api/workspaces/current/activation/quick-issue-self")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", wsId)
      .expect(403);

    // MEMBER can invoke quick-issue-self (201)
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeOrgCtx("MEMBER"));
    workspacesServiceMock.resolveWorkspaceContext.mockResolvedValueOnce({
      workspace: wsPayload,
      effectiveRoleKey: "MEMBER",
      permissions: [...SYSTEM_ROLES.MEMBER.permissions],
    });
    await request(app.getHttpServer())
      .post("/api/workspaces/current/activation/quick-issue-self")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .set("x-credify-workspace", wsId)
      .expect(201);
  });
});
