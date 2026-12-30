import type { NextConfig } from "next";

const GLOBAL_SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const FRAME_DENY_HEADERS = [{ key: "X-Frame-Options", value: "DENY" }];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ["@credify/react-shared", "@credify/helpers"],
  serverExternalPackages: [
    "@opentelemetry/api",
    "@opentelemetry/sdk-trace-node",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/semantic-conventions",
    "@sentry/node",
  ],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: GLOBAL_SECURITY_HEADERS,
      },
      {
        source: "/fonts/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/",
        headers: FRAME_DENY_HEADERS,
      },
      {
        source: "/:path((?!lti/deep-link(?:/|$)|c(?:/|$)|api/health(?:/|$)|_next(?:/|$)).*)",
        headers: FRAME_DENY_HEADERS,
      },
    ];
  },
};

export default nextConfig;
