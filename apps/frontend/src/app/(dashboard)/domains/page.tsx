"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  useOrgBranding,
  useOrgDomainVerification,
  useOrgDomains,
  useOrgEmailConfig,
  useToast,
  useVariables,
  createOrgDomain,
  verifyOrgDomain,
  setPrimaryOrgDomain,
  deleteOrgDomain,
  initOrgDomainVerification,
  verifyOrgDomainVerification,
  updateOrgBranding,
  upsertOrgSmtpConfig,
  testOrgSmtpConfig,
  initOrgSesDkim,
  verifyOrgSesDkim,
  revertOrgEmailToDefault,
  type CustomDomainDto,
  type CustomDomainStatusValue,
  type DataTableColumn,
  type DnsInstructionRecord,
  type EmailConfigModeValue,
} from "@credify/react-shared";
import {
  CheckCircle2,
  Copy,
  Globe,
  Mail,
  Palette,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { useTenant } from "../../../context/tenant-context";

function domainStatusBadge(status: CustomDomainStatusValue) {
  switch (status) {
    case "ACTIVE":
      return <Badge variant="success">ACTIVE</Badge>;
    case "PENDING_TLS":
      return <Badge variant="brand">PENDING TLS</Badge>;
    case "FAILED":
      return <Badge variant="danger">FAILED</Badge>;
    default:
      return <Badge variant="warning">PENDING DNS</Badge>;
  }
}

function activeEmailModeLabel(mode: EmailConfigModeValue): string {
  switch (mode) {
    case "CUSTOM_SMTP":
      return "Custom SMTP";
    case "SES_DKIM":
      return "AWS SESv2 DKIM";
    default:
      return "Platform Default";
  }
}

function verifiedDomainSourceLabel(source: string | null): string {
  switch (source) {
    case "custom_domain":
      return "Active Custom Domain";
    case "ses_dkim":
      return "Verified SES DKIM Sender";
    case "dns_txt":
      return "Standalone DNS TXT Record";
    default:
      return "DNS Verification";
  }
}

export default function DomainsPage() {
  const { activeOrg } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgId = activeOrg?.id ?? null;
  const isOrgAdmin = activeOrg?.role === "OWNER" || activeOrg?.role === "ADMIN";
  const canReadEmail = isOrgAdmin || activeOrg?.role === "MEMBER";

  const domainsQuery = useOrgDomains(orgId, Boolean(orgId));
  const domainVerificationQuery = useOrgDomainVerification(orgId, Boolean(orgId));
  const brandingQuery = useOrgBranding(orgId, Boolean(orgId));
  const emailQuery = useOrgEmailConfig(orgId, Boolean(orgId && canReadEmail));
  const canHideCredifyBranding = brandingQuery.data?.branding?.canHideCredifyBranding ?? true;

  // --- Standalone Organization Domain Verification (Trust Badge) State ---
  const [trustDomainInput, setTrustDomainInput] = useState("");
  const [initializingTrustDomain, setInitializingTrustDomain] = useState(false);
  const [verifyingTrustDomain, setVerifyingTrustDomain] = useState(false);

  // --- Custom Domains State ---
  const [newHostname, setNewHostname] = useState("");
  const [addingDomain, setAddingDomain] = useState(false);
  const [verifyingDomainId, setVerifyingDomainId] = useState<string | null>(null);
  const [promotingDomainId, setPromotingDomainId] = useState<string | null>(null);
  const [expandedDomainId, setExpandedDomainId] = useState<string | null>(null);
  const [domainToDelete, setDomainToDelete] = useState<CustomDomainDto | null>(null);
  const [deletingDomain, setDeletingDomain] = useState(false);

  // --- Branding State ---
  const [logoUrl, setLogoUrl] = useState("");
  const [brandPrimaryColor, setBrandPrimaryColor] = useState("#4f46e5");
  const [useCustomColor, setUseCustomColor] = useState(false);
  const [faviconUrl, setFaviconUrl] = useState("");
  const [issuerWebsiteUrl, setIssuerWebsiteUrl] = useState("");
  const [portalSupportEmail, setPortalSupportEmail] = useState("");
  const [portalFooterText, setPortalFooterText] = useState("");
  const [linkedinOrganizationId, setLinkedinOrganizationId] = useState("");
  const [hideCredifyBranding, setHideCredifyBranding] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);

  // --- Email Wizard State ---
  const [emailTab, setEmailTab] = useState<"smtp" | "ses">("smtp");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpFromName, setSmtpFromName] = useState("");
  const [smtpFromAddress, setSmtpFromAddress] = useState("");
  const [smtpReplyTo, setSmtpReplyTo] = useState("");
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testRecipientEmail, setTestRecipientEmail] = useState("");
  const [testingSmtp, setTestingSmtp] = useState(false);

  const [sesDomain, setSesDomain] = useState("");
  const [sesFromName, setSesFromName] = useState("");
  const [sesFromAddress, setSesFromAddress] = useState("");
  const [sesReplyTo, setSesReplyTo] = useState("");
  const [initializingSes, setInitializingSes] = useState(false);
  const [verifyingSes, setVerifyingSes] = useState(false);
  const [revertingEmail, setRevertingEmail] = useState(false);

  useEffect(() => {
    const b = brandingQuery.data?.branding;
    if (!b) return;
    setLogoUrl(b.logoUrl ?? "");
    if (b.brandPrimaryColor) {
      setBrandPrimaryColor(b.brandPrimaryColor);
      setUseCustomColor(true);
    } else {
      setBrandPrimaryColor("#4f46e5");
      setUseCustomColor(false);
    }
    setFaviconUrl(b.faviconUrl ?? "");
    setIssuerWebsiteUrl(b.issuerWebsiteUrl ?? "");
    setPortalSupportEmail(b.portalSupportEmail ?? "");
    setPortalFooterText(b.portalFooterText ?? "");
    setLinkedinOrganizationId(b.linkedinOrganizationId ?? "");
    setHideCredifyBranding(b.hideCredifyBranding);
  }, [brandingQuery.data]);

  useEffect(() => {
    const cfg = emailQuery.data?.config;
    if (!cfg) return;
    if (cfg.configuredMode === "SES_DKIM") {
      setEmailTab("ses");
    }
    setSmtpHost(cfg.smtpHost ?? "");
    setSmtpPort(cfg.smtpPort ? String(cfg.smtpPort) : "587");
    setSmtpSecure(cfg.smtpSecure);
    setSmtpUsername(cfg.smtpUsername ?? "");
    setSmtpPassword("");
    setSmtpFromName(cfg.fromName ?? activeOrg?.name ?? "");
    setSmtpFromAddress(cfg.fromAddress ?? "");
    setSmtpReplyTo(cfg.replyTo ?? "");

    setSesDomain(cfg.sesDomain ?? "");
    setSesFromName(cfg.fromName ?? activeOrg?.name ?? "");
    setSesFromAddress(cfg.fromAddress ?? "");
    setSesReplyTo(cfg.replyTo ?? "");
  }, [emailQuery.data, activeOrg?.name]);

  async function copyText(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `Copied ${label}`, variant: "success" });
    } catch {
      toast({ title: "Copy failed", description: "Clipboard access denied.", variant: "error" });
    }
  }

  async function handleInitTrustDomain(e: FormEvent) {
    e.preventDefault();
    if (!orgId || !trustDomainInput.trim()) return;
    setInitializingTrustDomain(true);
    try {
      const res = await initOrgDomainVerification(
        orgId,
        { domain: trustDomainInput.trim() },
        apiBaseUrl,
      );
      setTrustDomainInput("");
      await domainVerificationQuery.mutate();
      toast({
        title: "DNS TXT verification token generated",
        description: `Add the TXT record at ${res.txtHost} and click Verify TXT Record.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not start domain verification",
        description: err instanceof Error ? err.message : "Domain validation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setInitializingTrustDomain(false);
    }
  }

  async function handleVerifyTrustDomain() {
    if (!orgId) return;
    setVerifyingTrustDomain(true);
    try {
      const res = await verifyOrgDomainVerification(orgId, apiBaseUrl);
      await domainVerificationQuery.mutate();
      toast({
        title: res.verifiedDomain
          ? `Verified Domain · ${res.verifiedDomain}`
          : "Domain verification checked",
        description: res.verifiedDomain
          ? "Your public credential portal now displays the Verified Domain badge."
          : "DNS TXT record not yet verified.",
        variant: res.verifiedDomain ? "success" : "info",
      });
    } catch (err) {
      toast({
        title: "DNS TXT verification failed",
        description: err instanceof Error ? err.message : "Could not verify TXT record.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setVerifyingTrustDomain(false);
    }
  }

  async function handleAddDomain(e: FormEvent) {
    e.preventDefault();
    if (!orgId || !newHostname.trim()) return;
    setAddingDomain(true);
    try {
      const res = await createOrgDomain(orgId, { hostname: newHostname.trim() }, apiBaseUrl);
      setNewHostname("");
      setExpandedDomainId(res.domain.id);
      await domainsQuery.mutate();
      toast({
        title: "Custom domain added",
        description: `Configure the DNS records for ${res.domain.hostname} and click Verify DNS.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not add domain",
        description: err instanceof Error ? err.message : "Failed to add custom domain.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setAddingDomain(false);
    }
  }

  async function handleVerifyDomain(domain: CustomDomainDto) {
    if (!orgId) return;
    setVerifyingDomainId(domain.id);
    try {
      const res = await verifyOrgDomain(orgId, domain.id, apiBaseUrl);
      await Promise.all([domainsQuery.mutate(), domainVerificationQuery.mutate()]);
      toast({
        title:
          res.domain.status === "ACTIVE"
            ? `${domain.hostname} verified`
            : `DNS status: ${res.domain.status}`,
        description: res.domain.lastError ?? "Domain DNS verification checked.",
        variant: res.domain.status === "ACTIVE" ? "success" : "info",
      });
    } catch (err) {
      toast({
        title: "Verification failed",
        description: err instanceof Error ? err.message : "Failed to verify domain.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setVerifyingDomainId(null);
    }
  }

  async function handleSetPrimary(domain: CustomDomainDto) {
    if (!orgId) return;
    setPromotingDomainId(domain.id);
    try {
      await setPrimaryOrgDomain(orgId, domain.id, apiBaseUrl);
      await domainsQuery.mutate();
      toast({
        title: "Primary domain updated",
        description: `${domain.hostname} is now your primary white-label domain.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not update primary domain",
        description: err instanceof Error ? err.message : "Operation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setPromotingDomainId(null);
    }
  }

  async function handleDeleteDomain() {
    if (!orgId || !domainToDelete) return;
    setDeletingDomain(true);
    try {
      await deleteOrgDomain(orgId, domainToDelete.id, apiBaseUrl);
      if (expandedDomainId === domainToDelete.id) {
        setExpandedDomainId(null);
      }
      setDomainToDelete(null);
      await Promise.all([domainsQuery.mutate(), domainVerificationQuery.mutate()]);
      toast({ title: "Custom domain removed", variant: "success" });
    } catch (err) {
      toast({
        title: "Could not remove domain",
        description: err instanceof Error ? err.message : "Operation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setDeletingDomain(false);
    }
  }

  async function handleSaveBranding(e: FormEvent) {
    e.preventDefault();
    if (!orgId) return;
    setSavingBranding(true);
    try {
      await updateOrgBranding(
        orgId,
        {
          logoUrl: logoUrl.trim() || null,
          brandPrimaryColor: useCustomColor ? brandPrimaryColor.trim() : null,
          faviconUrl: faviconUrl.trim() || null,
          issuerWebsiteUrl: issuerWebsiteUrl.trim() || null,
          portalSupportEmail: portalSupportEmail.trim() || null,
          portalFooterText: portalFooterText.trim() || null,
          linkedinOrganizationId: linkedinOrganizationId.trim() || null,
          ...(canHideCredifyBranding ? { hideCredifyBranding } : {}),
        },
        apiBaseUrl,
      );
      await brandingQuery.mutate();
      toast({ title: "White-label branding saved", variant: "success" });
    } catch (err) {
      toast({
        title: "Could not save branding",
        description: err instanceof Error ? err.message : "Validation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSavingBranding(false);
    }
  }

  async function handleSaveSmtp(e: FormEvent) {
    e.preventDefault();
    if (!orgId) return;
    setSavingSmtp(true);
    try {
      await upsertOrgSmtpConfig(
        orgId,
        {
          smtpHost: smtpHost.trim(),
          smtpPort: Number(smtpPort),
          smtpSecure,
          smtpUsername: smtpUsername.trim() || null,
          ...(smtpPassword.length > 0 ? { smtpPassword } : {}),
          fromName: smtpFromName.trim(),
          fromAddress: smtpFromAddress.trim(),
          replyTo: smtpReplyTo.trim() || null,
        },
        apiBaseUrl,
      );
      setSmtpPassword("");
      await emailQuery.mutate();
      toast({
        title: "Custom SMTP saved",
        description: "Send a test email to verify and activate this SMTP server.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not save SMTP settings",
        description: err instanceof Error ? err.message : "Validation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSavingSmtp(false);
    }
  }

  async function handleSendTestSmtp(e: FormEvent) {
    e.preventDefault();
    if (!orgId || !testRecipientEmail.trim()) return;
    setTestingSmtp(true);
    try {
      const res = await testOrgSmtpConfig(
        orgId,
        { testRecipientEmail: testRecipientEmail.trim(), activateOnSuccess: true },
        apiBaseUrl,
      );
      await emailQuery.mutate();
      setTestModalOpen(false);
      toast({
        title: "Custom SMTP verified & activated",
        description: res.messageId
          ? `Test message delivered (ID: ${res.messageId}).`
          : "Test message processed.",
        variant: "success",
      });
    } catch (err) {
      await emailQuery.mutate();
      toast({
        title: "SMTP test delivery failed",
        description: err instanceof Error ? err.message : "Could not deliver test email.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setTestingSmtp(false);
    }
  }

  async function handleInitSes(e: FormEvent) {
    e.preventDefault();
    if (!orgId) return;
    setInitializingSes(true);
    try {
      await initOrgSesDkim(
        orgId,
        {
          sesDomain: sesDomain.trim(),
          fromName: sesFromName.trim(),
          fromAddress: sesFromAddress.trim(),
          replyTo: sesReplyTo.trim() || null,
        },
        apiBaseUrl,
      );
      await emailQuery.mutate();
      toast({
        title: "SESv2 Easy DKIM initialized",
        description:
          "Add the ownership TXT and 3 DKIM CNAME records, then click Verify DKIM Status.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not initialize SESv2 DKIM",
        description: err instanceof Error ? err.message : "Operation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setInitializingSes(false);
    }
  }

  async function handleVerifySes() {
    if (!orgId) return;
    setVerifyingSes(true);
    try {
      const res = await verifyOrgSesDkim(orgId, apiBaseUrl);
      await Promise.all([emailQuery.mutate(), domainVerificationQuery.mutate()]);
      toast({
        title:
          res.config.verificationStatus === "VERIFIED"
            ? "AWS SESv2 DKIM verified & active"
            : `SESv2 status: ${res.config.verificationStatus}`,
        description: res.config.lastError ?? "DKIM status checked.",
        variant: res.config.verificationStatus === "VERIFIED" ? "success" : "info",
      });
    } catch (err) {
      toast({
        title: "SESv2 verification failed",
        description: err instanceof Error ? err.message : "Operation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setVerifyingSes(false);
    }
  }

  async function handleRevertEmail(clearSavedConfig: boolean) {
    if (!orgId) return;
    setRevertingEmail(true);
    try {
      await revertOrgEmailToDefault(orgId, { clearSavedConfig }, apiBaseUrl);
      await Promise.all([emailQuery.mutate(), domainVerificationQuery.mutate()]);
      toast({
        title: "Reverted to Platform Default email",
        description: clearSavedConfig
          ? "Saved custom email credentials were cleared."
          : "Saved configuration preserved; re-verify to reactivate.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not revert email configuration",
        description: err instanceof Error ? err.message : "Operation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setRevertingEmail(false);
    }
  }

  const domains = domainsQuery.data?.domains ?? [];
  const emailConfig = emailQuery.data?.config;

  const domainColumns: DataTableColumn<CustomDomainDto>[] = [
    {
      key: "hostname",
      header: "Hostname",
      cell: (row) => (
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-medium text-fg">{row.hostname}</span>
          {row.isPrimary ? <Badge variant="brand">Primary</Badge> : null}
        </div>
      ),
    },
    {
      key: "provider",
      header: "Provider",
      cell: (row) => <span className="text-xs uppercase text-muted">{row.provider}</span>,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => domainStatusBadge(row.status),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      cell: (row) => (
        <div className="flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setExpandedDomainId(expandedDomainId === row.id ? null : row.id)}
          >
            {expandedDomainId === row.id ? "Hide DNS" : "DNS Records"}
          </Button>
          {isOrgAdmin ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                loading={verifyingDomainId === row.id}
                onClick={() => void handleVerifyDomain(row)}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Verify DNS
              </Button>
              {row.status === "ACTIVE" && !row.isPrimary ? (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={promotingDomainId === row.id}
                  onClick={() => void handleSetPrimary(row)}
                >
                  <Star className="h-3.5 w-3.5" aria-hidden="true" />
                  Set Primary
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="danger"
                onClick={() => setDomainToDelete(row)}
                aria-label={`Remove ${row.hostname}`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </>
          ) : null}
        </div>
      ),
    },
  ];

  const expandedDomain = domains.find((d) => d.id === expandedDomainId) ?? null;

  function renderDnsTable(records: DnsInstructionRecord[]) {
    if (records.length === 0) {
      return <p className="text-xs text-muted">No DNS records available yet.</p>;
    }
    return (
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-surface-elevated text-muted">
            <tr>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Name / Host</th>
              <th className="px-3 py-2">Value</th>
              <th className="px-3 py-2">Purpose</th>
              <th className="px-3 py-2 text-right">Copy</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {records.map((rec, idx) => (
              <tr key={`${rec.type}-${rec.name}-${idx}`}>
                <td className="px-3 py-2 font-mono font-semibold text-fg">{rec.type}</td>
                <td className="px-3 py-2 font-mono text-fg break-all">{rec.name}</td>
                <td className="px-3 py-2 font-mono text-muted break-all">{rec.value}</td>
                <td className="px-3 py-2">
                  <Badge variant={rec.required ? "brand" : "neutral"}>
                    {rec.purpose} {rec.required ? "(required)" : "(advisory)"}
                  </Badge>
                </td>
                <td className="px-3 py-2 text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void copyText(`${rec.type} value`, rec.value)}
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const domainVerification = domainVerificationQuery.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-fg">Domains &amp; White-Label Delivery</h1>
        <p className="mt-1 text-sm text-muted">
          Verify your organization domain for a public trust badge, or configure custom CNAME
          domains, portal branding, and custom email sending.
        </p>
      </div>

      {/* Section 0: Free Standalone Organization Domain Verification (Trust Badge) */}
      <section
        data-testid="org-domain-verification-card"
        className="rounded-xl border border-border bg-surface p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-brand" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold text-fg">
                Organization Domain Verification (Trust Badge)
              </h2>
              <p className="text-xs text-muted">
                Free on every plan. Prove ownership of your organization domain via DNS TXT to earn
                the Verified Domain badge on public credential portals and lift new-organization
                email velocity ramps.
              </p>
            </div>
          </div>
          {domainVerification?.verifiedDomain ? (
            <Badge variant="success" data-testid="trust-badge-verified-status">
              Verified Domain · {domainVerification.verifiedDomain}
            </Badge>
          ) : (
            <Badge variant="neutral" data-testid="trust-badge-unverified-status">
              Self-Declared Issuer
            </Badge>
          )}
        </div>

        {domainVerification?.verifiedDomain ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-xs text-fg">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>
              Public credentials issued by this organization display{" "}
              <strong>Verified Domain · {domainVerification.verifiedDomain}</strong> (verified via{" "}
              {verifiedDomainSourceLabel(domainVerification.verifiedDomainSource)}).
            </span>
          </div>
        ) : null}

        {isOrgAdmin ? (
          <form onSubmit={handleInitTrustDomain} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[260px] flex-1">
              <Input
                label="Organization domain to verify"
                placeholder="acme.edu"
                value={trustDomainInput}
                onChange={(e) => setTrustDomainInput(e.target.value)}
                hint="Personal freemail providers (such as gmail.com) are not eligible."
                required
              />
            </div>
            <Button
              type="submit"
              loading={initializingTrustDomain}
              data-testid="init-trust-domain-button"
            >
              Generate DNS TXT Token
            </Button>
          </form>
        ) : null}

        {isOrgAdmin &&
        domainVerification?.pendingDomain &&
        domainVerification.txtHost &&
        domainVerification.txtValue ? (
          <div
            data-testid="trust-domain-pending-dns"
            className="rounded-lg border border-border bg-bg p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-fg">
                Pending DNS TXT verification for{" "}
                <span className="font-mono">{domainVerification.pendingDomain}</span>
              </h3>
              <Button
                type="button"
                size="sm"
                variant="primary"
                loading={verifyingTrustDomain}
                onClick={() => void handleVerifyTrustDomain()}
                data-testid="verify-trust-domain-button"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Verify TXT Record
              </Button>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-surface-elevated text-muted">
                  <tr>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Host / Name</th>
                    <th className="px-3 py-2">Value</th>
                    <th className="px-3 py-2 text-right">Copy</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="px-3 py-2 font-mono font-semibold text-fg">TXT</td>
                    <td className="px-3 py-2 font-mono text-fg break-all">
                      {domainVerification.txtHost}
                    </td>
                    <td className="px-3 py-2 font-mono text-muted break-all">
                      {domainVerification.txtValue}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void copyText("TXT value", domainVerification.txtValue ?? "")
                        }
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy
                      </Button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </section>

      {/* Section 1: Custom Domains */}
      <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="h-5 w-5 text-brand" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-fg">Custom Domains</h2>
          </div>
          {domainsQuery.data ? (
            <Badge variant="neutral">
              Provider: {domainsQuery.data.activeProvider.toUpperCase()} · Target:{" "}
              {domainsQuery.data.cnameTarget}
            </Badge>
          ) : null}
        </div>

        {isOrgAdmin ? (
          <form onSubmit={handleAddDomain} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[260px] flex-1">
              <Input
                label="Custom domain hostname"
                placeholder="certs.acme.edu"
                value={newHostname}
                onChange={(e) => setNewHostname(e.target.value)}
                required
              />
            </div>
            <Button type="submit" loading={addingDomain}>
              Add Domain
            </Button>
          </form>
        ) : null}

        <DataTable
          columns={domainColumns}
          data={domains}
          rowKey={(row) => row.id}
          loading={domainsQuery.isLoading}
          emptyState={
            <EmptyState
              icon={<Globe className="h-6 w-6" aria-hidden="true" />}
              title="No custom domains yet"
              description="Add a CNAME hostname (such as certs.yourcompany.com) to serve white-labeled credentials and root did:web documents."
            />
          }
        />

        {expandedDomain ? (
          <div className="rounded-lg border border-border bg-bg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-fg">
                DNS Instructions for <span className="font-mono">{expandedDomain.hostname}</span>
              </h3>
              {domainStatusBadge(expandedDomain.status)}
            </div>
            {expandedDomain.lastError ? (
              <p role="alert" className="text-xs text-danger">
                {expandedDomain.lastError}
              </p>
            ) : null}
            {renderDnsTable(expandedDomain.dnsRecords)}
          </div>
        ) : null}
      </section>

      {/* Section 2: White-Label Branding */}
      <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Palette className="h-5 w-5 text-brand" aria-hidden="true" />
          <h2 className="text-lg font-semibold text-fg">White-Label Branding</h2>
        </div>

        <form onSubmit={handleSaveBranding} className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Input
              label="Logo URL"
              placeholder="https://cdn.acme.edu/logo.png"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              disabled={!isOrgAdmin}
            />
            <Input
              label="Favicon URL"
              placeholder="https://cdn.acme.edu/favicon.ico"
              value={faviconUrl}
              onChange={(e) => setFaviconUrl(e.target.value)}
              disabled={!isOrgAdmin}
            />
            <Input
              label="Issuer Website URL"
              placeholder="https://acme.edu"
              value={issuerWebsiteUrl}
              onChange={(e) => setIssuerWebsiteUrl(e.target.value)}
              disabled={!isOrgAdmin}
            />
            <Input
              label="Portal Support Email"
              type="email"
              placeholder="credentials@acme.edu"
              value={portalSupportEmail}
              onChange={(e) => setPortalSupportEmail(e.target.value)}
              disabled={!isOrgAdmin}
            />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-xs font-medium text-fg">
                <input
                  type="checkbox"
                  checked={useCustomColor}
                  onChange={(e) => setUseCustomColor(e.target.checked)}
                  disabled={!isOrgAdmin}
                  className="h-4 w-4 rounded border-border"
                />
                Use custom brand primary color
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Brand color picker"
                  value={
                    /^#[0-9a-fA-F]{6}$/.test(brandPrimaryColor) ? brandPrimaryColor : "#4f46e5"
                  }
                  onChange={(e) => {
                    setBrandPrimaryColor(e.target.value);
                    setUseCustomColor(true);
                  }}
                  disabled={!isOrgAdmin}
                  className="h-9 w-12 cursor-pointer rounded border border-border bg-bg p-1"
                />
                <div className="flex-1">
                  <Input
                    aria-label="Brand primary hex color"
                    placeholder="#4f46e5"
                    value={useCustomColor ? brandPrimaryColor : ""}
                    onChange={(e) => {
                      setBrandPrimaryColor(e.target.value);
                      setUseCustomColor(e.target.value.trim().length > 0);
                    }}
                    disabled={!isOrgAdmin}
                  />
                </div>
              </div>
            </div>
            <Input
              label="Portal Footer Text"
              placeholder="© 2026 Acme University. All rights reserved."
              maxLength={280}
              value={portalFooterText}
              onChange={(e) => setPortalFooterText(e.target.value)}
              disabled={!isOrgAdmin}
            />
            <Input
              label="LinkedIn Organization ID (Optional)"
              placeholder="1441"
              hint="Numeric LinkedIn Company ID so 1-click Add to Profile links your official company page and logo."
              maxLength={20}
              value={linkedinOrganizationId}
              onChange={(e) => setLinkedinOrganizationId(e.target.value)}
              disabled={!isOrgAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <label
              className={`flex items-center gap-2 text-sm ${
                canHideCredifyBranding ? "text-fg" : "text-muted"
              }`}
            >
              <input
                type="checkbox"
                checked={canHideCredifyBranding ? hideCredifyBranding : false}
                onChange={(e) => setHideCredifyBranding(e.target.checked)}
                disabled={!isOrgAdmin || !canHideCredifyBranding}
                className="h-4 w-4 rounded border-border"
              />
              <span>Hide &ldquo;Powered by Credify&rdquo; badge on recipient portals</span>
              {!canHideCredifyBranding ? <Badge variant="neutral">Upgrade Required</Badge> : null}
            </label>
            {!canHideCredifyBranding ? (
              <p className="pl-6 text-xs text-muted">
                Your current Cloud plan includes Credify attribution on portals and emails.{" "}
                <Link href="/billing" className="font-medium text-brand underline">
                  Upgrade on Billing
                </Link>{" "}
                to remove Credify branding.
              </p>
            ) : null}
          </div>

          {isOrgAdmin ? (
            <div>
              <Button type="submit" loading={savingBranding}>
                Save Branding
              </Button>
            </div>
          ) : null}
        </form>
      </section>

      {/* Section 3: Custom Email Delivery Wizard */}
      {canReadEmail ? (
        <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Mail className="h-5 w-5 text-brand" aria-hidden="true" />
              <h2 className="text-lg font-semibold text-fg">Custom Email Delivery</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={emailConfig?.activeMode === "PLATFORM_DEFAULT" ? "neutral" : "success"}
              >
                Active: {activeEmailModeLabel(emailConfig?.activeMode ?? "PLATFORM_DEFAULT")}
              </Badge>
              {emailConfig && emailConfig.verificationStatus !== "UNVERIFIED" ? (
                <Badge
                  variant={
                    emailConfig.verificationStatus === "VERIFIED"
                      ? "success"
                      : emailConfig.verificationStatus === "FAILED"
                        ? "danger"
                        : "warning"
                  }
                >
                  {emailConfig.verificationStatus}
                </Badge>
              ) : null}
              {isOrgAdmin &&
              emailConfig &&
              (emailConfig.activeMode !== "PLATFORM_DEFAULT" ||
                emailConfig.configuredMode !== "PLATFORM_DEFAULT") ? (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={revertingEmail}
                  onClick={() => void handleRevertEmail(false)}
                >
                  Revert to Platform Default
                </Button>
              ) : null}
            </div>
          </div>

          {emailConfig?.lastError ? (
            <p
              role="alert"
              className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger"
            >
              {emailConfig.lastError}
            </p>
          ) : null}

          <div className="flex gap-2 border-b border-border pb-2">
            <Button
              size="sm"
              variant={emailTab === "smtp" ? "primary" : "ghost"}
              onClick={() => setEmailTab("smtp")}
            >
              Custom SMTP
            </Button>
            <Button
              size="sm"
              variant={emailTab === "ses" ? "primary" : "ghost"}
              onClick={() => setEmailTab("ses")}
            >
              AWS SESv2 Easy DKIM
            </Button>
          </div>

          {emailTab === "smtp" ? (
            <form onSubmit={handleSaveSmtp} className="space-y-4">
              <div className="grid gap-4 md:grid-cols-3">
                <Input
                  label="SMTP Host"
                  placeholder="smtp.acme.edu"
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  disabled={!isOrgAdmin}
                  required
                />
                <Input
                  label="SMTP Port"
                  type="number"
                  min={1}
                  max={65535}
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  disabled={!isOrgAdmin}
                  required
                />
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-sm text-fg">
                    <input
                      type="checkbox"
                      checked={smtpSecure}
                      onChange={(e) => setSmtpSecure(e.target.checked)}
                      disabled={!isOrgAdmin}
                      className="h-4 w-4 rounded border-border"
                    />
                    Implicit TLS (port 465)
                  </label>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <Input
                  label="SMTP Username (optional)"
                  value={smtpUsername}
                  onChange={(e) => setSmtpUsername(e.target.value)}
                  disabled={!isOrgAdmin}
                />
                <Input
                  label={
                    emailConfig?.hasSmtpPassword
                      ? "SMTP Password (stored — leave blank to keep)"
                      : "SMTP Password (optional)"
                  }
                  type="password"
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  disabled={!isOrgAdmin}
                />
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                <Input
                  label="From Name"
                  placeholder="Acme University Credentials"
                  value={smtpFromName}
                  onChange={(e) => setSmtpFromName(e.target.value)}
                  disabled={!isOrgAdmin}
                  required
                />
                <Input
                  label="From Address"
                  type="email"
                  placeholder="credentials@acme.edu"
                  value={smtpFromAddress}
                  onChange={(e) => setSmtpFromAddress(e.target.value)}
                  disabled={!isOrgAdmin}
                  required
                />
                <Input
                  label="Reply-To (optional)"
                  type="email"
                  placeholder="support@acme.edu"
                  value={smtpReplyTo}
                  onChange={(e) => setSmtpReplyTo(e.target.value)}
                  disabled={!isOrgAdmin}
                />
              </div>

              {isOrgAdmin ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="submit" loading={savingSmtp}>
                    Save SMTP Settings
                  </Button>
                  {emailConfig?.configuredMode === "CUSTOM_SMTP" && emailConfig.smtpHost ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setTestModalOpen(true)}
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Send Test Email &amp; Activate
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </form>
          ) : (
            <div className="space-y-4">
              {emailConfig && !emailConfig.sesDkimAvailable ? (
                <div className="rounded-lg border border-border bg-bg p-4 text-sm text-muted">
                  AWS SESv2 Easy DKIM is currently unavailable because{" "}
                  <code className="font-mono text-fg">AWS_SES_REGION</code> (or{" "}
                  <code className="font-mono text-fg">AWS_REGION</code>) is not configured on the
                  backend. Configure AWS SES credentials or use the Custom SMTP tab instead.
                </div>
              ) : (
                <>
                  <form onSubmit={handleInitSes} className="space-y-4">
                    <div className="grid gap-4 md:grid-cols-2">
                      <Input
                        label="Sender Domain"
                        placeholder="mail.acme.edu"
                        value={sesDomain}
                        onChange={(e) => setSesDomain(e.target.value)}
                        disabled={!isOrgAdmin}
                        required
                      />
                      <Input
                        label="From Name"
                        placeholder="Acme University"
                        value={sesFromName}
                        onChange={(e) => setSesFromName(e.target.value)}
                        disabled={!isOrgAdmin}
                        required
                      />
                      <Input
                        label="From Address (must match sender domain)"
                        type="email"
                        placeholder="certs@mail.acme.edu"
                        value={sesFromAddress}
                        onChange={(e) => setSesFromAddress(e.target.value)}
                        disabled={!isOrgAdmin}
                        required
                      />
                      <Input
                        label="Reply-To (optional)"
                        type="email"
                        placeholder="support@acme.edu"
                        value={sesReplyTo}
                        onChange={(e) => setSesReplyTo(e.target.value)}
                        disabled={!isOrgAdmin}
                      />
                    </div>
                    {isOrgAdmin ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <Button type="submit" loading={initializingSes}>
                          Initialize SESv2 DKIM
                        </Button>
                        {emailConfig?.configuredMode === "SES_DKIM" && emailConfig.sesDomain ? (
                          <Button
                            type="button"
                            variant="secondary"
                            loading={verifyingSes}
                            onClick={() => void handleVerifySes()}
                          >
                            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                            Verify DKIM Status
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </form>

                  {emailConfig && emailConfig.dkimRecords.length > 0 ? (
                    <div className="space-y-2">
                      <h3 className="text-sm font-semibold text-fg">
                        Required Ownership &amp; Easy DKIM DNS Records
                      </h3>
                      {renderDnsTable(emailConfig.dkimRecords)}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          )}
        </section>
      ) : null}

      {/* Remove Custom Domain Confirmation Dialog */}
      <Dialog
        open={domainToDelete !== null}
        onClose={() => setDomainToDelete(null)}
        title="Remove custom domain"
        description={
          domainToDelete
            ? `Remove ${domainToDelete.hostname}? Visitors will no longer be able to resolve credentials or /.well-known/did.json on this host.`
            : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setDomainToDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deletingDomain}
              onClick={() => void handleDeleteDomain()}
            >
              Remove Domain
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          If this was your primary domain, your issuer DID will revert to the platform path-based
          DID until another verified domain is promoted.
        </p>
      </Dialog>

      {/* Test SMTP Delivery Dialog */}
      <Dialog
        open={testModalOpen}
        onClose={() => setTestModalOpen(false)}
        title="Test & Activate Custom SMTP"
        description="Send a real test email through your configured SMTP server. Upon success, Custom SMTP becomes your active sender."
      >
        <form onSubmit={handleSendTestSmtp} className="space-y-4">
          <Input
            label="Test recipient email"
            type="email"
            placeholder="admin@acme.edu"
            value={testRecipientEmail}
            onChange={(e) => setTestRecipientEmail(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setTestModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={testingSmtp}>
              Send Test Email
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
