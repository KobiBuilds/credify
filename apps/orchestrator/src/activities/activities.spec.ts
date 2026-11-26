import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "vitest";
import {
  BillingService,
  EmailProviderManager,
  RoleRepository,
  StorageProviderManager,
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

    const moduleRef = await Test.createTestingModule({
      providers: [
        MainQueueActivities,
        RenderQueueActivities,
        EmailQueueActivities,
        WebhookQueueActivities,
        { provide: RoleRepository, useValue: { listSystemRoles } },
        {
          provide: StorageProviderManager,
          useValue: { getActiveProvider: () => ({ id: "local" }) },
        },
        {
          provide: EmailProviderManager,
          useValue: { getActiveProvider: () => ({ id: "console" }) },
        },
        { provide: BillingService, useValue: { isBillingEnabled: () => false } },
      ],
    }).compile();

    const mainActs = moduleRef.get(MainQueueActivities);
    const renderActs = moduleRef.get(RenderQueueActivities);
    const emailActs = moduleRef.get(EmailQueueActivities);
    const webhookActs = moduleRef.get(WebhookQueueActivities);

    const boundMain = mainActs.probeMainQueue.bind(mainActs);
    const boundRender = renderActs.probeRenderQueue.bind(renderActs);
    const boundEmail = emailActs.probeEmailQueue.bind(emailActs);
    const boundWebhooks = webhookActs.probeWebhooksQueue.bind(webhookActs);

    const [mainRes, renderRes, emailRes, webhooksRes] = await Promise.all([
      boundMain(),
      boundRender(),
      boundEmail(),
      boundWebhooks(),
    ]);

    expect(listSystemRoles).toHaveBeenCalledTimes(1);
    expect(mainRes).toMatchObject({ queue: "main", ok: true, systemRoleCount: 4 });
    expect(renderRes).toMatchObject({ queue: "render", ok: true, storageProvider: "local" });
    expect(emailRes).toMatchObject({ queue: "email", ok: true, emailProvider: "console" });
    expect(webhooksRes).toMatchObject({ queue: "webhooks", ok: true, billingEnabled: false });

    await moduleRef.close();
  });
});
