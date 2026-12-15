import { NextResponse } from "next/server";
import { resolveAppVersion } from "@credify/helpers";

export const dynamic = "force-dynamic";

export function GET(): NextResponse {
  return NextResponse.json(
    {
      status: "ok",
      service: "credify-frontend",
      version: resolveAppVersion(),
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
