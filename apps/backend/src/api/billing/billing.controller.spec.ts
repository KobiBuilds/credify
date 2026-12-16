import "reflect-metadata";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Test } from "@nestjs/testing";
import { ForbiddenException, INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import {
  BillingService,
  JwtTokenService,
  OrganizationsService,
  SYSTEM_ROLES,
  UserRepository,
} from "@credify/server";
import { BillingController } from "./billing.controller.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";

describe("BillingController (Tenant Isolation & RBAC)", () => {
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
  let authToken: string;
  let orgsServiceMock: { getOrganizationContext: ReturnType<typeof vi.fn> };
  let billingServiceMock: {
    getBillingSummary: ReturnType<typeof vi.fn>;
    createCheckoutSession: ReturnType<typeof vi.fn>;
    createPortalSession: ReturnType<typeof vi.fn>;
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
    const jwtService = new JwtTokenService();
    authToken = await jwtService.signAccessToken({ id: user.id, email: user.email });

    orgsServiceMock = { getOrganizationContext: vi.fn() };
    billingServiceMock = {
      getBillingSummary: vi.fn(),
      createCheckoutSession: vi.fn(),
      createPortalSession: vi.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [BillingController],
      providers: [
        JwtAuthGuard,
        OrgContextGuard,
        OrgRolesGuard,
        { provide: JwtTokenService, useValue: jwtService },
        { provide: UserRepository, useValue: { findPublicById: vi.fn().mockResolvedValue(user) } },
        { provide: OrganizationsService, useValue: orgsServiceMock },
        { provide: BillingService, useValue: billingServiceMock },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it("enforces x-credify-org and rejects MEMBER/VIEWER with 403 while allowing OWNER/ADMIN (AC-8)", async () => {
    // Missing org header -> 400
    await request(app.getHttpServer())
      .get("/api/orgs/current/billing")
      .set("Authorization", `Bearer ${authToken}`)
      .expect(400);

    // Non-member -> 403
    orgsServiceMock.getOrganizationContext.mockRejectedValueOnce(
      new ForbiddenException("Not a member"),
    );
    await request(app.getHttpServer())
      .get("/api/orgs/current/billing")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(403);

    // MEMBER / VIEWER -> 403 on read & manage
    orgsServiceMock.getOrganizationContext.mockResolvedValue(makeOrgCtx("MEMBER"));
    await request(app.getHttpServer())
      .get("/api/orgs/current/billing")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(403);

    orgsServiceMock.getOrganizationContext.mockResolvedValue(makeOrgCtx("VIEWER"));
    await request(app.getHttpServer())
      .post("/api/orgs/current/billing/checkout")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .send({ planTier: "STARTER" })
      .expect(403);

    // ADMIN -> 200 & 201
    orgsServiceMock.getOrganizationContext.mockResolvedValue(makeOrgCtx("ADMIN"));
    billingServiceMock.getBillingSummary.mockResolvedValueOnce({
      billingEnabled: false,
      mode: "self-hosted",
      planTier: "FREE",
      extraCredits: 0,
      hasBillingCustomer: false,
      hasActiveSubscription: false,
      billingPeriodStart: null,
      billingPeriodEnd: null,
      limits: { credentials: null, workspaces: null, members: null, templates: null },
      usage: { credentials: 0, workspaces: 1, members: 1, templates: 0 },
      availablePlans: [],
    });

    const summaryRes = await request(app.getHttpServer())
      .get("/api/orgs/current/billing")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .expect(200);
    expect(summaryRes.body.mode).toBe("self-hosted");

    billingServiceMock.createCheckoutSession.mockResolvedValueOnce({
      sessionId: "cs_1",
      checkoutUrl: "https://checkout.stripe.com/cs_1",
    });
    await request(app.getHttpServer())
      .post("/api/orgs/current/billing/checkout")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .send({ planTier: "STARTER", successPath: "/ok" })
      .expect(201);
    expect(billingServiceMock.createCheckoutSession).toHaveBeenCalledWith(orgId, {
      planTier: "STARTER",
      successPath: "/ok",
    });
  });

  it("validates DTO fields strictly on checkout and portal endpoints (AC-8)", async () => {
    orgsServiceMock.getOrganizationContext.mockResolvedValue(makeOrgCtx("OWNER"));

    await request(app.getHttpServer())
      .post("/api/orgs/current/billing/checkout")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .send({ planTier: "FREE" })
      .expect(400);

    billingServiceMock.createPortalSession.mockResolvedValueOnce({
      portalUrl: "https://billing.stripe.com/session/1",
    });
    await request(app.getHttpServer())
      .post("/api/orgs/current/billing/portal")
      .set("Authorization", `Bearer ${authToken}`)
      .set("x-credify-org", orgId)
      .send({ returnPath: "/billing" })
      .expect(201);
  });
});
