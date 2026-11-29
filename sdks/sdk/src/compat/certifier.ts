import {
  CredifyClient,
  type CredifyClientOptions,
  type CredentialTemplate,
  type IssuedCredential,
  type PaginatedCredentials,
} from "../client.js";

export interface CertifierCompatClientOptions extends CredifyClientOptions {
  defaultTemplateId?: string;
}

export interface CertifierRecipientInput {
  name: string;
  email: string;
}

export interface CertifierCreateCredentialInput {
  recipient: CertifierRecipientInput;
  templateId?: string;
  designId?: string;
  groupId?: string;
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
}

export class CertifierCompatClient {
  public readonly client: CredifyClient;
  private readonly defaultTemplateId?: string;

  public readonly credentials: {
    create: (input: CertifierCreateCredentialInput) => Promise<IssuedCredential>;
    createAndIssue: (input: CertifierCreateCredentialInput) => Promise<IssuedCredential>;
    retrieve: (id: string) => Promise<IssuedCredential>;
    list: (query?: CertifierListCredentialsInput) => Promise<PaginatedCredentials>;
    revoke: (id: string, reason?: string) => Promise<IssuedCredential>;
  };

  public readonly designs: {
    list: () => Promise<{ items: CredentialTemplate[] }>;
    retrieve: (id: string) => Promise<CredentialTemplate>;
  };

  constructor(options: CertifierCompatClientOptions) {
    this.client = new CredifyClient(options);
    this.defaultTemplateId = options.defaultTemplateId;

    const mapAndIssue = (input: CertifierCreateCredentialInput, sendRecipientEmail: boolean) => {
      const resolvedTemplateId =
        input.templateId ?? input.designId ?? input.groupId ?? this.defaultTemplateId;

      return this.client.credentials.issue(
        {
          recipientName: input.recipient.name,
          recipientEmail: input.recipient.email,
          ...(resolvedTemplateId ? { templateId: resolvedTemplateId } : {}),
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
      list: (query) => this.client.credentials.list(query),
      revoke: (id, reason = "Revoked via CertifierCompatClient") =>
        this.client.credentials.revoke(id, { reason }),
    };

    this.designs = {
      list: () => this.client.templates.list(),
      retrieve: (id) => this.client.templates.get(id),
    };
  }
}
