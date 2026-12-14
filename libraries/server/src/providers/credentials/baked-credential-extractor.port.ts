export const BAKED_CREDENTIAL_EXTRACTOR_PORT = Symbol("BAKED_CREDENTIAL_EXTRACTOR_PORT");

export interface BakedCredentialExtractorPort {
  extractFromBuffer(
    buffer: Buffer,
    contentType?: string,
  ): Promise<{ format: "png" | "svg" | "pdf"; payload: Record<string, unknown> | string }>;
}
