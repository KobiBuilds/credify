import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { generatePrefixedId, type EmailSuppressionReasonValue } from "@credify/helpers";
import type { EmailSuppressionReason } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const EMAIL_SUPPRESSION_SELECT = {
  id: true,
  emailHash: true,
  domainPreview: true,
  reason: true,
  provider: true,
  sourceEventId: true,
  diagnosticCode: true,
  createdAt: true,
  expiresAt: true,
} as const;

export interface EmailSuppressionRecord {
  id: string;
  emailHash: string;
  domainPreview: string | null;
  reason: EmailSuppressionReasonValue;
  provider: string;
  sourceEventId: string | null;
  diagnosticCode: string | null;
  createdAt: Date;
  expiresAt: Date | null;
}

export function hashSuppressedEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex");
}

export function extractEmailDomainPreview(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === normalized.length - 1) {
    return null;
  }
  const domain = normalized.slice(atIndex + 1).trim();
  if (!domain || domain.length > 253) {
    return null;
  }
  return domain;
}

function sanitizeDiagnosticCode(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(/[\r\n\0]+/g, " ").trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
}

@Injectable()
export class EmailSuppressionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findActiveByEmailHashes(
    emailHashes: string[],
    now: Date = new Date(),
  ): Promise<EmailSuppressionRecord[]> {
    const uniqueHashes = Array.from(new Set(emailHashes.filter(Boolean)));
    if (uniqueHashes.length === 0) {
      return [];
    }

    const rows = await this.prisma.emailSuppression.findMany({
      where: {
        emailHash: { in: uniqueHashes },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: EMAIL_SUPPRESSION_SELECT,
    });

    return rows.map((row) => ({
      ...row,
      reason: row.reason as EmailSuppressionReasonValue,
    }));
  }

  async isSuppressed(
    email: string,
    now: Date = new Date(),
  ): Promise<EmailSuppressionRecord | null> {
    const trimmed = email.trim();
    if (!trimmed) {
      return null;
    }
    const matches = await this.findActiveByEmailHashes([hashSuppressedEmail(trimmed)], now);
    return matches[0] ?? null;
  }

  async upsertSuppression(input: {
    email: string;
    reason: EmailSuppressionReasonValue;
    provider: string;
    sourceEventId?: string | null;
    diagnosticCode?: string | null;
    expiresAt?: Date | null;
  }): Promise<EmailSuppressionRecord> {
    const emailHash = hashSuppressedEmail(input.email);
    const domainPreview = extractEmailDomainPreview(input.email);
    const diagnosticCode = sanitizeDiagnosticCode(input.diagnosticCode);
    const sourceEventId = input.sourceEventId?.trim()
      ? input.sourceEventId.trim().slice(0, 200)
      : null;
    const provider = input.provider.trim().toLowerCase().slice(0, 64) || "manual";
    const reason = input.reason as EmailSuppressionReason;

    const row = await this.prisma.emailSuppression.upsert({
      where: { emailHash },
      create: {
        id: generatePrefixedId("sup"),
        emailHash,
        domainPreview,
        reason,
        provider,
        sourceEventId,
        diagnosticCode,
        expiresAt: input.expiresAt ?? null,
      },
      update: {
        domainPreview,
        reason,
        provider,
        sourceEventId,
        diagnosticCode,
        expiresAt: input.expiresAt ?? null,
      },
      select: EMAIL_SUPPRESSION_SELECT,
    });

    return {
      ...row,
      reason: row.reason as EmailSuppressionReasonValue,
    };
  }

  async listSuppressions(options?: {
    limit?: number;
    reason?: EmailSuppressionReasonValue;
    domainPreview?: string;
  }): Promise<EmailSuppressionRecord[]> {
    const take = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 100)));
    const rows = await this.prisma.emailSuppression.findMany({
      where: {
        ...(options?.reason ? { reason: options.reason as EmailSuppressionReason } : {}),
        ...(options?.domainPreview
          ? { domainPreview: options.domainPreview.trim().toLowerCase() }
          : {}),
      },
      select: EMAIL_SUPPRESSION_SELECT,
      orderBy: { createdAt: "desc" },
      take,
    });

    return rows.map((row) => ({
      ...row,
      reason: row.reason as EmailSuppressionReasonValue,
    }));
  }

  async removeByEmailOrHash(
    emailOrHash: string,
  ): Promise<{ deletedCount: number; emailHash: string }> {
    const trimmed = emailOrHash.trim();
    const emailHash = /^[a-f0-9]{64}$/i.test(trimmed)
      ? trimmed.toLowerCase()
      : hashSuppressedEmail(trimmed);

    const res = await this.prisma.emailSuppression.deleteMany({
      where: { emailHash },
    });

    return {
      deletedCount: res.count,
      emailHash,
    };
  }
}
