"use client";

import { useState, type FormEvent } from "react";
import { Award, Ban, Copy, Plus, ShieldCheck, Trash2 } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Dialog,
  Input,
  Select,
  attachOrgEndorsement,
  detachOrgEndorsement,
  issueEndorsement,
  revokeEndorsement,
  useEndorsements,
  useOrgEndorsements,
  useToast,
  useVariables,
  type EndorsedTargetTypeValue,
  type IssuedEndorsementDto,
} from "@credify/react-shared";

const COMPACT_JWS_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export interface EndorsementsSettingsSectionProps {
  orgId: string;
  workspaceId: string;
  isOrgAdmin: boolean;
  canIssue: boolean;
  canRevoke: boolean;
}

const TARGET_TYPE_OPTIONS: { value: EndorsedTargetTypeValue; label: string }[] = [
  { value: "ACHIEVEMENT", label: "Achievement (HTTPS Achievement ID)" },
  { value: "PROFILE", label: "Issuer Profile (did:web / Profile URI)" },
  { value: "CREDENTIAL", label: "Specific Credential (Credential URI)" },
];

export function EndorsementsSettingsSection({
  orgId,
  workspaceId,
  isOrgAdmin,
  canIssue,
  canRevoke,
}: EndorsementsSettingsSectionProps) {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgEndorsementsQuery = useOrgEndorsements(orgId);
  const endorsementsQuery = useEndorsements(orgId, workspaceId, { page: 1, limit: 25 });

  // Attach to Org Profile state
  const [attachPayload, setAttachPayload] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [detachingId, setDetachingId] = useState<string | null>(null);

  // Issue Endorsement state
  const [issueOpen, setIssueOpen] = useState(false);
  const [name, setName] = useState("");
  const [endorsedTargetType, setEndorsedTargetType] =
    useState<EndorsedTargetTypeValue>("ACHIEVEMENT");
  const [endorsedTargetId, setEndorsedTargetId] = useState("");
  const [endorsementComment, setEndorsementComment] = useState("");
  const [description, setDescription] = useState("");
  const [issuing, setIssuing] = useState(false);

  // Revoke Endorsement Dialog state
  const [revokeTarget, setRevokeTarget] = useState<IssuedEndorsementDto | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  const issuerDid = orgEndorsementsQuery.data?.issuerDid ?? "";
  const orgAttachments = orgEndorsementsQuery.data?.items ?? [];
  const issuedEndorsements = endorsementsQuery.data?.items ?? [];

  async function copyText(value: string, title: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast({ variant: "success", title });
    } catch {
      toast({ variant: "error", title: "Failed to copy to clipboard" });
    }
  }

  async function handleAttachOrgEndorsement() {
    const raw = attachPayload.trim();
    if (!raw) return;

    let payload: Record<string, unknown> | string;
    if (COMPACT_JWS_PATTERN.test(raw)) {
      payload = raw;
    } else {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          toast({
            variant: "error",
            title: "Invalid endorsement format",
            description: "Paste a signed EndorsementCredential JSON-LD object or VC-JWT.",
          });
          return;
        }
        payload = parsed as Record<string, unknown>;
      } catch {
        toast({
          variant: "error",
          title: "Invalid JSON-LD / VC-JWT",
          description: "Paste a valid EndorsementCredential JSON-LD object or compact VC-JWT.",
        });
        return;
      }
    }

    setAttaching(true);
    try {
      await attachOrgEndorsement(orgId, { endorsement: payload }, apiBaseUrl);
      setAttachPayload("");
      await orgEndorsementsQuery.mutate();
      toast({ variant: "success", title: "Organization endorsement attached" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Attachment failed",
        description: err instanceof ApiError ? err.message : "Unable to attach endorsement.",
      });
    } finally {
      setAttaching(false);
    }
  }

  async function handleDetachOrgEndorsement(attachmentId: string) {
    setDetachingId(attachmentId);
    try {
      await detachOrgEndorsement(orgId, attachmentId, apiBaseUrl);
      await orgEndorsementsQuery.mutate();
      toast({ variant: "success", title: "Organization endorsement detached" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Detach failed",
        description: err instanceof ApiError ? err.message : "Unable to detach endorsement.",
      });
    } finally {
      setDetachingId(null);
    }
  }

  async function handleIssueEndorsement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssuing(true);
    try {
      await issueEndorsement(
        orgId,
        workspaceId,
        {
          name: name.trim(),
          endorsedTargetType,
          endorsedTargetId: endorsedTargetId.trim(),
          ...(endorsementComment.trim() ? { endorsementComment: endorsementComment.trim() } : {}),
          ...(description.trim() ? { description: description.trim() } : {}),
        },
        apiBaseUrl,
      );
      setIssueOpen(false);
      setName("");
      setEndorsedTargetId("");
      setEndorsementComment("");
      setDescription("");
      await endorsementsQuery.mutate();
      toast({ variant: "success", title: "OB 3.0 EndorsementCredential issued" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to issue endorsement",
        description: err instanceof ApiError ? err.message : "Issuance failed.",
      });
    } finally {
      setIssuing(false);
    }
  }

  async function handleRevokeEndorsement() {
    if (!revokeTarget || !revokeReason.trim()) return;
    setRevoking(true);
    try {
      await revokeEndorsement(
        orgId,
        workspaceId,
        revokeTarget.id,
        { reason: revokeReason.trim() },
        apiBaseUrl,
      );
      setRevokeTarget(null);
      setRevokeReason("");
      await endorsementsQuery.mutate();
      toast({ variant: "success", title: "Endorsement revoked via Bitstring Status List" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Revocation failed",
        description: err instanceof ApiError ? err.message : "Unable to revoke endorsement.",
      });
    } finally {
      setRevoking(false);
    }
  }

  return (
    <section
      data-testid="settings-endorsements-section"
      className="rounded-2xl border border-border bg-surface p-6 space-y-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Award className="h-5 w-5 text-brand" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-fg">OB 3.0 Endorsements</h2>
          </div>
          <p className="mt-1 text-xs text-muted">
            Attach verified third-party endorsements to your organization&apos;s{" "}
            <code>did:web</code> issuer profile and issue or revoke OB 3.0{" "}
            <code>EndorsementCredential</code>s.
          </p>
        </div>
        {canIssue && (
          <Button size="sm" onClick={() => setIssueOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Issue Endorsement
          </Button>
        )}
      </div>

      {/* Organization Profile Endorsements */}
      <div className="space-y-3 rounded-xl border border-border bg-bg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-fg">
              Issuer Profile Endorsements ({orgAttachments.length}/5)
            </h3>
          </div>
          {issuerDid && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => copyText(issuerDid, "Issuer DID copied")}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy Issuer DID
            </Button>
          )}
        </div>
        {issuerDid && (
          <p
            data-testid="org-endorsements-issuer-did"
            className="break-all font-mono text-xs text-muted"
          >
            Issuer DID: {issuerDid}
          </p>
        )}

        {orgAttachments.length === 0 ? (
          <p className="text-xs text-muted">
            No third-party endorsements attached to this organization&apos;s issuer profile yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {orgAttachments.map((item) => (
              <li
                key={item.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-fg">
                      {item.endorserName ?? item.endorserDid}
                    </span>
                    <Badge variant="neutral">{item.format}</Badge>
                  </div>
                  {item.endorsementComment && (
                    <p className="text-fg">&ldquo;{item.endorsementComment}&rdquo;</p>
                  )}
                  <p className="break-all font-mono text-[11px] text-muted">{item.endorserDid}</p>
                </div>
                {isOrgAdmin && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={detachingId === item.id}
                    aria-label="Detach organization endorsement"
                    onClick={() => handleDetachOrgEndorsement(item.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {isOrgAdmin && orgAttachments.length < 5 && (
          <div className="space-y-2 pt-2 border-t border-border">
            <label htmlFor="org-attach-endorsement" className="block text-xs font-medium text-fg">
              Attach verified EndorsementCredential targeting your Issuer DID
            </label>
            <textarea
              id="org-attach-endorsement"
              rows={3}
              value={attachPayload}
              onChange={(e) => setAttachPayload(e.target.value)}
              placeholder="Paste signed EndorsementCredential JSON-LD or VC-JWT where credentialSubject.id matches your Issuer DID..."
              className="w-full rounded-xl border border-border bg-surface p-2.5 font-mono text-xs text-fg focus:border-brand focus:outline-none"
            />
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={attaching}
                disabled={attachPayload.trim().length === 0}
                onClick={handleAttachOrgEndorsement}
              >
                Verify &amp; Attach to Profile
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Workspace Issued Endorsements */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-fg">
          Issued Workspace Endorsements ({endorsementsQuery.data?.total ?? 0})
        </h3>

        {issuedEndorsements.length === 0 ? (
          <p className="text-xs text-muted">
            No OB 3.0 EndorsementCredentials have been issued from this workspace yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {issuedEndorsements.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-bg p-3.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-fg">{item.name}</span>
                    <Badge
                      variant={
                        item.status === "ACTIVE"
                          ? "success"
                          : item.status === "REVOKED"
                            ? "danger"
                            : "warning"
                      }
                    >
                      {item.status}
                    </Badge>
                    <Badge variant="neutral">{item.endorsedTargetType}</Badge>
                  </div>
                  <p className="break-all font-mono text-[11px] text-muted">
                    Target: {item.endorsedTargetId}
                  </p>
                  {item.endorsementComment && (
                    <p className="text-fg">&ldquo;{item.endorsementComment}&rdquo;</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => copyText(item.publicUrl, "Endorsement URL copied")}
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    URL
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      copyText(
                        JSON.stringify(item.signedPayloadJson, null, 2),
                        "Signed EndorsementCredential JSON-LD copied",
                      )
                    }
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    JSON-LD
                  </Button>
                  {canRevoke && item.status !== "REVOKED" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setRevokeTarget(item);
                        setRevokeReason("");
                      }}
                    >
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                      Revoke
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Issue Endorsement Dialog */}
      <Dialog
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        title="Issue OB 3.0 EndorsementCredential"
        description="Sign a verifiable third-party endorsement for an issuer DID, Achievement ID, or Credential ID."
      >
        <form onSubmit={handleIssueEndorsement} className="space-y-3">
          <Input
            label="Endorsement Name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Accredited Curriculum Endorsement"
          />
          <Select
            label="Target Type"
            value={endorsedTargetType}
            onChange={(e) => setEndorsedTargetType(e.target.value as EndorsedTargetTypeValue)}
            options={TARGET_TYPE_OPTIONS}
          />
          <Input
            label="Endorsed Target ID (https:// or did:)"
            required
            value={endorsedTargetId}
            onChange={(e) => setEndorsedTargetId(e.target.value)}
            placeholder="https://issuer.example.org/api/public/achievements/..."
          />
          <Input
            label="Endorsement Comment (optional)"
            value={endorsementComment}
            onChange={(e) => setEndorsementComment(e.target.value)}
            placeholder="Meets all 2026 national engineering accreditation standards."
          />
          <Input
            label="Description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Formal endorsement issued after committee review."
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={issuing}>
              Sign &amp; Issue Endorsement
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Revoke Endorsement Dialog */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title={`Revoke "${revokeTarget?.name ?? "Endorsement"}"?`}
        description="This flips the endorsement's W3C Bitstring Status List entry immediately."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRevokeTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={revokeReason.trim().length === 0}
              loading={revoking}
              onClick={handleRevokeEndorsement}
            >
              Confirm Revoke
            </Button>
          </>
        }
      >
        <Input
          label="Revocation reason (required)"
          required
          value={revokeReason}
          onChange={(e) => setRevokeReason(e.target.value)}
          placeholder="Accreditation term expired or withdrawn"
        />
      </Dialog>
    </section>
  );
}
