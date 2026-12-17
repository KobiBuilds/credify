import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { WalletPassService } from "./wallet-pass.service.js";

describe("WalletPassService (SEC-L5 GDPR erased credential checks)", () => {
  const passTypeIdentifier = "pass.edu.acme.credential";
  const serialNumber = "11111111-1111-4111-8111-111111111111";

  function makeService(row: Record<string, unknown> | null) {
    const issuedCredentialRepository = {
      findPublicById: vi.fn().mockResolvedValue(row),
    };
    const applePassKitProvider = {
      isConfigured: vi.fn().mockReturnValue(true),
      getConfig: vi.fn().mockReturnValue({ passTypeIdentifier }),
      verifyPassAuthToken: vi.fn().mockReturnValue(true),
      generatePkpassBuffer: vi.fn().mockResolvedValue(Buffer.from("PKPASS")),
    };
    const appleWalletRegistrationRepository = {
      upsertRegistration: vi.fn().mockResolvedValue({ created: true }),
      deleteRegistration: vi.fn().mockResolvedValue(true),
      findUpdatedPassesForDevice: vi.fn().mockResolvedValue([]),
    };
    const encryptionService = {
      encrypt: vi.fn().mockResolvedValue("enc:v1:mock"),
    };

    const service = new WalletPassService(
      issuedCredentialRepository as never,
      { findPortalProfileById: vi.fn() } as never,
      appleWalletRegistrationRepository as never,
      { resolveEffectivePortalHost: vi.fn(), assertHostAccessForCredential: vi.fn() } as never,
      { resolvePortalOrigin: vi.fn(), formatCredentialPortalUrl: vi.fn() } as never,
      applePassKitProvider as never,
      {} as never,
      encryptionService as never,
      { recordShare: vi.fn() } as never,
    );

    return {
      service,
      issuedCredentialRepository,
      appleWalletRegistrationRepository,
      applePassKitProvider,
    };
  }

  it("rejects Apple device registration and pass refresh when credential is GDPR-erased (SEC-L5)", async () => {
    const erasedRow = {
      id: serialNumber,
      organizationId: "org-1",
      isTest: false,
      erasedAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
      status: "REVOKED",
    };

    const {
      service,
      issuedCredentialRepository,
      appleWalletRegistrationRepository,
      applePassKitProvider,
    } = makeService(erasedRow);

    await expect(
      service.registerAppleDevice({
        deviceLibraryIdentifier: "device-1",
        passTypeIdentifier,
        serialNumber,
        authorizationHeader: "ApplePass valid-token",
        pushToken: "push-tok-1",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(issuedCredentialRepository.findPublicById).toHaveBeenCalledWith(serialNumber);
    expect(appleWalletRegistrationRepository.upsertRegistration).not.toHaveBeenCalled();

    await expect(
      service.getLatestApplePass({
        passTypeIdentifier,
        serialNumber,
        authorizationHeader: "ApplePass valid-token",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(issuedCredentialRepository.findPublicById).toHaveBeenCalledTimes(2);
    expect(applePassKitProvider.generatePkpassBuffer).not.toHaveBeenCalled();
  });

  it("returns null from listUpdatedApplePasses when repository returns no non-erased updated passes (SEC-L5)", async () => {
    const { service, appleWalletRegistrationRepository } = makeService(null);
    const result = await service.listUpdatedApplePasses({
      deviceLibraryIdentifier: "device-1",
      passTypeIdentifier,
    });
    expect(result).toBeNull();
    expect(appleWalletRegistrationRepository.findUpdatedPassesForDevice).toHaveBeenCalledWith({
      deviceLibraryIdentifier: "device-1",
      passTypeIdentifier,
      updatedAfter: null,
    });
  });
});
