import type { Response } from "express";
import { buildNextPageLinkHeader } from "@credify/helpers";

export function setNextPageLinkHeader(
  res: Response,
  v1Path: string,
  queryParams: Record<string, string | number | boolean | undefined | null>,
  nextCursor: string | null,
): void {
  if (!nextCursor) {
    return;
  }
  const apiBaseUrl = process.env.API_BASE_URL?.trim() || "http://localhost:4000/api";
  res.setHeader("Link", buildNextPageLinkHeader(apiBaseUrl, v1Path, queryParams, nextCursor));
}
