import {
  CredifyClient,
  type CredifyClientOptions,
  type CursorPaginatedResponse,
  type DesignTemplate,
  type IssuedCredential,
  type PaginatedCredentials,
  type PaginatedDesigns,
} from "../client.js";

const MAX_COMPAT_EMULATED_PAGE = 20;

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
  cursor?: string;
  page?: number;
  q?: string;
  groupId?: string;
}

export interface CertifierListDesignsInput {
  limit?: number;
  cursor?: string;
  page?: number;
  kind?: "CERTIFICATE" | "BADGE";
}

async function fetchWithCompatPageEmulation<T>(
  fetchPage: (cursor?: string) => Promise<CursorPaginatedResponse<T>>,
  opts?: { cursor?: string; page?: number },
): Promise<CursorPaginatedResponse<T>> {
  if (opts?.cursor) {
    return fetchPage(opts.cursor);
  }
  const targetPage = opts?.page;
  if (targetPage === undefined || targetPage === 1) {
    return fetchPage(undefined);
  }
  if (!Number.isInteger(targetPage) || targetPage < 1) {
    throw new Error("CertifierCompatClient page must be a positive integer.");
  }
  if (targetPage > MAX_COMPAT_EMULATED_PAGE) {
    throw new Error(
      `CertifierCompatClient page emulation supports pages 1–${MAX_COMPAT_EMULATED_PAGE}; pass cursor for deeper pagination.`,
    );
  }

  let cursor: string | undefined;
  let current = await fetchPage(undefined);
  for (let currentPage = 1; currentPage < targetPage; currentPage += 1) {
    if (!current.hasMore || !current.nextCursor) {
      return { data: [], nextCursor: null, hasMore: false };
    }
    cursor = current.nextCursor;
    current = await fetchPage(cursor);
  }
  return current;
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
    list: (query?: CertifierListDesignsInput) => Promise<PaginatedDesigns>;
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
        fetchWithCompatPageEmulation(
          (cursor) =>
            this.client.credentials.list({
              ...(query?.limit !== undefined ? { limit: query.limit } : {}),
              ...(cursor ? { cursor } : {}),
              ...(query?.q ? { q: query.q } : {}),
              ...(query?.groupId ? { achievementId: query.groupId } : {}),
            }),
          { cursor: query?.cursor, page: query?.page },
        ),
      revoke: (id, reason = "Revoked via CertifierCompatClient") =>
        this.client.credentials.revoke(id, { reason }),
    };

    this.designs = {
      list: (query) =>
        fetchWithCompatPageEmulation(
          (cursor) =>
            this.client.designs.list({
              ...(query?.limit !== undefined ? { limit: query.limit } : {}),
              ...(cursor ? { cursor } : {}),
              ...(query?.kind ? { kind: query.kind } : {}),
            }),
          { cursor: query?.cursor, page: query?.page },
        ),
      retrieve: (id) => this.client.designs.get(id),
    };
  }
}
