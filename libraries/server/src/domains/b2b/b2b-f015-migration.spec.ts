import { BadRequestException, ConflictException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { B2bCredentialsService } from "./b2b-credentials.service.js";
import { CredentialsService } from "../credentials/credentials.service.js";

describe("F015 historical import, externalId dedup & netNewCount batch quota", () => {
  it("rejects revokedAt earlier than issuedAt and rejects future issuedAt beyond 5 minutes", async () => {
    const svc = new CredentialsService(
      {} as never,
      {
        findActiveById: vi.fn().mockResolvedValue({ id: "org-1", name: "Acme", slug: "acme" }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      svc.issueDirectCredentialWithMeta(
        "org-1",
        "ws-1",
        {
          recipientName: "Ada",
          recipientEmail: "ada@acme.edu",
          achievementName: "CS",
          achievementDescription: "Desc",
        },
        {
          issuedAt: "2024-05-01T00:00:00Z",
          revokedAt: "2024-04-01T00:00:00Z",
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await expect(
      svc.issueDirectCredentialWithMeta(
        "org-1",
        "ws-1",
        {
          recipientName: "Ada",
          recipientEmail: "ada@acme.edu",
          achievementName: "CS",
          achievementDescription: "Desc",
        },
        {
          issuedAt: futureIso,
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("bypasses quota reservation when netNewCount === 0 on re-run and rejects duplicate externalId within the same batch", async () => {
    const reserveQuota = vi.fn();
    const putObject = vi.fn().mockResolvedValue(undefined);
    const createBatch = vi.fn().mockResolvedValue({
      id: "batch-1",
      status: "QUEUED",
      totalCount: 2,
      processedCount: 0,
      failedCount: 0,
      isTest: false,
      templateId: null,
      sourceFileName: null,
      createdAt: new Date(),
    });
    const startBatchV5 = vi.fn().mockResolvedValue({ workflowId: "wf-1" });

    const credentialsSvc = new CredentialsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const b2b = new B2bCredentialsService(
      {
        $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {
        findExistingExternalIdsInWorkspace: vi.fn().mockResolvedValue([
          { externalId: "ext-1", isTest: false },
          { externalId: "ext-2", isTest: false },
        ]),
      } as never,
      { create: createBatch, setWorkflowId: vi.fn().mockResolvedValue(undefined) } as never,
      credentialsSvc,
      { reserveCredentialsQuota: reserveQuota } as never,
      {} as never,
      {} as never,
      { upload: putObject } as never,
      {} as never,
      { startIssueBatchWorkflow: startBatchV5 } as never,
    );

    // Duplicate externalId inside one batch -> 400
    await expect(
      b2b.issueBatchV1("org-1", "ws-1", null, {
        isTest: false,
        items: [
          {
            recipientName: "A",
            recipientEmail: "a@acme.edu",
            achievementName: "X",
            achievementDescription: "Y",
            externalId: "dup-1",
          },
          {
            recipientName: "B",
            recipientEmail: "b@acme.edu",
            achievementName: "X",
            achievementDescription: "Y",
            externalId: "dup-1",
          },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // All externalIds already exist -> netNewCount === 0 -> skips quota reservation and starts V5
    const res = await b2b.issueBatchV1("org-1", "ws-1", null, {
      isTest: false,
      items: [
        {
          recipientName: "A",
          recipientEmail: "a@acme.edu",
          achievementName: "X",
          achievementDescription: "Y",
          externalId: "ext-1",
        },
        {
          recipientName: "B",
          recipientEmail: "b@acme.edu",
          achievementName: "X",
          achievementDescription: "Y",
          externalId: "ext-2",
        },
      ],
    });

    expect(typeof res.batchId).toBe("string");
    expect(res.batchId.length).toBeGreaterThan(10);
    expect(reserveQuota).not.toHaveBeenCalled();
    expect(startBatchV5).toHaveBeenCalledTimes(1);

    // Mode mismatch (existing live vs requested test) -> 409 Conflict
    await expect(
      b2b.issueBatchV1("org-1", "ws-1", null, {
        isTest: true,
        items: [
          {
            recipientName: "A",
            recipientEmail: "a@acme.edu",
            achievementName: "X",
            achievementDescription: "Y",
            externalId: "ext-1",
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("forces Powered by Credify attribution in sendCredentialEmail when hideCredifyBranding entitlement is false (F034)", async () => {
    const prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test-jwt-secret-for-send-credential-email-32chars";
    try {
      const sendForOrganization = vi.fn().mockResolvedValue({ messageId: "msg-1" });
      const getEffectiveEntitlements = vi.fn();

      const b2b = new B2bCredentialsService(
        {} as never,
        {
          findPortalProfileById: vi.fn().mockResolvedValue({
            id: "org-1",
            name: "Acme Academy",
            slug: "acme",
            logoUrl: null,
            brandPrimaryColor: "#1d4ed8",
            hideCredifyBranding: true,
            portalFooterText: "Acme Footer",
            portalSupportEmail: null,
          }),
        } as never,
        {} as never,
        {} as never,
        {
          findInternalForClaimEmail: vi.fn().mockResolvedValue({
            id: "crd_1",
            publicCode: "pub_1",
            recipientName: "Ada",
            recipientEmail: "ada@acme.edu",
            achievementId: null,
            achievementName: "Systems Engineering",
            identitySalt: "salt-1",
            isTest: false,
            sendRecipientEmail: true,
            badgePngKey: null,
            certificatePngKey: null,
          }),
        } as never,
        {} as never,
        {} as never,
        { getEffectiveEntitlements } as never,
        { getConfiguredBaseOrigin: () => "https://app.credify.io" } as never,
        {} as never,
        {} as never,
        { sendForOrganization } as never,
        {} as never,
      );

      getEffectiveEntitlements.mockResolvedValueOnce({ hideCredifyBranding: false });
      await b2b.sendCredentialEmail({
        organizationId: "org-1",
        workspaceId: "ws-1",
        credentialId: "crd_1",
      });
      expect(sendForOrganization).toHaveBeenLastCalledWith(
        "org-1",
        expect.objectContaining({
          html: expect.stringContaining("Powered by Credify"),
        }),
        expect.objectContaining({ quotaMode: "async" }),
      );

      getEffectiveEntitlements.mockResolvedValueOnce({ hideCredifyBranding: true });
      await b2b.sendCredentialEmail({
        organizationId: "org-1",
        workspaceId: "ws-1",
        credentialId: "crd_1",
      });
      const secondPayload = sendForOrganization.mock.calls[1]?.[1] as { html: string };
      expect(secondPayload.html).not.toContain("Powered by Credify");
    } finally {
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
    }
  });
});
