"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { GraduationCap, ShieldAlert } from "lucide-react";
import {
  ApiError,
  Button,
  Input,
  Select,
  completeLtiDeepLink,
  useLtiDeepLinkSession,
  useVariables,
} from "@credify/react-shared";

function isSafeDeepLinkReturnUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return true;
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export default function LtiDeepLinkPickerPage() {
  const { apiBaseUrl } = useVariables();
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [minimumScorePct, setMinimumScorePct] = useState("");
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submission, setSubmission] = useState<{ returnUrl: string; jwt: string } | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawHash = window.location.hash.replace(/^#/, "");
    const params = new URLSearchParams(rawHash);
    const token = params.get("session")?.trim();
    if (token) {
      setSessionToken(token);
      // Strip sensitive session token from URL bar immediately (F016 §4.4)
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
  }, []);

  const sessionQuery = useLtiDeepLinkSession(sessionToken);
  const session = sessionQuery.data;

  useEffect(() => {
    if (session && !selectedTemplateId && session.templates.length > 0) {
      setSelectedTemplateId(session.templates[0]!.id);
    }
  }, [session, selectedTemplateId]);

  useEffect(() => {
    if (submission && formRef.current) {
      formRef.current.submit();
    }
  }, [submission]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!sessionToken || !session) return;

    const templateId = selectedTemplateId || session.templates[0]?.id;
    if (!templateId) {
      setSubmitError("Select a credential template before linking.");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const parsedScore =
        minimumScorePct.trim().length > 0 ? Number.parseInt(minimumScorePct.trim(), 10) : null;
      const res = await completeLtiDeepLink(
        sessionToken,
        {
          templateId,
          minimumScorePct: Number.isNaN(parsedScore ?? NaN) ? null : parsedScore,
          title: title.trim() || undefined,
        },
        apiBaseUrl,
      );

      if (!isSafeDeepLinkReturnUrl(res.deepLinkReturnUrl)) {
        setSubmitError("LMS deep_link_return_url failed client-side protocol safety validation.");
        return;
      }

      setSubmission({ returnUrl: res.deepLinkReturnUrl, jwt: res.jwt });
    } catch (err) {
      setSubmitError(
        err instanceof ApiError ? err.message : "Unable to complete LTI Deep Linking.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!sessionToken) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-border bg-surface p-6 text-center shadow-sm">
        <ShieldAlert className="mx-auto h-8 w-8 text-warning" aria-hidden="true" />
        <h1 className="mt-3 text-lg font-semibold text-fg">Missing LTI Deep Linking Session</h1>
        <p className="mt-2 text-sm text-muted">
          Launch Credify from your LMS course assignment or module picker to link a credential
          template.
        </p>
      </div>
    );
  }

  if (sessionQuery.isLoading || (!session && !sessionQuery.error)) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-border bg-surface p-6 text-center shadow-sm">
        <p className="text-sm text-muted">Loading workspace templates for LTI Deep Linking…</p>
      </div>
    );
  }

  if (sessionQuery.error || !session) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-danger/30 bg-surface p-6 text-center shadow-sm">
        <ShieldAlert className="mx-auto h-8 w-8 text-danger" aria-hidden="true" />
        <h1 className="mt-3 text-lg font-semibold text-fg">LTI Session Expired</h1>
        <p className="mt-2 text-sm text-muted">
          Please close this dialog and relaunch Credify Deep Linking from your LMS course.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-6">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-brand/10 p-2.5 text-brand">
          <GraduationCap className="h-6 w-6" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-fg">
            Link Credify Credential to Course
          </h1>
          <p className="mt-1 text-sm text-muted">
            Platform: <strong>{session.registrationName}</strong> · Course:{" "}
            <strong>{session.contextTitle || session.contextId}</strong>
          </p>
        </div>
      </div>

      {submitError ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger"
        >
          {submitError}
        </div>
      ) : null}

      {submission ? (
        <form
          ref={formRef}
          method="POST"
          action={submission.returnUrl}
          data-testid="lti-deep-link-return-form"
          className="space-y-3 text-center"
        >
          {/* Exact uppercase name="JWT" per 1EdTech LTI Deep Linking 2.0 §4.4.1 */}
          <input type="hidden" name="JWT" value={submission.jwt} />
          <p className="text-sm text-fg">Returning signed LTI Deep Linking response to your LMS…</p>
          <Button type="submit">Continue to LMS</Button>
        </form>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <Select
            label="Credential Template"
            value={selectedTemplateId}
            onChange={(e) => setSelectedTemplateId(e.target.value)}
            options={session.templates.map((t) => ({
              value: t.id,
              label: `${t.name} (${t.defaultAchievementName})`,
            }))}
          />
          <Input
            label="Minimum Grade Threshold % (Optional)"
            type="number"
            min={0}
            max={100}
            placeholder="e.g. 80"
            value={minimumScorePct}
            onChange={(e) => setMinimumScorePct(e.target.value)}
          />
          <Input
            label="LMS Link Title (Optional)"
            placeholder="Claim Verified Certificate"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <div className="flex justify-end pt-2">
            <Button type="submit" loading={submitting} disabled={session.templates.length === 0}>
              Attach Credential to Course
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
