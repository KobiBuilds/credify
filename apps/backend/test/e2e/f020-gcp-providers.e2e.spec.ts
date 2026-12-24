import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GcpKmsProvider,
  GcsStorageProvider,
  PrismaService,
  RolesService,
  StorageService,
  computeCrc32c,
  type GcpKmsClientLike,
  type GcsBucketLike,
  type GcsFileLike,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

const MOCK_KMS_KEY_NAME =
  "projects/example-e2e-project/locations/us-central1/keyRings/example-ring/cryptoKeys/envelope-key";

describe("F020 GCP-Native Cloud KMS & Keyless GCS Providers (Live E2E)", () => {
  const originalEnv = { ...process.env };
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let gcpKms: GcpKmsProvider;
  let gcsStorage: GcsStorageProvider;
  let storageService: StorageService;

  const masterKey = randomBytes(32);
  const gcsStore = new Map<string, { body: Buffer; contentType: string; cacheControl?: string }>();
  let kmsEncryptCalls = 0;
  let kmsDecryptCalls = 0;

  function createInMemoryKmsClient(): GcpKmsClientLike {
    return {
      encrypt: async (req) => {
        kmsEncryptCalls += 1;
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
        cipher.setAAD(Buffer.from(req.additionalAuthenticatedData));
        const ct = Buffer.concat([cipher.update(req.plaintext), cipher.final()]);
        const tag = cipher.getAuthTag();
        const wrapped = Buffer.concat([iv, tag, ct]);
        return [
          {
            name: `${req.name}/cryptoKeyVersions/1`,
            ciphertext: wrapped,
            ciphertextCrc32c: { value: computeCrc32c(wrapped) },
            verifiedPlaintextCrc32c: true,
            verifiedAdditionalAuthenticatedDataCrc32c: true,
          },
        ];
      },
      decrypt: async (req) => {
        kmsDecryptCalls += 1;
        const buf = Buffer.from(req.ciphertext);
        const iv = buf.subarray(0, 12);
        const tag = buf.subarray(12, 28);
        const ct = buf.subarray(28);
        const decipher = createDecipheriv("aes-256-gcm", masterKey, iv, { authTagLength: 16 });
        decipher.setAAD(Buffer.from(req.additionalAuthenticatedData));
        decipher.setAuthTag(tag);
        const plaintext = new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
        return [
          {
            plaintext,
            plaintextCrc32c: { value: computeCrc32c(plaintext) },
          },
        ];
      },
      getCryptoKey: async () => [
        {
          purpose: "ENCRYPT_DECRYPT",
          primary: { state: "ENABLED" },
        },
      ],
    };
  }

  function createInMemoryGcsBucket(): GcsBucketLike {
    return {
      exists: async () => [true],
      file: (name: string): GcsFileLike => ({
        save: async (data, opts) => {
          gcsStore.set(name, {
            body: Buffer.from(data),
            contentType:
              opts?.metadata?.contentType || opts?.contentType || "application/octet-stream",
            ...(opts?.metadata?.cacheControl ? { cacheControl: opts.metadata.cacheControl } : {}),
          });
        },
        download: async () => {
          const entry = gcsStore.get(name);
          if (!entry) {
            throw Object.assign(new Error("Not Found"), { code: 404 });
          }
          return [Buffer.from(entry.body)];
        },
        getMetadata: async () => {
          const entry = gcsStore.get(name);
          if (!entry) {
            throw Object.assign(new Error("Not Found"), { code: 404 });
          }
          return [
            {
              contentType: entry.contentType,
              ...(entry.cacheControl ? { cacheControl: entry.cacheControl } : {}),
            },
          ];
        },
        exists: async () => [gcsStore.has(name)],
        delete: async () => {
          gcsStore.delete(name);
        },
        getSignedUrl: async () => [
          `https://storage.googleapis.com/credify-e2e-bucket/${name}?X-Goog-Signature=e2e-v4`,
        ],
      }),
    };
  }

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";

    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;

    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    gcpKms = live.app.get(GcpKmsProvider);
    gcsStorage = live.app.get(GcsStorageProvider);
    storageService = live.app.get(StorageService);

    gcpKms.setClientForTesting(createInMemoryKmsClient());
    gcsStorage.setTestingOverrides(createInMemoryGcsBucket());

    process.env.ENCRYPTION_PROVIDER = "gcp-kms";
    process.env.GCP_KMS_KEY_NAME = MOCK_KMS_KEY_NAME;
    process.env.GCP_KMS_KEY_ALIAS = "gcpe2e";
    process.env.STORAGE_PROVIDER = "gcs";
    process.env.GCS_BUCKET = "credify-e2e-bucket";
    process.env.GCS_PUBLIC_URL = "https://cdn.e2e.example";
  });

  beforeEach(async () => {
    gcsStore.clear();
    kmsEncryptCalls = 0;
    kmsDecryptCalls = 0;

    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename <> '_prisma_migrations'`,
    );
    if (tables.length > 0) {
      const joined = tables
        .map((t) => `${quotedSchema}."${t.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${joined} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  });

  afterAll(async () => {
    gcpKms?.setClientForTesting(null);
    gcsStorage?.setTestingOverrides(null);
    process.env = { ...originalEnv };
    if (live) {
      await live.close();
    }
  });

  it("rotates OBv3 key, issues & verifies credential via GcpKmsProvider, stores via GcsStorageProvider, and blocks /api/storage/* direct proxy", async () => {
    // 1. Readiness probe exercises GcpKmsProvider.verifyHealth() and GcsStorageProvider.verifyHealth()
    const readyRes = await fetch(`${live.baseUrl}/api/health/ready`);
    const readyBody = (await readyRes.json()) as {
      checks: Record<string, { status: string }>;
    };
    expect(readyBody.checks.encryption?.status).toBe("ok");
    expect(readyBody.checks.storage?.status).toBe("ok");

    // 2. Register user & create org
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "gcp-owner@example.com",
        name: "GCP Owner",
        password: "Password123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, "gcp-owner@example.com");
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "GCP Cloud Edu", slug: "gcp-cloud-edu" }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };
    const orgId = orgBody.organization.id;
    const workspaceId = orgBody.defaultWorkspace.id;

    // 3. Rotate Ed25519 key -> envelope encrypted through GcpKmsProvider
    const rotateRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "x-credify-org": orgId,
      },
      body: JSON.stringify({ keyFragment: "gcp-key-1" }),
    });
    expect(rotateRes.status).toBe(201);
    expect(kmsEncryptCalls).toBeGreaterThanOrEqual(1);

    // 4. Issue signed OBv3 credential -> decrypts org key through GcpKmsProvider
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "x-credify-org": orgId,
        "x-credify-workspace": workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.com",
        achievementName: "Cloud Architect",
        achievementDescription: "Verified GCP Architecture mastery",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as { id: string; signedPayloadJson: unknown };
    expect(kmsDecryptCalls).toBeGreaterThanOrEqual(1);

    // 5. Publicly verify signed OBv3 credential
    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issued.signedPayloadJson }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as { status: string; valid: boolean };
    expect(verifyBody.valid).toBe(true);
    expect(verifyBody.status).toBe("VALID");

    // 6. GCS artifact upload, public CDN vs signed URL, and disabled direct /api/storage/* proxy
    await storageService.upload({
      key: `public/orgs/${orgId}/badge.png`,
      body: Buffer.from("fake-png-bytes"),
      contentType: "image/png",
      cacheControl: "public, max-age=3600",
    });
    await storageService.upload({
      key: `private/orgs/${orgId}/roster.csv`,
      body: Buffer.from("name,email\nAda,ada@example.com"),
      contentType: "text/csv",
    });

    const pubUrl = await storageService.getUrl(`public/orgs/${orgId}/badge.png`);
    expect(pubUrl).toBe(`https://cdn.e2e.example/public/orgs/${orgId}/badge.png`);

    const privUrl = await storageService.getUrl(`private/orgs/${orgId}/roster.csv`);
    expect(privUrl).toContain("X-Goog-Signature=e2e-v4");

    // Direct HTTP proxy endpoint MUST return 404 when STORAGE_PROVIDER=gcs
    const directPrivateRes = await fetch(
      `${live.baseUrl}/api/storage/private/orgs/${orgId}/roster.csv`,
    );
    expect(directPrivateRes.status).toBe(404);

    const directPublicRes = await fetch(
      `${live.baseUrl}/api/storage/public/orgs/${orgId}/badge.png`,
    );
    expect(directPublicRes.status).toBe(404);
  });
});
