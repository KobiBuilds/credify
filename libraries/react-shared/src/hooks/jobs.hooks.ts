"use client";

import { useEffect, useRef, useState } from "react";
import useSWR, { type SWRResponse } from "swr";
import { trimTrailingSlashes } from "@credify/helpers";
import {
  ApiError,
  CREDIFY_API_VERSION,
  apiFetch,
  extractResponseRequestId,
  refreshAuthSession,
} from "../api/api-client.js";
import type {
  AsyncJobDetailDto,
  AsyncJobDto,
  AsyncJobStatusValue,
  AsyncJobStreamEventDto,
  AsyncJobTypeValue,
  PaginatedAsyncJobsDto,
} from "../api/types.js";
import { loadVars, useVariables } from "../context/variable-context.js";

export interface UseAsyncJobsParams {
  page?: number;
  limit?: number;
  type?: AsyncJobTypeValue | "";
  status?: AsyncJobStatusValue | "";
  isTest?: boolean | "true" | "false" | "";
  search?: string;
  refreshInterval?: number;
}

export type AsyncJobsStreamState = "idle" | "connecting" | "live" | "fallback";

export function useAsyncJobs(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  params: UseAsyncJobsParams = {},
  enabled = true,
): SWRResponse<PaginatedAsyncJobsDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const searchParams = new URLSearchParams();
  if (params.page) searchParams.set("page", String(params.page));
  if (params.limit) searchParams.set("limit", String(params.limit));
  if (params.type) searchParams.set("type", params.type);
  if (params.status) searchParams.set("status", params.status);
  if (params.isTest === true || params.isTest === "true") searchParams.set("isTest", "true");
  if (params.isTest === false || params.isTest === "false") searchParams.set("isTest", "false");
  if (params.search?.trim()) searchParams.set("search", params.search.trim());
  const queryStr = searchParams.toString() ? `?${searchParams.toString()}` : "";

  return useSWR<PaginatedAsyncJobsDto, ApiError>(
    enabled && orgId && workspaceId
      ? ["async-jobs", orgId, workspaceId, queryStr, apiBaseUrl]
      : null,
    () =>
      apiFetch<PaginatedAsyncJobsDto>(`/jobs${queryStr}`, {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
        workspaceId: workspaceId ?? undefined,
      }),
    {
      refreshInterval: params.refreshInterval ?? 0,
    },
  );
}

export function useAsyncJobDetail(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  jobId: string | null | undefined,
  enabled = true,
): SWRResponse<AsyncJobDetailDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<AsyncJobDetailDto, ApiError>(
    enabled && orgId && workspaceId && jobId
      ? ["async-job-detail", orgId, workspaceId, jobId, apiBaseUrl]
      : null,
    () =>
      apiFetch<AsyncJobDetailDto>(`/jobs/${encodeURIComponent(jobId!)}`, {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
        workspaceId: workspaceId ?? undefined,
      }),
  );
}

export async function retryAsyncJob(
  orgId: string,
  workspaceId: string,
  jobId: string,
  baseUrl?: string,
): Promise<AsyncJobDto> {
  return apiFetch<AsyncJobDto>(`/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: "POST",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export async function cancelAsyncJob(
  orgId: string,
  workspaceId: string,
  jobId: string,
  baseUrl?: string,
): Promise<AsyncJobDto> {
  return apiFetch<AsyncJobDto>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export async function downloadJobErrorsCsv(
  orgId: string,
  workspaceId: string,
  jobId: string,
  baseUrl?: string,
): Promise<string> {
  const resolvedBase = trimTrailingSlashes(baseUrl ?? loadVars().apiBaseUrl);
  const url = `${resolvedBase}/jobs/${encodeURIComponent(jobId)}/errors.csv`;

  const exec = () =>
    fetch(url, {
      method: "GET",
      credentials: "include",
      headers: {
        "Credify-Version": CREDIFY_API_VERSION,
        "x-credify-org": orgId,
        "x-credify-workspace": workspaceId,
      },
    });

  let response = await exec();
  if (response.status === 401) {
    const refreshed = await refreshAuthSession(resolvedBase);
    if (refreshed) {
      response = await exec();
    }
  }

  if (!response.ok) {
    const message = await response.text().catch(() => "Failed to download failed-rows CSV.");
    throw new ApiError(
      response.status,
      message || `HTTP ${response.status}`,
      undefined,
      undefined,
      extractResponseRequestId(response),
    );
  }
  return response.text();
}

export interface UseAsyncJobsStreamOptions {
  orgId: string | null | undefined;
  workspaceId: string | null | undefined;
  enabled?: boolean;
  onJobUpdated?: (event: AsyncJobStreamEventDto) => void;
}

/**
 * Authenticated `fetch` + `ReadableStream` SSE client against `/api/jobs/stream` (F022 §4.5).
 * Sends standard `x-credify-org`, `x-credify-workspace`, and HttpOnly cookies with zero URL tokens,
 * reuses single-flight `401` refresh logic, and degrades cleanly to SWR polling fallback on errors.
 */
export function useAsyncJobsStream(options: UseAsyncJobsStreamOptions): {
  streamState: AsyncJobsStreamState;
  lastEventAt: string | null;
} {
  const { apiBaseUrl } = useVariables();
  const [streamState, setStreamState] = useState<AsyncJobsStreamState>("idle");
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const callbackRef = useRef(options.onJobUpdated);
  callbackRef.current = options.onJobUpdated;

  const enabled = options.enabled !== false && Boolean(options.orgId && options.workspaceId);

  useEffect(() => {
    if (!enabled || !options.orgId || !options.workspaceId) {
      setStreamState("idle");
      return;
    }

    const controller = new AbortController();
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = 2_000;

    const resolvedBase = trimTrailingSlashes(apiBaseUrl);
    const streamUrl = `${resolvedBase}/jobs/stream`;

    const connect = async (retriedAuth = false): Promise<void> => {
      if (disposed) return;
      setStreamState("connecting");

      try {
        const res = await fetch(streamUrl, {
          method: "GET",
          credentials: "include",
          headers: {
            Accept: "text/event-stream",
            "Credify-Version": CREDIFY_API_VERSION,
            "x-credify-org": options.orgId!,
            "x-credify-workspace": options.workspaceId!,
          },
          signal: controller.signal,
        });

        if (res.status === 401 && !retriedAuth) {
          const refreshed = await refreshAuthSession(resolvedBase);
          if (refreshed && !disposed) {
            return connect(true);
          }
        }

        if (!res.ok || !res.body) {
          throw new Error(`SSE stream returned HTTP ${res.status}`);
        }

        setStreamState("live");
        retryDelayMs = 2_000;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!disposed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";

          for (const frame of frames) {
            const lines = frame.split(/\r?\n/);
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length === 0) continue;
            try {
              const parsed = JSON.parse(dataLines.join("\n")) as AsyncJobStreamEventDto;
              setLastEventAt(parsed.timestamp ?? new Date().toISOString());
              if (parsed.event === "job.updated") {
                callbackRef.current?.(parsed);
              }
            } catch {
              // Ignore malformed SSE payloads
            }
          }
        }

        if (!disposed) {
          setStreamState("fallback");
          reconnectTimer = setTimeout(() => {
            void connect(false);
          }, retryDelayMs);
          retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
        }
      } catch {
        if (disposed || controller.signal.aborted) return;
        setStreamState("fallback");
        reconnectTimer = setTimeout(() => {
          void connect(false);
        }, retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
      }
    };

    void connect(false);

    return () => {
      disposed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      controller.abort();
    };
  }, [apiBaseUrl, enabled, options.orgId, options.workspaceId]);

  return { streamState, lastEventAt };
}
