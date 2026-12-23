import {
  CredifyClient,
  type CredifyClientOptions,
  type DesignTemplate,
  type IssuedCredential,
  type PaginatedCredentials,
} from "../client.js";

export interface CertifierCompatClientOptions extends CredifyClientOptions {
  defaultAchievementId?: string;
  defaultDesignId?: string;
}

export interface CertifierRecipientInput {
  name: string;
  email: string;
}

export interface CertifierCreateCredentialInput {
  recipient: CertifierRecipientInput;
  groupId?: string;
  designId?: string;
  achievementName?: string;
  achievementDescription?: string;
  expiryDate?: string;
  customAttributes?: Record<string, string | number | boolean>;
  idempotencyKey?: string;
}

export interface CertifierListCredentialsInput {
  limit?: number;
  page?: number;
  q?: string;
  groupId?: string;
}

export class CertifierCompatClient {
  public readonly client: CredifyClient;
  private readonly defaultAchievementId?: string;
  private readonly defaultDesignId?: string;

  public readonly credentials: {
    create: (input: CertifierCreateCredentialInput) => Promise<IssuedCredential>;
    createAndIssue: (input: CertifierCreateCredentialInput) => Promise<IssuedCredential>;
    retrieve: (id: string) => Promise<IssuedCredential>;
    list: (query?: CertifierListCredentialsInput) => Promise<PaginatedCredentials>;
    revoke: (id: string, reason?: string) => Promise<IssuedCredential>;
  };

  public readonly designs: {
    list: () => Promise<{ items: DesignTemplate[] }>;
    retrieve: (id: string) => Promise<DesignTemplate>;
  };

  constructor(options: CertifierCompatClientOptions) {
    this.client = new CredifyClient(options);
    this.defaultAchievementId = options.defaultAchievementId;
    this.defaultDesignId = options.defaultDesignId;

    const mapAndIssue = (input: CertifierCreateCredentialInput, sendRecipientEmail: boolean) => {
      const resolvedAchievementId = input.groupId ?? this.defaultAchievementId;
      const resolvedCertificateDesignId = !resolvedAchievementId
        ? (input.designId ?? this.defaultDesignId)
        : undefined;

      return this.client.credentials.issue(
        {
          recipientName: input.recipient.name,
          recipientEmail: input.recipient.email,
          ...(resolvedAchievementId ? { achievementId: resolvedAchievementId } : {}),
          ...(resolvedCertificateDesignId
            ? { certificateDesignId: resolvedCertificateDesignId }
            : {}),
          ...(input.achievementName ? { achievementName: input.achievementName } : {}),
          ...(input.achievementDescription
            ? { achievementDescription: input.achievementDescription }
            : {}),
          ...(input.expiryDate ? { expiresAt: input.expiryDate } : {}),
          ...(input.customAttributes ? { customFields: input.customAttributes } : {}),
          sendRecipientEmail,
        },
        { idempotencyKey: input.idempotencyKey },
      );
    };

    this.credentials = {
      create: (input) => mapAndIssue(input, false),
      createAndIssue: (input) => mapAndIssue(input, true),
      retrieve: (id) => this.client.credentials.get(id),
      list: (query) =>
        this.client.credentials.list(
          query
            ? {
                limit: query.limit,
                page: query.page,
                q: query.q,
                ...(query.groupId ? { achievementId: query.groupId } : {}),
              }
            : undefined,
        ),
      revoke: (id, reason = "Revoked via CertifierCompatClient") =>
        this.client.credentials.revoke(id, { reason }),
    };

    this.designs = {
      list: () => this.client.designs.list(),
      retrieve: (id) => this.client.designs.get(id),
    };
  }
}
