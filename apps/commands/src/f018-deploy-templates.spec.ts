import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runBillingSyncMeters } from "./cli.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

describe("F018 Container, Proxy & 1-Click Deploy Templates Validation (AC-5, AC-6)", () => {
  it("billing:sync-meters exits 0 cleanly in self-hosted mode when BILLING_ENABLED !== true (AC-1, AC-3)", async () => {
    const code = await runBillingSyncMeters({ BILLING_ENABLED: "false" });
    expect(code).toBe(0);
  });

  it("validates .dockerignore, multi-stage Dockerfile.allinone, entrypoint, healthcheck, nginx.conf, Caddyfile, docker-compose.selfhost.yml, and docker-compose.production.yml (AC-5)", () => {
    const dockerignore = readRepoFile(".dockerignore");
    expect(dockerignore).toContain(".env");
    expect(dockerignore).toContain("node_modules");
    expect(dockerignore).toContain("!.env.example");

    const dockerfile = readRepoFile("var/docker/Dockerfile.allinone");
    expect(dockerfile).toContain("FROM node:24-bookworm-slim AS builder");
    expect(dockerfile).toContain("FROM node:24-bookworm-slim AS runner");
    expect(dockerfile).toContain("adduser --system --ingroup www");
    expect(dockerfile).toContain("pm2@7.1.4");
    expect(dockerfile).toContain("prisma.config.ts");
    expect(dockerfile).toContain("HEALTHCHECK");
    expect(dockerfile).toContain('ENTRYPOINT ["/app/var/docker/entrypoint-allinone.sh"]');

    const entrypoint = readRepoFile("var/docker/entrypoint-allinone.sh");
    expect(entrypoint).toContain("config:check");
    expect(entrypoint).toContain("prisma migrate deploy");
    expect(entrypoint).toContain("libraries/server/dist/database/prisma/seed.js");
    expect(entrypoint).toContain("pm2-runtime");

    const healthcheck = readRepoFile("var/docker/healthcheck-allinone.sh");
    expect(healthcheck).toContain("http://127.0.0.1:4000/api/health");
    expect(healthcheck).toContain("http://127.0.0.1:4100/health");
    expect(healthcheck).toContain("http://127.0.0.1:5000/api/health");

    const nginx = readRepoFile("var/docker/nginx.conf");
    expect(nginx).toContain("server_tokens");
    expect(nginx).toContain("location /ims/ob/v3p0/");
    expect(nginx).toContain("location /orgs/");
    expect(nginx).toContain('proxy_set_header X-Credify-Portal-Host "";');
    expect(nginx).toContain('proxy_set_header X-Credify-Portal-Secret "";');
    expect(nginx).toContain("caddy/ask");
    const mcpIdx = nginx.indexOf("location /api/mcp");
    const apiIdx = nginx.indexOf("location /api/ {");
    expect(mcpIdx).toBeGreaterThan(-1);
    expect(mcpIdx).toBeLessThan(apiIdx);
    const mcpBlock = nginx.slice(mcpIdx, apiIdx);
    expect(mcpBlock).toContain("proxy_buffering off;");
    expect(mcpBlock).toContain("proxy_set_header Host $host;");
    expect(mcpBlock).toContain("proxy_set_header X-Forwarded-Host $host;");

    const caddy = readRepoFile("var/docker/Caddyfile");
    expect(caddy).toContain("on_demand_tls");
    expect(caddy).toContain("/api/domains/caddy/ask?secret={$CADDY_ASK_SECRET:}");
    expect(caddy).toContain("header_up X-Forwarded-Host {host}");
    expect(caddy).toContain("header_up -X-Credify-Portal-Host");
    expect(caddy).toContain("handle /ims/ob/v3p0/*");
    expect(caddy).toContain("handle /orgs/*");
    expect(caddy).toContain("flush_interval -1");
    expect(caddy).toContain(":443");
    const customCnameBlock = caddy.slice(caddy.indexOf(":443"));
    expect(customCnameBlock).toContain("handle /ims/ob/v3p0/*");
    expect(customCnameBlock).toContain('Strict-Transport-Security "max-age=31536000"');
    expect(customCnameBlock).not.toContain("includeSubDomains");

    const devCompose = readRepoFile("docker-compose.yml");
    expect(devCompose).toContain("127.0.0.1:5432:5432");
    expect(devCompose).toContain("127.0.0.1:6379:6379");
    expect(devCompose).toContain("127.0.0.1:7233:7233");
    expect(devCompose).toContain("127.0.0.1:8233:8080");

    const selfhostCompose = readRepoFile("docker-compose.selfhost.yml");
    expect(selfhostCompose).toContain("TRUST_PROXY: ${TRUST_PROXY:-1}");
    expect(selfhostCompose).toContain("temporal-sql-tool");
    expect(selfhostCompose).toContain("healthcheck:");
    expect(selfhostCompose).toContain("ENCRYPTION_LOCAL_KEY: ${ENCRYPTION_LOCAL_KEY:?");
    expect(selfhostCompose).not.toContain("init-temporal-db.sh");

    const selfhostEnv = readRepoFile(".env.selfhost.example");
    expect(selfhostEnv).toContain('MAIN_URL="http://localhost:5000"');
    expect(selfhostEnv).toContain('POSTGRES_PASSWORD=""');
    expect(selfhostEnv).toContain('ENCRYPTION_LOCAL_KEY=""');

    const prodCompose = readRepoFile("docker-compose.production.yml");
    expect(prodCompose).toContain("CADDY_ASK_SECRET");
    expect(prodCompose).toContain("TRUST_PROXY: ${TRUST_PROXY:-1}");
    expect(prodCompose).toContain("UPLOAD_DIRECTORY: /app/uploads");
    expect(prodCompose).toContain("uploads_data:/app/uploads");
    expect(prodCompose).toContain("temporal-sql-tool");
    expect(prodCompose).not.toContain("init-temporal-db.sh");
    const orchSection = prodCompose.slice(
      prodCompose.indexOf("orchestrator:"),
      prodCompose.indexOf("frontend:"),
    );
    expect(orchSection).toContain("MAIN_URL: https://${DOMAIN_NAME:?Set DOMAIN_NAME}");
    expect(orchSection).toContain("FRONTEND_URL: https://${DOMAIN_NAME:?Set DOMAIN_NAME}");
    expect(orchSection).toContain(
      "API_BASE_URL: https://${API_DOMAIN_NAME:?Set API_DOMAIN_NAME}/api",
    );
    expect(orchSection).toContain("UPLOAD_DIRECTORY: /app/uploads");
    expect(orchSection).toContain("BILLING_ENABLED: ${BILLING_ENABLED:-false}");
    expect(orchSection).toContain("BILLING_PLANS_JSON");
    expect(orchSection).toContain("BILLING_PLANS_FILE");
    expect(orchSection).toContain("STRIPE_SECRET_KEY");
    expect(orchSection).toContain("STRIPE_METER_OVERAGE_ENABLED");
    expect(orchSection).toContain("STRIPE_METER_EVENT_ISSUED");
    expect(orchSection).toContain("STRIPE_METER_EVENT_ACTIVE_HOSTED");
  });

  it("validates self-contained Coolify, Portainer, and Railway deploy templates with zero bind-mounts and zero hardcoded secrets (AC-6)", () => {
    for (const rel of ["deploy/coolify/docker-compose.yml", "deploy/portainer/stack.yml"]) {
      const content = readRepoFile(rel);
      expect(content).toContain("ghcr.io/kobibuilds/credify:latest");
      expect(content).toContain('BILLING_ENABLED: "false"');
      expect(content).toContain("temporal-sql-tool");
      expect(content).toContain("ENCRYPTION_LOCAL_KEY: ${ENCRYPTION_LOCAL_KEY:?");
      // Must be 100% self-contained with zero host file bind-mounts
      expect(content).not.toContain("init-temporal-db.sh");
      expect(content).not.toMatch(/sk_(?:live|test)_/);
      expect(content).not.toMatch(/whsec_/);
    }

    const railway = JSON.parse(readRepoFile("deploy/railway/railway.json")) as {
      build: { builder: string; dockerfilePath: string };
      deploy: { healthcheckPath: string };
    };
    expect(railway.build.builder).toBe("DOCKERFILE");
    expect(railway.build.dockerfilePath).toBe("var/docker/Dockerfile.allinone");
    expect(railway.deploy.healthcheckPath).toBe("/api/health");
  });

  it("wires tag-driven CREDIFY_VERSION build-arg across all five Dockerfiles and release-containers.yml", () => {
    for (const rel of [
      "apps/backend/Dockerfile",
      "apps/orchestrator/Dockerfile",
      "apps/frontend/Dockerfile",
      "apps/commands/Dockerfile",
      "var/docker/Dockerfile.allinone",
    ]) {
      const dockerfile = readRepoFile(rel);
      expect(dockerfile).toContain("ARG CREDIFY_VERSION=0.0.0-dev");
      expect(dockerfile).toContain("ENV CREDIFY_VERSION=${CREDIFY_VERSION}");
    }

    const workflow = readRepoFile(".github/workflows/release-containers.yml");
    expect(workflow).toContain("CREDIFY_VERSION=${{ steps.version.outputs.credify_version }}");
    expect(workflow).toContain("upload-release-assets: false");
  });
});
