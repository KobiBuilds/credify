export const CREDENTIAL_ASSET_LIFECYCLE_PORT = Symbol("CREDENTIAL_ASSET_LIFECYCLE_PORT");

export interface CredentialAssetLifecyclePort {
  onCredentialPatched(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
  }): Promise<void>;
  onCredentialRevoked(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    reason: string;
  }): Promise<void>;
}
