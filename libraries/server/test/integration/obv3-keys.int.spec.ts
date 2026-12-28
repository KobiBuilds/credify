import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  AwsKmsProvider,
  CredentialStandardManager,
  DidService,
  EncryptionProviderManager,
  EncryptionService,
  LocalAesGcmProvider,
  OpenBadgesV3Provider,
  OrganizationKeyRepository,
  OrganizationRepository,
  PrismaService,
  RoleRepository,
  RolesService,
  SigningKeyService,
} from "../../src/index.js";
import { assertSafeTestDatabaseUrl, resetTestDatabase } from "./helpers/live-stack.js";

describe("F005 OBv3 Keys, Encryption Custody & did:web Integration (live PG 18.7)", () => {
  let prisma: PrismaService;
  let signingKeyService: SigningKeyService;
  let didService: DidService;
  let orgRepo: OrganizationRepository;
  let rolesService: RolesService;
  let keyRepo: OrganizationKeyRepository;
  let standardManager: CredentialStandardManager;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";

    prisma = new PrismaService();
    await prisma.onModuleInit();

    orgRepo = new OrganizationRepository(prisma);
    keyRepo = new OrganizationKeyRepository(prisma);
    rolesService = new RolesService(new RoleRepository(prisma));
    const encryptionService = new EncryptionService(
      new EncryptionProviderManager(new LocalAesGcmProvider(), new AwsKmsProvider()),
    );
    didService = new DidService(orgRepo, keyRepo);
    signingKeyService = new SigningKeyService(
      prisma,
      orgRepo,
      keyRepo,
      encryptionService,
      didService,
    );
    standardManager = new CredentialStandardManager(new OpenBadgesV3Provider());
  });

  beforeEach(async () => {
    delete process.env.ENCRYPTION_READ_ONLY;
    delete process.env.DEFAULT_ISSUER_ORG_ID;
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;
    await resetTestDatabase();
    await rolesService.ensureSystemRoles();
  });

  afterAll(async () => {
    delete process.env.ENCRYPTION_READ_ONLY;
    delete process.env.DEFAULT_ISSUER_ORG_ID;
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;
    if (prisma) {
      await prisma.onModuleDestroy();
    }
  });

  async function seedOrg(slug: string) {
    const ownerRole = await rolesService.getRequiredRoleByKey("OWNER");
    const user = await prisma.user.create({
      data: {
        id: generatePrefixedId("usr"),
        email: `${slug}@example.org`,
        name: `Owner ${slug}`,
      },
      select: { id: true },
    });
    const { organization } = await orgRepo.createWithDefaultWorkspaceAndOwner({
      name: `Org ${slug}`,
      slug,
      ownerUserId: user.id,
      ownerRoleId: ownerRole.id,
    });
    return organization;
  }

  it("encrypts private keys with per-org+key AAD, rotates retaining RETIRED keys, and revokes with replacement", async () => {
    const org = await seedOrg("acme-crypto");

    // Side-effect-free read returns empty keys list initially
    const initial = await signingKeyService.listOrganizationKeys(org.id);
    expect(initial.keys).toHaveLength(0);

    // Ensure active key provisions one ACTIVE key
    const k1 = await signingKeyService.ensureOrganizationHasActiveKey(org.id);
    expect(k1.status).toBe("ACTIVE");
    expect(k1.publicKeyMultibase).toMatch(/^z6Mk/);

    // Verify encrypted_private_key uses enc:v2 envelope and is omitted from public projection
    const rawRow = await prisma.organizationKey.findFirst({
      where: { id: k1.id },
      select: { encryptedPrivateKey: true },
    });
    expect(rawRow?.encryptedPrivateKey).toMatch(/^enc:v2:local:/);
    const publicRow = await keyRepo.findPublicByIdInOrg(org.id, k1.id);
    expect("encryptedPrivateKey" in (publicRow ?? {})).toBe(false);

    // Sign a credential with k1
    const material1 = await signingKeyService.getActiveSigningMaterial(org.id);
    const provider = standardManager.getProvider("OBV3");
    const signedWithK1 = await provider.sign({
      credentialId: "crd_0196f8a2b3c47abc8def012345",
      credentialUri: "http://localhost:4000/api/public/credentials/crd_0196f8a2b3c47abc8def012345",
      issuer: { did: material1.issuerDid, name: org.name },
      subject: {
        recipientName: "Linus Torvalds",
        recipientEmail: "linus@example.org",
        achievementName: "Kernel Maintainer",
        achievementDescription: "Maintained core kernel.",
        issuedAt: new Date(),
      },
      signingKey: material1,
    });

    // Rotate -> k1 becomes RETIRED, k2 becomes ACTIVE; k1 remains in did.json assertionMethod
    const k2 = await signingKeyService.rotateKey(org.id, "key-rotated-2");
    expect(k2.status).toBe("ACTIVE");
    expect(k2.keyFragment).toBe("key-rotated-2");

    const didDocAfterRotate = await didService.resolveOrgPathDidDocument(org.id, "localhost:4000");
    expect(didDocAfterRotate.verificationMethod).toHaveLength(2);
    expect(didDocAfterRotate.assertionMethod).toHaveLength(2);

    // Credential signed with retired k1 STILL verifies via /orgs/:orgId/did.json!
    const verifiedAfterRotate = await provider.verifyProof({
      payload: signedWithK1.signedPayloadJson!,
      resolveVerificationMethod: async (vmId) => {
        const vm = didDocAfterRotate.verificationMethod.find((entry) => entry.id === vmId);
        if (!vm) return null;
        return {
          id: vm.id,
          controller: vm.controller,
          publicKeyMultibase: vm.publicKeyMultibase,
          revoked: Boolean(vm.revoked),
        };
      },
    });
    expect(verifiedAfterRotate.signatureValid).toBe(true);

    // Revoke active k2 -> marks k2 REVOKED, omits from assertionMethod, and provisions replacement ACTIVE key
    const revokeRes = await signingKeyService.revokeKey(org.id, k2.id, "Compromised in staging");
    expect(revokeRes.revokedKey.status).toBe("REVOKED");
    expect(revokeRes.replacementKey?.status).toBe("ACTIVE");

    process.env.DEFAULT_ISSUER_ORG_ID = org.id;
    const didDocAfterRevoke = await didService.resolveRootDidDocument("localhost:4000");
    const revokedVm = didDocAfterRevoke.verificationMethod.find((vm) =>
      vm.id.endsWith(`#${k2.keyFragment}`),
    );
    expect(revokedVm?.revoked).toBeTruthy();
    expect(didDocAfterRevoke.assertionMethod).not.toContain(revokedVm?.id);
  });

  it("supports BYOK JWK & PEM import, rejects duplicates with 409, and honors ENCRYPTION_READ_ONLY=true", async () => {
    const org = await seedOrg("byok-org");

    const { privateKey } = generateKeyPairSync("ed25519");
    const jwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

    const imported = await signingKeyService.importByokKey(org.id, {
      format: "jwk",
      privateKeyJwk: jwk,
      keyFragment: "byok-primary",
      activateImmediately: true,
    });
    expect(imported.origin).toBe("BYOK");
    expect(imported.status).toBe("ACTIVE");

    // Duplicate fingerprint -> 409 Conflict
    await expect(
      signingKeyService.importByokKey(org.id, {
        format: "pem",
        privateKeyPem: pem,
        keyFragment: "byok-duplicate",
      }),
    ).rejects.toThrow(/identical Ed25519 key/i);

    // ENCRYPTION_READ_ONLY="true" blocks new key rotation (503), but decryption still works
    process.env.ENCRYPTION_READ_ONLY = "true";
    await expect(signingKeyService.rotateKey(org.id)).rejects.toThrow(/read-only/i);

    const activeMaterial = await signingKeyService.getActiveSigningMaterial(org.id);
    expect(activeMaterial.keyId).toBe(imported.id);
  });
});
