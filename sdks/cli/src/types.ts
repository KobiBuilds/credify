export type MigrationSource = "badgr" | "certifier" | "credly";

export interface NormalizedMigrationAssertion {
  externalId: string;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
  issuedAt: string;
  expiresAt?: string;
  revokedAt?: string;
  revocationReason?: string;
  legacyUrlOrPath: string;
  customFields?: Record<string, string | number | boolean>;
  evidence?: Array<{ id?: string; name?: string; narrative?: string }>;
}

export interface MigrationInvalidRow {
  sourceRef: string;
  reason: string;
}

export interface MigrationParseResult {
  source: MigrationSource;
  assertions: NormalizedMigrationAssertion[];
  unresolvedHashedRecipients: Array<{ externalId: string; identityHash: string }>;
  invalidRows: MigrationInvalidRow[];
}

export interface RedirectEntry {
  externalId: string;
  legacyUrlOrPath: string;
  portalUrl: string;
  credentialId: string;
  status: string;
}

export interface MigrationStateFile {
  version: 1;
  source: MigrationSource;
  updatedAt: string;
  completed: Record<
    string,
    {
      credentialId: string;
      portalUrl: string;
      status: string;
      legacyUrlOrPath: string;
    }
  >;
}
