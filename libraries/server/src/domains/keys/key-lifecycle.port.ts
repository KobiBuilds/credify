import type { Prisma } from "../../database/generated/prisma/client.js";

export const KEY_LIFECYCLE_PORT = Symbol("KEY_LIFECYCLE_PORT");

export interface KeyLifecyclePort {
  /**
   * Fast transactional cache invalidation executed inside SigningKeyService's DB transaction
   * (zero KMS RPCs or RDFC-1.0 signing inside DB transactions).
   */
  onSigningKeyChanged(tx: Prisma.TransactionClient, organizationId: string): Promise<void>;

  /**
   * Optional post-commit best-effort pre-warm executed outside DB transactions using a single
   * preloaded platform signing key.
   */
  prewarmStatusListCaches?(organizationId: string): Promise<void>;
}
