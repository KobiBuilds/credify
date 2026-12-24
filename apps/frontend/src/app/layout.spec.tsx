import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "x-nonce": "test-nonce" })),
}));

vi.mock("./globals.css", () => ({}));

import RootLayout from "./layout";

function extractVariableContextProps(element: unknown): Record<string, unknown> {
  // RootLayout returns <html> -> [head, body] -> VariableContextComponent
  const htmlEl = element as {
    props: { children: Array<{ props: { children: { props: Record<string, unknown> } } }> };
  };
  const bodyEl = htmlEl.props.children[1]!;
  return bodyEl.props.children.props;
}

describe("RootLayout SSR support channel validation (F029 AC-6)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("injects validated HTTPS supportUrl and supportEmail in production and rejects http:// or unsafe values", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUPPORT_URL", "https://support.example.com/help");
    vi.stubEnv("SUPPORT_EMAIL", "support@example.com");

    const okTree = await RootLayout({ children: null });
    const okProps = extractVariableContextProps(okTree);
    expect(okProps.supportUrl).toBe("https://support.example.com/help");
    expect(okProps.supportEmail).toBe("support@example.com");

    // Production MUST reject http:// SUPPORT_URL and mailto: injection SUPPORT_EMAIL
    vi.stubEnv("SUPPORT_URL", "http://insecure.example.com/help");
    vi.stubEnv("SUPPORT_EMAIL", "help@example.com?cc=evil@example.com");

    const blockedTree = await RootLayout({ children: null });
    const blockedProps = extractVariableContextProps(blockedTree);
    expect(blockedProps.supportUrl).toBeNull();
    expect(blockedProps.supportEmail).toBeNull();
  });

  it("permits http:// SUPPORT_URL in non-production while blocking javascript: and raw control chars", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SUPPORT_URL", "http://localhost:8080/support");
    vi.stubEnv("SUPPORT_EMAIL", "\nhelp@example.com");

    const devTree = await RootLayout({ children: null });
    const devProps = extractVariableContextProps(devTree);
    expect(devProps.supportUrl).toBe("http://localhost:8080/support");
    expect(devProps.supportEmail).toBeNull();

    vi.stubEnv("SUPPORT_URL", "javascript:alert(1)");
    const xssTree = await RootLayout({ children: null });
    expect(extractVariableContextProps(xssTree).supportUrl).toBeNull();
  });
});

describe("RootLayout SSR PLG marketingUrl & showRuntimeDiagnostics (F037)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults marketingUrl to FRONTEND_URL/register and validates explicit MARKETING_URL safely", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("FRONTEND_URL", "https://app.credify.example/");
    vi.stubEnv("MARKETING_URL", "");

    const defaultProps = extractVariableContextProps(await RootLayout({ children: null }));
    expect(defaultProps.marketingUrl).toBe("https://app.credify.example/register");

    vi.stubEnv("MARKETING_URL", "https://credify.example/signup?ref=portal");
    const validProps = extractVariableContextProps(await RootLayout({ children: null }));
    expect(validProps.marketingUrl).toBe("https://credify.example/signup?ref=portal");

    // Production rejects insecure http:// and credential-bearing MARKETING_URL, falling back safely
    vi.stubEnv("MARKETING_URL", "http://insecure.example/signup");
    const insecureProps = extractVariableContextProps(await RootLayout({ children: null }));
    expect(insecureProps.marketingUrl).toBe("https://app.credify.example/register");

    vi.stubEnv("MARKETING_URL", "https://user:pass@credify.example/signup");
    const credsProps = extractVariableContextProps(await RootLayout({ children: null }));
    expect(credsProps.marketingUrl).toBe("https://app.credify.example/register");
  });

  it("defaults showRuntimeDiagnostics to selfHosted (!BILLING_ENABLED) and respects explicit overrides", async () => {
    vi.stubEnv("BILLING_ENABLED", "false");
    vi.stubEnv("SHOW_RUNTIME_DIAGNOSTICS", "");
    expect(
      extractVariableContextProps(await RootLayout({ children: null })).showRuntimeDiagnostics,
    ).toBe(true);

    vi.stubEnv("BILLING_ENABLED", "true");
    vi.stubEnv("SHOW_RUNTIME_DIAGNOSTICS", "");
    expect(
      extractVariableContextProps(await RootLayout({ children: null })).showRuntimeDiagnostics,
    ).toBe(false);

    vi.stubEnv("SHOW_RUNTIME_DIAGNOSTICS", "true");
    expect(
      extractVariableContextProps(await RootLayout({ children: null })).showRuntimeDiagnostics,
    ).toBe(true);

    vi.stubEnv("BILLING_ENABLED", "false");
    vi.stubEnv("SHOW_RUNTIME_DIAGNOSTICS", "false");
    expect(
      extractVariableContextProps(await RootLayout({ children: null })).showRuntimeDiagnostics,
    ).toBe(false);
  });
});
