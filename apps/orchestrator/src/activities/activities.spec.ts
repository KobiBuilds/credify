import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import {
  B2bCredentialsService,
  BillingService,
  CredentialArtifactService,
  EmailProviderManager,
  MaintenanceCleanupService,
  OrganizationSuspendedError,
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

  it("translates OrganizationSuspendedError into non-retryable ApplicationFailure across all four queues (F035 AC-7)", async () => {
    const suspendedErr = new OrganizationSuspendedError("org_susp_1");
    const moduleRef = await Test.createTestingModule({
      providers: [
        MainQueueActivities,
        RenderQueueActivities,
        EmailQueueActivities,
        WebhookQueueActivities,
        { provide: RoleRepository, useValue: { listSystemRoles: vi.fn() } },
        {
          provide: B2bCredentialsService,
          useValue: {
            signSingleBatchItem: vi.fn().mockRejectedValue(suspendedErr),
            sendCredentialEmail: vi.fn().mockRejectedValue(suspendedErr),
          },
        },
        { provide: MaintenanceCleanupService, useValue: { runCleanup: vi.fn() } },
        {
          provide: StorageProviderManager,
          useValue: { getActiveProvider: () => ({ id: "local" }) },
        },
        {
          provide: CredentialArtifactService,
          useValue: { renderAndBakeAndStore: vi.fn().mockRejectedValue(suspendedErr) },
        },
        {
          provide: EmailProviderManager,
          useValue: { getActiveProvider: () => ({ id: "console" }) },
        },
        { provide: BillingService, useValue: { isBillingEnabled: () => false } },
        {
          provide: WebhooksService,
          useValue: {
            enqueueDeliveriesForEvent: vi.fn().mockRejectedValue(suspendedErr),
            deliverAttempt: vi.fn().mockRejectedValue(suspendedErr),
          },
        },
      ],
    }).compile();

    const mainActs = moduleRef.get(MainQueueActivities);
    const renderActs = moduleRef.get(RenderQueueActivities);
    const emailActs = moduleRef.get(EmailQueueActivities);
    const webhookActs = moduleRef.get(WebhookQueueActivities);

    const invocations: Array<() => Promise<unknown>> = [
      () =>
        mainActs.signSingleBatchItemV1({
          organizationId: "org_susp_1",
          workspaceId: "ws_1",
          batchId: "bat_1",
          isTest: false,
          item: {
            index: 0,
            recipientName: "Ada",
            recipientEmail: "ada@example.edu",
            achievementName: "Engineering Honor",
            achievementDescription: "Completed engineering capstone.",
            sendRecipientEmail: true,
          },
        }),
      () =>
        renderActs.renderAndBakeCredentialV1({
          credentialId: "crd_1",
          organizationId: "org_susp_1",
          workspaceId: "ws_1",
          revision: 1,
        }),
      () =>
        emailActs.sendCredentialEmailV1({
          organizationId: "org_susp_1",
          workspaceId: "ws_1",
          credentialId: "crd_1",
        }),
      () =>
        webhookActs.enqueueWebhookDeliveriesV1({
          organizationId: "org_susp_1",
          workspaceId: "ws_1",
          eventType: "credential.issued",
          isTest: false,
          payload: {},
        }),
      () =>
        webhookActs.deliverWebhookAttemptV1({
          deliveryId: "whd_1",
          attemptNumber: 1,
          nextAttemptDelayMs: null,
        }),
    ];

    for (const invoke of invocations) {
      let caught: unknown;
      try {
        await invoke();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApplicationFailure);
      const failure = caught as ApplicationFailure;
      expect(failure.type).toBe("ORGANIZATION_SUSPENDED");
      expect(failure.nonRetryable).toBe(true);
    }

    await moduleRef.close();
  });
});
