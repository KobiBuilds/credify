import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";

/**
 * Explicit public projection for AppleWalletDeviceRegistration (CONSTITUTION.md Law #4).
 * Strictly omits `encryptedPushToken`.
 */
export const APPLE_WALLET_REGISTRATION_PUBLIC_SELECT = {
  id: true,
  credentialId: true,
  deviceLibraryIdentifier: true,
  passTypeIdentifier: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface AppleWalletDeviceRegistrationRecord {
  id: string;
  credentialId: string;
  deviceLibraryIdentifier: string;
  passTypeIdentifier: string;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class AppleWalletRegistrationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async upsertRegistration(input: {
    credentialId: string;
    deviceLibraryIdentifier: string;
    passTypeIdentifier: string;
    encryptedPushToken: string;
  }): Promise<{ created: boolean; registration: AppleWalletDeviceRegistrationRecord }> {
    const uniqueWhere = {
      deviceLibraryIdentifier_passTypeIdentifier_credentialId: {
        deviceLibraryIdentifier: input.deviceLibraryIdentifier,
        passTypeIdentifier: input.passTypeIdentifier,
        credentialId: input.credentialId,
      },
    };

    const existing = await this.prisma.appleWalletDeviceRegistration.findUnique({
      where: uniqueWhere,
      select: APPLE_WALLET_REGISTRATION_PUBLIC_SELECT,
    });

    const registration = await this.prisma.appleWalletDeviceRegistration.upsert({
      where: uniqueWhere,
      create: {
        id: generatePrefixedId("awr"),
        credentialId: input.credentialId,
        deviceLibraryIdentifier: input.deviceLibraryIdentifier,
        passTypeIdentifier: input.passTypeIdentifier,
        encryptedPushToken: input.encryptedPushToken,
      },
      update: {
        encryptedPushToken: input.encryptedPushToken,
      },
      select: APPLE_WALLET_REGISTRATION_PUBLIC_SELECT,
    });

    return {
      created: existing === null,
      registration,
    };
  }

  async deleteRegistration(input: {
    deviceLibraryIdentifier: string;
    passTypeIdentifier: string;
    credentialId: string;
  }): Promise<boolean> {
    const result = await this.prisma.appleWalletDeviceRegistration.deleteMany({
      where: {
        deviceLibraryIdentifier: input.deviceLibraryIdentifier,
        passTypeIdentifier: input.passTypeIdentifier,
        credentialId: input.credentialId,
      },
    });
    return result.count > 0;
  }

  async findUpdatedPassesForDevice(input: {
    deviceLibraryIdentifier: string;
    passTypeIdentifier: string;
    updatedAfter: Date | null;
  }): Promise<Array<{ credentialId: string; updatedAt: Date }>> {
    const rows = await this.prisma.appleWalletDeviceRegistration.findMany({
      where: {
        deviceLibraryIdentifier: input.deviceLibraryIdentifier,
        passTypeIdentifier: input.passTypeIdentifier,
        credential: {
          deletedAt: null,
          erasedAt: null,
          ...(input.updatedAfter ? { updatedAt: { gt: input.updatedAfter } } : {}),
        },
      },
      select: {
        credentialId: true,
        credential: {
          select: {
            updatedAt: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    return rows.map((row) => ({
      credentialId: row.credentialId,
      updatedAt: row.credential.updatedAt,
    }));
  }
}
