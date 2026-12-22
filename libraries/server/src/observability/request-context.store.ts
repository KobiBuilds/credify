import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestContextData {
  requestId: string;
  traceId?: string;
  spanId?: string;
  orgId?: string;
  workspaceId?: string;
  batchId?: string;
  asyncJobId?: string;
  workflowId?: string;
  credentialId?: string;
  actorType?: string;
  actorId?: string;
  actorLabel?: string;
  ipAddress?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContextData>();

export const RequestContextStore = {
  run<T>(context: RequestContextData, fn: () => T): T {
    return storage.run(context, fn);
  },

  get(): RequestContextData | undefined {
    return storage.getStore();
  },

  getRequestId(): string | undefined {
    return storage.getStore()?.requestId;
  },

  patch(partial: Partial<RequestContextData>): void {
    const current = storage.getStore();
    if (!current) {
      return;
    }
    Object.assign(current, partial);
  },
};
