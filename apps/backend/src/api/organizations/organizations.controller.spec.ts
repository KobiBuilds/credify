import "reflect-metadata";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Test } from "@nestjs/testing";
import { ForbiddenException, INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import {
  BillingService,
  EndorsementsService,
  JwtTokenService,
  OrganizationsService,
  OrgInvitesService,
  PlanLimitExceededException,
  RateLimiterService,
  SYSTEM_ROLES,
  UserRepository,
} from "@credify/server";
import { OrganizationsController } from "./organizations.controller.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";

describe("OrganizationsController (Tenant Headers & RBAC)", () => {
  const jwtSecret = randomBytes(32).toString("hex");
  const orgId = "22222222-2222-4222-8222-222222222222";
  const userId = "11111111-1111-4111-8111-111111111111";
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
  let rateLimiter: RateLimiterService;
  let authToken: string;
  let orgsServiceMock: {
    listUserOrganizations: ReturnType<typeof vi.fn>;
    createOrganization: ReturnType<typeof vi.fn>;
    getOrganizationContext: ReturnType<typeof vi.fn>;
    updateOrganization: ReturnType<typeof vi.fn>;
    softDeleteOrganization: ReturnType<typeof vi.fn>;
    listMembers: ReturnType<typeof vi.fn>;
    updateMemberRole: ReturnType<typeof vi.fn>;
    removeMember: ReturnType<typeof vi.fn>;
  };
  let invitesServiceMock: {
    listPendingInvites: ReturnType<typeof vi.fn>;
    createInvite: ReturnType<typeof vi.fn>;
    revokeInvite: ReturnType<typeof vi.fn>;
    inspectInvite: ReturnType<typeof vi.fn>;
    acceptInvite: ReturnType<typeof vi.fn>;
  };
  let userRepoMock: { findPublicById: ReturnType<typeof vi.fn> };
  let billingServiceMock: {
    isBillingEnabled: ReturnType<typeof vi.fn>;
    assertPlanLimit: ReturnType<typeof vi.fn>;
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = jwtSecret;
    jwtService = new JwtTokenService();
    rateLimiter = new RateLimiterService();
    authToken = await jwtService.signAccessToken({ id: user.id, email: user.email });
    billingServiceMock = {
      isBillingEnabled: vi.fn().mockReturnValue(false),
      assertPlanLimit: vi.fn().mockResolvedValue(undefined),
    };

    orgsServiceMock = {
      listUserOrganizations: vi.fn(),
      createOrganization: vi.fn(),
      getOrganizationContext: vi.fn(),
      updateOrganization: vi.fn(),
      softDeleteOrganization: vi.fn(),
      listMembers: vi.fn(),
      updateMemberRole: vi.fn(),
      removeMember: vi.fn(),
    };
    invitesServiceMock = {
      listPendingInvites: vi.fn(),
      createInvite: vi.fn(),
      revokeInvite: vi.fn(),
      inspectInvite: vi.fn(),
      acceptInvite: vi.fn(),
    };
    userRepoMock = { findPublicById: vi.fn().mockResolvedValue(user) };

    const moduleRef = await Test.createTestingModule({
      controllers: [OrganizationsController],
      providers: [
        JwtAuthGuard,
        OrgContextGuard,
        OrgRolesGuard,
        AuthRateLimitGuard,
        PlanGateGuard,
        { provide: OrganizationsService, useValue: orgsServiceMock },
        { provide: OrgInvitesService, useValue: invitesServiceMock },
        { provide: EndorsementsService, useValue: {} },
        { provide: BillingService, useValue: billingServiceMock },
        { provide: JwtTokenService, useValue: jwtService },
        { provide: UserRepository, useValue: userRepoMock },
        { provide: RateLimiterService, useValue: rateLimiter },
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
    rateLimiter.resetMemoryBuckets();
  });

  afterAll(async () => {
    await rateLimiter.onModuleDestroy();
    await app.close();
  });

  it("returns 400 when x-credify-org is missing or invalid UUID, and 403 on cross-org access (AC-5)", async () => {
    await request(app.getHttpServer())
      .get("/api/orgs/current")
      .set("Authorization", `Bearer ${authToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .get("/api/orgs/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", "not-a-uuid")
      .expect(400);

    orgsServiceMock.getOrganizationContext.mockRejectedValueOnce(new ForbiddenException("Denied"));
    await request(app.getHttpServer())
      .get("/api/orgs/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(403);
  });

  it("enforces RBAC on org mutations and org:members:read permission (AC-5)", async () => {
    const makeCtx = (roleKey: keyof typeof SYSTEM_ROLES) => ({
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

    // VIEWER does not have org:members:read -> 403
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeCtx("VIEWER"));
    await request(app.getHttpServer())
      .get("/api/orgs/current/members")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(403);

    // MEMBER has org:members:read -> 200
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeCtx("MEMBER"));
    orgsServiceMock.listMembers.mockResolvedValueOnce([]);
    await request(app.getHttpServer())
      .get("/api/orgs/current/members")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(200);

    // ADMIN cannot DELETE /api/orgs/current (OWNER only) -> 403
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeCtx("ADMIN"));
    await request(app.getHttpServer())
      .delete("/api/orgs/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(403);

    // OWNER can DELETE /api/orgs/current -> 200
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce(makeCtx("OWNER"));
    orgsServiceMock.softDeleteOrganization.mockResolvedValueOnce({ deleted: true });
    await request(app.getHttpServer())
      .delete("/api/orgs/current")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(200);
  });

  it("supports public body-only POST /api/orgs/invites/inspect and authenticated accept (AC-6)", async () => {
    invitesServiceMock.inspectInvite.mockResolvedValueOnce({
      organizationName: "Acme",
      roleKey: "MEMBER",
      invitedEmail: "alice@example.com",
      expiresAt: now,
    });

    const inspectRes = await request(app.getHttpServer())
      .post("/api/orgs/invites/inspect")
      .send({ token: "secret-invite-token" })
      .expect(200);

    expect(inspectRes.body.organizationName).toBe("Acme");

    invitesServiceMock.acceptInvite.mockResolvedValueOnce({
      organizationId: orgId,
      roleKey: "MEMBER",
    });

    const acceptRes = await request(app.getHttpServer())
      .post("/api/orgs/invites/accept")
      .set("Authorization", `Bearer ${authToken}`)
      .send({ token: "secret-invite-token" })
      .expect(200);

    expect(acceptRes.body).toEqual({ organizationId: orgId, roleKey: "MEMBER" });
  });

  it("enforces PlanGateGuard on POST /api/orgs/current/invites and returns 402 when member limit is reached", async () => {
    orgsServiceMock.getOrganizationContext.mockResolvedValueOnce({
      organization: {
        id: orgId,
        name: "Acme",
        slug: "acme",
        logoUrl: null,
        createdAt: now,
        updatedAt: now,
      },
      role: {
        id: "role-OWNER",
        key: "OWNER",
        displayName: SYSTEM_ROLES.OWNER.displayName,
        description: null,
        permissions: [...SYSTEM_ROLES.OWNER.permissions],
        isSystem: true,
      },
      permissions: [...SYSTEM_ROLES.OWNER.permissions],
    });
    billingServiceMock.isBillingEnabled.mockReturnValueOnce(true);
    billingServiceMock.assertPlanLimit.mockRejectedValueOnce(
      new PlanLimitExceededException({
        metric: "members",
        planTier: "FREE",
        currentUsage: 5,
        requestedDelta: 1,
        effectiveLimit: 5,
      }),
    );

    const res = await request(app.getHttpServer())
      .post("/api/orgs/current/invites")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .send({ email: "sixth@example.com", roleKey: "MEMBER" })
      .expect(402);

    expect(res.body.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(res.body.metric).toBe("members");
  });
});
