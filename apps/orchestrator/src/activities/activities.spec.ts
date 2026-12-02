import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "vitest";
import {
  B2bCredentialsService,
  BillingService,
  CredentialArtifactService,
  EmailProviderManager,
  MaintenanceCleanupService,
  RoleRepository,
  StorageProviderManager,
  WebhooksService,
} from "@credify/server";
import { MainQueueActivities } from "./main-queue.activities.js";
import { RenderQueueActivities } from "./render-queue.activities.js";
import { EmailQueueActivities } from "./email-queue.activities.js";
import { WebhookQueueActivities } from "./webhook-queue.activities.js";

describe("Orchestrator DI Activity Classes", () => {
  it("resolves all four activity providers via NestJS DI and preserves context when bound", async () => {
    const listSystemRoles = vi.fn().mockResolvedValue([
      {
        id: "1",
        key: "OWNER",
        displayName: "Owner",
        description: null,
        permissions: [],
        isSystem: true,
      },
      {
        id: "2",
        key: "ADMIN",
        displayName: "Admin",
        description: null,
        permissions: [],
        isSystem: true,
      },
      {
        id: "3",
        key: "MEMBER",
        displayName: "Member",
        description: null,
        permissions: [],
        isSystem: true,
      },
      {
        id: "4",
        key: "VIEWER",
        displayName: "Viewer",
        description: null,
        permissions: [],
        isSystem: true,
      },
    ]);
    const renderAndBakeAndStore = vi.fn().mockResolvedValue({
      pdfKey: "credentials/org/cred-1/r1/certificate.pdf",
      pngKey: "credentials/org/cred-1/r1/badge.png",
      svgKey: "credentials/org/cred-1/r1/badge.svg",
      ogImageKey: "public/credentials/org/cred-1/r1/og.png",
      warnings: [],
    });

    const moduleRef = await Test.createTestingModule({
      providers: [
        MainQueueActivities,
        RenderQueueActivities,
        EmailQueueActivities,
        WebhookQueueActivities,
        { provide: RoleRepository, useValue: { listSystemRoles } },
        {
          provide: B2bCredentialsService,
          useValue: {
            markBatchProcessing: vi.fn(),
            loadBatchSlice: vi.fn(),
            signSingleBatchItem: vi.fn(),
            finalizeBatch: vi.fn(),
            markBatchCancelled: vi.fn(),
            sendCredentialEmail: vi.fn(),
          },
        },
        {
          provide: MaintenanceCleanupService,
          useValue: { runCleanup: vi.fn() },
        },
        {
          provide: StorageProviderManager,
          useValue: { getActiveProvider: () => ({ id: "local" }) },
        },
        {
          provide: CredentialArtifactService,
          useValue: { renderAndBakeAndStore },
        },
        {
          provide: EmailProviderManager,
          useValue: { getActiveProvider: () => ({ id: "console" }) },
        },
        { provide: BillingService, useValue: { isBillingEnabled: () => false } },
        {
          provide: WebhooksService,
          useValue: {
            enqueueDeliveriesForEvent: vi.fn(),
            deliverAttempt: vi.fn(),
          },
        },
      ],
    }).compile();

    const mainActs = moduleRef.get(MainQueueActivities);
    const renderActs = moduleRef.get(RenderQueueActivities);
    const emailActs = moduleRef.get(EmailQueueActivities);
    const webhookActs = moduleRef.get(WebhookQueueActivities);

    const boundMain = mainActs.probeMainQueue.bind(mainActs);
    const boundRender = renderActs.probeRenderQueue.bind(renderActs);
    const boundRenderAndBake = renderActs.renderAndBakeCredentialV1.bind(renderActs);
    const boundEmail = emailActs.probeEmailQueue.bind(emailActs);
    const boundWebhooks = webhookActs.probeWebhooksQueue.bind(webhookActs);

    const [mainRes, renderRes, renderBakeRes, emailRes, webhooksRes] = await Promise.all([
      boundMain(),
      boundRender(),
      boundRenderAndBake({
        credentialId: "cred-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        revision: 1,
      }),
      boundEmail(),
      boundWebhooks(),
    ]);

    expect(listSystemRoles).toHaveBeenCalledTimes(1);
    expect(renderAndBakeAndStore).toHaveBeenCalledWith({
      credentialId: "cred-1",
      organizationId: "org-1",
      workspaceId: "ws-1",
      revision: 1,
    });
    expect(mainRes).toMatchObject({ queue: "main", ok: true, systemRoleCount: 4 });
    expect(renderRes).toMatchObject({ queue: "render", ok: true, storageProvider: "local" });
    expect(renderBakeRes).toMatchObject({
      pdfKey: "credentials/org/cred-1/r1/certificate.pdf",
    });
    expect(emailRes).toMatchObject({ queue: "email", ok: true, emailProvider: "console" });
    expect(webhooksRes).toMatchObject({ queue: "webhooks", ok: true, billingEnabled: false });

    await moduleRef.close();
  });
});
