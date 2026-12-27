import {
  BadRequestException,
  Injectable,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  hasEncryptionEnvelopePrefix,
  isValidEncryptionEnvelope,
  parseEncryptionEnvelope,
} from "./encryption-provider.interface.js";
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

    if (hasEncryptionEnvelopePrefix(plaintext)) {
      throw new BadRequestException("Value is already encrypted with an envelope prefix.");
    }

    return this.providerManager.getActiveProvider().encrypt(plaintext, aad);
  }

  async decrypt(ciphertext: string, aad?: string): Promise<string> {
    if (!this.isEncrypted(ciphertext)) {
      throw new BadRequestException("Invalid encrypted envelope format.");
    }

    const parsed = parseEncryptionEnvelope(ciphertext);
    const provider =
      parsed.version === 2 && parsed.provider
        ? this.providerManager.getProviderById(parsed.provider)
        : this.providerManager.getActiveProvider();

    return provider.decrypt(ciphertext, aad);
  }
}
