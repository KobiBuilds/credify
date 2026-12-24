import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";

export type BillingWebhookStatusKey = "PROCESSING" | "PROCESSED" | "IGNORED" | "FAILED";

export const BILLING_WEBHOOK_EVENT_SELECT = {
  id: true,
  stripeEventId: true,
  type: true,
  organizationId: true,
  status: true,
  errorMessage: true,
  processedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface BillingWebhookEventRecord {
  id: string;
  stripeEventId: string;
  type: string;
  organizationId: string | null;
  status: BillingWebhookStatusKey;
  errorMessage: string | null;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const MAX_ERROR_MESSAGE_LENGTH = 1024;

export function sanitizeWebhookErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const singleLine = raw.replace(/[\r\n]+/g, " ").trim();
  return singleLine.slice(0, MAX_ERROR_MESSAGE_LENGTH) || "Unknown billing webhook error.";
}

@Injectable()
export class BillingWebhookEventRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByStripeEventId(stripeEventId: string): Promise<BillingWebhookEventRecord | null> {
    return this.prisma.billingWebhookEvent.findUnique({
      where: { stripeEventId },
      select: BILLING_WEBHOOK_EVENT_SELECT,
    });
  }

  async ensureEventExists(stripeEventId: string, type: string): Promise<void> {
    await this.prisma.billingWebhookEvent.createMany({
      data: [
        {
          id: generatePrefixedId("bwe"),
          stripeEventId,
          type,
          status: "PROCESSING",
        },
      ],
      skipDuplicates: true,
    });
  }

  async upsertProcessing(stripeEventId: string, type: string): Promise<BillingWebhookEventRecord> {
    return this.prisma.billingWebhookEvent.upsert({
      where: { stripeEventId },
      update: {
        type,
        status: "PROCESSING",
        errorMessage: null,
      },
      create: {
        id: generatePrefixedId("bwe"),
        stripeEventId,
        type,
        status: "PROCESSING",
      },
      select: BILLING_WEBHOOK_EVENT_SELECT,
    });
  }

  async markFailed(
    stripeEventId: string,
    type: string,
    errorMessage: string,
    organizationId?: string | null,
  ): Promise<BillingWebhookEventRecord> {
    const truncated = sanitizeWebhookErrorMessage(errorMessage);
    return this.prisma.billingWebhookEvent.upsert({
      where: { stripeEventId },
      update: {
        type,
        status: "FAILED",
        errorMessage: truncated,
        ...(organizationId !== undefined ? { organizationId } : {}),
      },
      create: {
        id: generatePrefixedId("bwe"),
        stripeEventId,
        type,
        status: "FAILED",
        errorMessage: truncated,
        organizationId: organizationId ?? null,
      },
      select: BILLING_WEBHOOK_EVENT_SELECT,
    });
  }
}
