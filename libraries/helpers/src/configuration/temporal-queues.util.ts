export const ALL_TEMPORAL_QUEUE_NAMES = ["main", "render", "email", "webhooks"] as const;

export type TemporalQueueName = (typeof ALL_TEMPORAL_QUEUE_NAMES)[number];

const VALID_TEMPORAL_QUEUE_SET = new Set<string>(ALL_TEMPORAL_QUEUE_NAMES);

/**
 * Parses and validates the comma-separated `TEMPORAL_ENABLED_QUEUES` environment variable.
 *
 * - Empty or unset values default to all 4 queues (`main`, `render`, `email`, `webhooks`).
 * - Rejects empty tokens (e.g. `"render,"`, `","`, `"main,,render"`) and unknown queue names.
 * - Deduplicates valid queues while preserving canonical queue ordering.
 */
export function parseTemporalEnabledQueues(raw: string | undefined): TemporalQueueName[] {
  if (raw === undefined || raw.trim() === "") {
    return [...ALL_TEMPORAL_QUEUE_NAMES];
  }

  const seen = new Set<TemporalQueueName>();
  const tokens = raw.split(",");

  for (const rawToken of tokens) {
    const token = rawToken.trim().toLowerCase();
    if (token.length === 0) {
      throw new Error(
        `TEMPORAL_ENABLED_QUEUES="${raw}" contains an empty queue token. Allowed values: ${ALL_TEMPORAL_QUEUE_NAMES.join(", ")}.`,
      );
    }
    if (!VALID_TEMPORAL_QUEUE_SET.has(token)) {
      throw new Error(
        `TEMPORAL_ENABLED_QUEUES contains unknown queue "${token}". Allowed values: ${ALL_TEMPORAL_QUEUE_NAMES.join(", ")}.`,
      );
    }
    seen.add(token as TemporalQueueName);
  }

  return ALL_TEMPORAL_QUEUE_NAMES.filter((queue) => seen.has(queue));
}
