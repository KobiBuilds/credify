import {
  BadRequestException,
  Injectable,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ENVELOPE_PREFIX, isValidEncryptionEnvelope } from "./encryption-provider.interface.js";
import { EncryptionProviderManager } from "./encryption-provider.manager.js";

@Injectable()
export class EncryptionService implements OnModuleInit {
  constructor(private readonly providerManager: EncryptionProviderManager) {}

  async onModuleInit(): Promise<void> {
    await this.verifyHealth();
  }

  async verifyHealth(): Promise<void> {
    await this.providerManager.getActiveProvider().verifyHealth();
  }

  isReadOnly(): boolean {
    return process.env.ENCRYPTION_READ_ONLY?.trim() === "true";
  }

  isEncrypted(value: string): boolean {
    return isValidEncryptionEnvelope(value);
  }

  async encrypt(plaintext: string, aad?: string): Promise<string> {
    if (this.isReadOnly()) {
      throw new ServiceUnavailableException(
        "Encryption service is currently in read-only maintenance mode.",
      );
    }

    if (typeof plaintext !== "string") {
      throw new BadRequestException("Plaintext value must be a string.");
    }

    if (plaintext.startsWith(ENVELOPE_PREFIX)) {
      throw new BadRequestException("Value is already encrypted with an envelope prefix.");
    }

    return this.providerManager.getActiveProvider().encrypt(plaintext, aad);
  }

  async decrypt(ciphertext: string, aad?: string): Promise<string> {
    if (!this.isEncrypted(ciphertext)) {
      throw new BadRequestException("Invalid encrypted envelope format.");
    }

    return this.providerManager.getActiveProvider().decrypt(ciphertext, aad);
  }
}
