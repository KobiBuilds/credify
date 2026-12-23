import "reflect-metadata";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthService,
  B2bCredentialsService,
  IssuedCredentialRepository,
  OrganizationsService,
  PrismaService,
  RolesService,
  TemporalClientService,
  WebhooksService,
} from "@credify/server";
import { AppModule } from "../../src/app.module.js";
import { TemporalWorkerService } from "../../src/temporal-worker.service.js";

describe("F008 Temporal Issuance, Re-Render, Batch & Signed Webhook Workflows Live E2E", () => {
  let app: INestApplication;
  let workerService: TemporalWorkerService;
  let temporalClient: TemporalClientService;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let authService: AuthService;
  let orgsService: OrganizationsService;
  let b2bService: B2bCredentialsService;
  let webhooksService: WebhooksService;
  let issuedCredRepo: IssuedCredentialRepository;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();

    workerService = app.get(TemporalWorkerService);
    temporalClient = app.get(TemporalClientService);
    prisma = app.get(PrismaService);
    rolesService = app.get(RolesService);
    authService = app.get(AuthService);
    orgsService = app.get(OrganizationsService);
    b2bService = app.get(B2bCredentialsService);
    webhooksService = app.get(WebhooksService);
    issuedCredRepo = app.get(IssuedCredentialRepository);

    await rolesService.ensureSystemRoles();

    // Wait for all 4 Temporal workers (main, render, email, webhooks) to reach RUNNING
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (workerService.getHealthSnapshot().status === "ok") {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(workerService.getHealthSnapshot().status).toBe("ok");
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it("executes issueCredentialWorkflowV2 and issueBatchWorkflowV5 end-to-end across render, email, and signed webhook queues", async () => {
    const received: Array<{ event: string; sig: string; body: string }> = [];
    const receiver = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({
          event: String(req.headers["x-credify-event"] ?? ""),
          sig: String(req.headers["x-credify-signature"] ?? ""),
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const port = (receiver.address() as AddressInfo).port;

    try {
      const suffix = Date.now().toString(36);
      const reg = await authService.register(
        {
          email: `orch-m1-${suffix}@example.org`,
          name: "Orchestrator Owner",
          password: "Password123!",
        },
        {},
      );
      const orgCreated = await orgsService.createOrganization(reg.user.id, {
        name: `Temporal Academy ${suffix}`,
        slug: `temporal-acad-${suffix}`,
      });
      const orgId = orgCreated.organization.id;
      const workspaceId = orgCreated.defaultWorkspace.id;

      // Register local webhook receiver subscribed to issued + batch.completed
      const hook = await webhooksService.createEndpoint(orgId, workspaceId, {
        url: `http://127.0.0.1:${port}/events`,
        events: ["credential.issued", "credential.rendered", "batch.completed"],
      });

      // 1. Issue single credential via B2bCredentialsService -> dispatches issueCredentialWorkflowV2
      const issued = await b2bService.issueCredentialV1(orgId, workspaceId, {
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.org",
        achievementName: "Compiler Architecture",
        achievementDescription: "Designed durable workflow pipelines.",
      });
      expect(issued.temporalWorkflowId).toBeTruthy();

      const client = await temporalClient.getClient();
      const singleHandle = client.workflow.getHandle(issued.temporalWorkflowId!);
      const singleResult = (await singleHandle.result()) as {
        credentialId: string;
        emailSent: boolean;
        webhookDeliveryCount: number;
      };
      expect(singleResult.credentialId).toBe(issued.id);
      expect(singleResult.emailSent).toBe(true);
      expect(singleResult.webhookDeliveryCount).toBe(2);

      // Verify all 4 baked/OG storage keys persisted on IssuedCredential
      const reloaded = await issuedCredRepo.findIssuerByIdInWorkspace(
        orgId,
        workspaceId,
        issued.id,
      );
      expect(reloaded?.certificatePdfKey).toBeTruthy();
      expect(reloaded?.certificatePngKey).toBeTruthy();
      expect(reloaded?.certificateSvgKey).toBeTruthy();
      expect(reloaded?.ogImageKey).toBeTruthy();

      // Wait briefly for asynchronously started deliverWebhookWorkflowV1 child to deliver credential.issued
      const waitForEvent = async (eventName: string, timeoutMs = 15_000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const found = received.find((r) => r.event === eventName);
          if (found) return found;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        return undefined;
      };

      // Verify HMAC signature of received credential.issued webhook
      const issuedEvent = await waitForEvent("credential.issued");
      expect(issuedEvent).toBeDefined();
      const sigMatch = issuedEvent!.sig.match(/^t=(\d+),v1=([a-f0-9]+)$/);
      expect(sigMatch).not.toBeNull();
      const expectedMac = createHmac("sha256", hook.secret)
        .update(`${sigMatch![1]}.${issuedEvent!.body}`, "utf8")
        .digest("hex");
      expect(sigMatch![2]).toBe(expectedMac);

      // 2. Enqueue 2-item sandbox batch -> issueBatchWorkflowV5 completes with status COMPLETED
      const batchResp = await b2bService.issueBatchV1(orgId, workspaceId, reg.user.id, {
        isTest: true,
        items: [
          {
            recipientName: "Batch User 1",
            recipientEmail: "b1@example.org",
            achievementName: "Batch Cert",
            achievementDescription: "Item 1",
          },
          {
            recipientName: "Batch User 2",
            recipientEmail: "b2@example.org",
            achievementName: "Batch Cert",
            achievementDescription: "Item 2",
          },
        ],
      });

      const batchHandle = client.workflow.getHandle(`issue-batch-v5:${batchResp.batchId}`);
      const batchOutcome = (await batchHandle.result()) as {
        status: string;
        processedCount: number;
        failedCount: number;
      };
      expect(batchOutcome.status).toBe("COMPLETED");
      expect(batchOutcome.processedCount).toBe(2);
      expect(batchOutcome.failedCount).toBe(0);

      const batchRow = await prisma.issuanceBatch.findUnique({
        where: { id: batchResp.batchId },
      });
      expect(batchRow?.status).toBe("COMPLETED");
      expect(batchRow?.processedCount).toBe(2);
      expect(await waitForEvent("batch.completed")).toBeDefined();

      // 3. F010/F022/F030: Enqueue prepared batch via enqueuePreparedBatchV2 -> issueBatchWorkflowV5 completes with recordBatchProgressV1
      const v2Batch = await b2bService.enqueuePreparedBatchV2({
        organizationId: orgId,
        workspaceId,
        createdByUserId: reg.user.id,
        achievementId: null,
        sourceFileName: "live-v2.csv",
        isTest: true,
        items: [
          {
            index: 0,
            recipientName: "V2 Learner One",
            recipientEmail: "v2-1@example.org",
            achievementName: "V2 Course",
            achievementDescription: "Completed V2 cohort.",
            sendRecipientEmail: true,
          },
          {
            index: 1,
            recipientName: "V2 Learner Two",
            recipientEmail: "v2-2@example.org",
            achievementName: "V2 Course",
            achievementDescription: "Completed V2 cohort.",
            sendRecipientEmail: true,
          },
          {
            index: 2,
            recipientName: "V2 Learner Three",
            recipientEmail: "v2-3@example.org",
            achievementName: "V2 Course",
            achievementDescription: "Completed V2 cohort.",
            sendRecipientEmail: true,
          },
        ],
      });
      expect(v2Batch.status).toBe("QUEUED");
      expect(v2Batch.totalCount).toBe(3);

      const v2Handle = client.workflow.getHandle(`issue-batch-v5:${v2Batch.batchId}`);
      const v2Outcome = (await v2Handle.result()) as {
        status: string;
        processedCount: number;
        failedCount: number;
        totalCount: number;
      };
      expect(v2Outcome.status).toBe("COMPLETED");
      expect(v2Outcome.processedCount).toBe(3);
      expect(v2Outcome.failedCount).toBe(0);
      expect(v2Outcome.totalCount).toBe(3);

      const v2Row = await prisma.issuanceBatch.findUnique({
        where: { id: v2Batch.batchId },
      });
      expect(v2Row?.status).toBe("COMPLETED");
      expect(v2Row?.processedCount).toBe(3);
      expect(v2Row?.sourceFileName).toBe("live-v2.csv");
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  }, 60_000);
});
