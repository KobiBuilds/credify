"use client";

import { useState } from "react";
import { Copy, KeyRound, RefreshCw, ShieldAlert, Upload } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  importOrgSigningKey,
  revokeOrgSigningKey,
  rotateOrgSigningKey,
  useOrgSigningKeys,
  useToast,
  useVariables,
  type DataTableColumn,
  type PublicOrganizationKeyDto,
} from "@credify/react-shared";

interface SigningKeysSectionProps {
  orgId: string;
  orgRole: string;
}

function statusBadgeVariant(
  status: PublicOrganizationKeyDto["status"],
): "success" | "neutral" | "danger" {
  if (status === "ACTIVE") return "success";
  if (status === "REVOKED") return "danger";
  return "neutral";
}

export function SigningKeysSection({ orgId, orgRole }: SigningKeysSectionProps) {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const canReadKeys = orgRole === "OWNER" || orgRole === "ADMIN" || orgRole === "MEMBER";
  const canManageKeys = orgRole === "OWNER" || orgRole === "ADMIN";

  const { data, isLoading, error, mutate } = useOrgSigningKeys(orgId, canReadKeys);

  // Rotate / Generate dialog state
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateFragment, setRotateFragment] = useState("");
  const [rotating, setRotating] = useState(false);

  // BYOK Import dialog state
  const [importOpen, setImportOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<"jwk" | "pem">("jwk");
  const [importKeyInput, setImportKeyInput] = useState("");
  const [importFragment, setImportFragment] = useState("");
  const [activateImmediately, setActivateImmediately] = useState(true);
  const [importing, setImporting] = useState(false);

  // Revoke dialog state
  const [revokeTarget, setRevokeTarget] = useState<PublicOrganizationKeyDto | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  if (!canReadKeys) {
    return null;
  }

  function closeImportDialog() {
    setImportOpen(false);
    setImportKeyInput("");
    setImportFragment("");
    setActivateImmediately(true);
  }

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${label} copied to clipboard`, variant: "success" });
    } catch {
      toast({ title: `Unable to copy ${label}`, variant: "error" });
    }
  }

  async function handleRotate() {
    setRotating(true);
    try {
      await rotateOrgSigningKey(
        orgId,
        rotateFragment.trim() ? { keyFragment: rotateFragment.trim() } : {},
        apiBaseUrl,
      );
      setRotateOpen(false);
      setRotateFragment("");
      await mutate();
      toast({ title: "Signing key rotated successfully", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to rotate signing key",
        description: err instanceof ApiError ? err.message : "Rotation failed.",
        variant: "error",
      });
    } finally {
      setRotating(false);
    }
  }

  async function handleImport() {
    setImporting(true);
    try {
      if (importFormat === "jwk") {
        let parsedJwk: Record<string, unknown>;
        try {
          parsedJwk = JSON.parse(importKeyInput) as Record<string, unknown>;
        } catch {
          toast({
            title: "Invalid JSON",
            description: "Provide a valid OKP Ed25519 JWK JSON object.",
            variant: "error",
          });
          setImporting(false);
          return;
        }
        await importOrgSigningKey(
          orgId,
          {
            format: "jwk",
            privateKeyJwk: parsedJwk,
            ...(importFragment.trim() ? { keyFragment: importFragment.trim() } : {}),
            activateImmediately,
          },
          apiBaseUrl,
        );
      } else {
        await importOrgSigningKey(
          orgId,
          {
            format: "pem",
            privateKeyPem: importKeyInput,
            ...(importFragment.trim() ? { keyFragment: importFragment.trim() } : {}),
            activateImmediately,
          },
          apiBaseUrl,
        );
      }
      closeImportDialog();
      await mutate();
      toast({ title: "BYOK Ed25519 key imported", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to import BYOK key",
        description: err instanceof ApiError ? err.message : "Import failed.",
        variant: "error",
      });
    } finally {
      setImporting(false);
    }
  }

  async function handleRevoke() {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const res = await revokeOrgSigningKey(
        orgId,
        revokeTarget.id,
        { reason: revokeReason.trim() },
        apiBaseUrl,
      );
      setRevokeTarget(null);
      setRevokeReason("");
      await mutate();
      toast({
        title: "Signing key revoked",
        description: res.replacementKey
          ? `Provisioned replacement ACTIVE key "${res.replacementKey.keyFragment}".`
          : undefined,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Failed to revoke signing key",
        description: err instanceof ApiError ? err.message : "Revocation failed.",
        variant: "error",
      });
    } finally {
      setRevoking(false);
    }
  }

  const columns: DataTableColumn<PublicOrganizationKeyDto>[] = [
    {
      key: "keyFragment",
      header: "Key Fragment",
      cell: (row) => (
        <div className="space-y-0.5">
          <code className="font-mono text-xs font-medium text-fg">{row.keyFragment}</code>
          <div className="text-[11px] text-muted">{row.algorithm}</div>
        </div>
      ),
    },
    {
      key: "origin",
      header: "Origin",
      cell: (row) => <Badge variant="neutral">{row.origin}</Badge>,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => (
        <div className="space-y-1">
          <Badge variant={statusBadgeVariant(row.status)}>{row.status}</Badge>
          {row.revocationReason && (
            <p className="text-xs text-danger">Reason: {row.revocationReason}</p>
          )}
        </div>
      ),
    },
    {
      key: "fingerprint",
      header: "Fingerprint",
      cell: (row) => (
        <code className="font-mono text-xs text-muted" title={row.fingerprint}>
          {row.fingerprint.slice(0, 16)}…
        </code>
      ),
    },
    {
      key: "createdAt",
      header: "Created",
      cell: (row) => (
        <span className="text-xs text-muted">{new Date(row.createdAt).toLocaleDateString()}</span>
      ),
    },
    ...(canManageKeys
      ? [
          {
            key: "actions",
            header: "Actions",
            cell: (row: PublicOrganizationKeyDto) =>
              row.status !== "REVOKED" ? (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    setRevokeTarget(row);
                    setRevokeReason("");
                  }}
                >
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  Revoke
                </Button>
              ) : (
                <span className="text-xs text-muted">Revoked</span>
              ),
          },
        ]
      : []),
  ];

  return (
    <section
      aria-labelledby="signing-keys-heading"
      className="rounded-2xl border border-border bg-surface p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="signing-keys-heading" className="text-lg font-semibold text-fg">
            Signing Keys &amp; did:web Identity
          </h2>
          <p className="text-xs text-muted">
            Per-organization Ed25519 keys encrypted at rest and published via W3C did:web discovery.
          </p>
        </div>

        {canManageKeys && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setImportKeyInput("");
                setImportFragment("");
                setImportOpen(true);
              }}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Import BYOK Key
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setRotateFragment("");
                setRotateOpen(true);
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Generate / Rotate Key
            </Button>
          </div>
        )}
      </div>

      {data && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-bg p-4 text-xs sm:grid-cols-2">
          <div className="space-y-1">
            <div className="font-medium text-muted">Active did:web URI</div>
            <div className="flex items-center gap-2">
              <code className="break-all font-mono text-fg" data-testid="active-did-uri">
                {data.activeDidUri}
              </code>
              <button
                type="button"
                aria-label="Copy active DID URI"
                className="rounded p-1 text-muted hover:text-fg"
                onClick={() => copyText("Active DID URI", data.activeDidUri)}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <div className="font-medium text-muted">DID Document URLs</div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <a
                  href={data.pathDidDocumentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="break-all font-mono text-brand hover:underline"
                >
                  {data.pathDidDocumentUrl}
                </a>
                <button
                  type="button"
                  aria-label="Copy path DID document URL"
                  className="rounded p-1 text-muted hover:text-fg"
                  onClick={() => copyText("Path DID URL", data.pathDidDocumentUrl)}
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              {data.rootDidDocumentUrl && (
                <div className="flex items-center gap-2">
                  <a
                    href={data.rootDidDocumentUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all font-mono text-brand hover:underline"
                  >
                    {data.rootDidDocumentUrl}
                  </a>
                  <button
                    type="button"
                    aria-label="Copy root DID document URL"
                    className="rounded p-1 text-muted hover:text-fg"
                    onClick={() => copyText("Root DID URL", data.rootDidDocumentUrl ?? "")}
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"
        >
          Failed to load organization signing keys: {error.message}
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-muted">Loading signing keys…</p>
      ) : !data || data.keys.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="h-6 w-6" aria-hidden="true" />}
          title="No signing keys provisioned yet"
          description="Generate an Ed25519 signing key or import your own BYOK key, or one will be auto-provisioned on first credential issuance."
        />
      ) : (
        <DataTable columns={columns} data={data.keys} rowKey={(row) => row.id} />
      )}

      {/* Generate / Rotate Key Dialog */}
      <Dialog
        open={rotateOpen}
        onClose={() => setRotateOpen(false)}
        title="Generate / Rotate Ed25519 Signing Key"
        description="Generating a new ACTIVE key safely retires the previous ACTIVE key while keeping its public key in did.json so previously issued credentials continue verifying."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRotateOpen(false)}>
              Cancel
            </Button>
            <Button loading={rotating} onClick={handleRotate}>
              Rotate Key
            </Button>
          </>
        }
      >
        <Input
          label="Key fragment (optional)"
          value={rotateFragment}
          onChange={(e) => setRotateFragment(e.target.value)}
          placeholder="key-2026-q4"
          hint="1–64 characters: letters, digits, underscores, or hyphens. Leave blank to auto-generate."
        />
      </Dialog>

      {/* Import BYOK Key Dialog */}
      <Dialog
        open={importOpen}
        onClose={closeImportDialog}
        title="Import Bring-Your-Own-Key (Ed25519)"
        description="Private key material is encrypted at rest using EncryptionService and is never stored in browser storage."
        footer={
          <>
            <Button variant="secondary" onClick={closeImportDialog}>
              Cancel
            </Button>
            <Button
              loading={importing}
              disabled={importKeyInput.trim().length === 0}
              onClick={handleImport}
            >
              Import Key
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={importFormat === "jwk" ? "primary" : "secondary"}
              onClick={() => {
                setImportFormat("jwk");
                setImportKeyInput("");
              }}
            >
              Ed25519 JWK (JSON)
            </Button>
            <Button
              type="button"
              size="sm"
              variant={importFormat === "pem" ? "primary" : "secondary"}
              onClick={() => {
                setImportFormat("pem");
                setImportKeyInput("");
              }}
            >
              PKCS#8 PEM
            </Button>
          </div>

          <Input
            label="Key fragment (optional)"
            value={importFragment}
            onChange={(e) => setImportFragment(e.target.value)}
            placeholder="byok-key-1"
          />

          <div className="space-y-1.5">
            <label htmlFor="byok-private-key-input" className="block text-sm font-medium text-fg">
              {importFormat === "jwk" ? "Private Key JWK JSON" : "PKCS#8 Private Key PEM"}
            </label>
            <textarea
              id="byok-private-key-input"
              rows={5}
              value={importKeyInput}
              onChange={(e) => setImportKeyInput(e.target.value)}
              placeholder={
                importFormat === "jwk"
                  ? '{"kty":"OKP","crv":"Ed25519","d":"...","x":"..."}'
                  : "Paste Ed25519 PKCS#8 PEM block..."
              }
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs text-fg focus:border-brand focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-fg">
            <input
              type="checkbox"
              checked={activateImmediately}
              onChange={(e) => setActivateImmediately(e.target.checked)}
            />
            Activate immediately (retires any existing ACTIVE key)
          </label>
        </div>
      </Dialog>

      {/* Revoke Key Dialog */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => {
          setRevokeTarget(null);
          setRevokeReason("");
        }}
        title={`Revoke signing key "${revokeTarget?.keyFragment ?? ""}"?`}
        description="Revoking a key marks it as compromised in did.json and removes it from assertionMethod. If this key is ACTIVE, a replacement key will be generated automatically."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setRevokeTarget(null);
                setRevokeReason("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={revoking}
              disabled={revokeReason.trim().length === 0}
              onClick={handleRevoke}
            >
              Confirm Revocation
            </Button>
          </>
        }
      >
        <Input
          label="Revocation reason"
          required
          value={revokeReason}
          onChange={(e) => setRevokeReason(e.target.value)}
          placeholder="Key suspected compromised during rotation"
        />
      </Dialog>
    </section>
  );
}
