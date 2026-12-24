import type { ReRenderDesignSource } from "@credify/helpers";

export const CREDENTIAL_ASSET_LIFECYCLE_PORT = Symbol("CREDENTIAL_ASSET_LIFECYCLE_PORT");

export interface CredentialAssetLifecyclePort {
  onCredentialPatched(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
    designSource?: ReRenderDesignSource;
  }): Promise<void>;
  onCredentialRevoked(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    reason: string;
  }): Promise<void>;
  onCredentialSuspended?(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    reason?: string | null;
  }): Promise<void>;
  onCredentialReinstated?(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
  }): Promise<void>;
  requestManualReRender?(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
    isTest: boolean;
    achievementName: string;
    designSource: ReRenderDesignSource;
    actorUserId?: string | null;
  }): Promise<{ jobId: string; temporalWorkflowId: string }>;
}
