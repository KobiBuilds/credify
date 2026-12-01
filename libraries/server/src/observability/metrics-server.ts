import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { MetricsService } from "./metrics.service.js";

export interface StartMetricsServerOptions {
  metricsService: MetricsService;
  host?: string;
  port?: number;
}

export interface MetricsServerHandle {
  server: Server;
  host: string;
  port: number;
  close: () => Promise<void>;
}

export async function startMetricsServer(
  options: StartMetricsServerOptions,
): Promise<MetricsServerHandle> {
  const host = options.host ?? (process.env.METRICS_HOST?.trim() || "127.0.0.1");
  const requestedPort =
    options.port !== undefined ? options.port : Number(process.env.METRICS_PORT?.trim() || 9090);

  const server = http.createServer(async (req, res) => {
    const path = (req.url || "").split("?")[0];
    if (req.method === "GET" && path === "/metrics") {
      try {
        const body = await options.metricsService.getMetricsText();
        res.statusCode = 200;
        res.setHeader("Content-Type", options.metricsService.getContentType());
        res.setHeader("Cache-Control", "no-store");
        res.end(body);
      } catch {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Failed to collect metrics.\n");
      }
      return;
    }

    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("Not Found\n");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr ? addr.port : requestedPort;

  return {
    server,
    host,
    port: boundPort,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
