import type { Prisma } from "../../database/generated/prisma/client.js";

export const KEY_LIFECYCLE_PORT = Symbol("KEY_LIFECYCLE_PORT");

export interface KeyLifecyclePort {
  onSigningKeyChanged(tx: Prisma.TransactionClient, organizationId: string): Promise<void>;
}
