// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VariableContextComponent } from "@credify/react-shared";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const verifyEmailMock = vi.fn();
const globalMutateMock = vi.fn(async () => undefined);

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("token=strict-mode-single-use-token"),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("swr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("swr")>();
  return {
    ...actual,
    useSWRConfig: () => ({ mutate: globalMutateMock }),
  };
});

vi.mock("@credify/react-shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@credify/react-shared")>();
  return {
    ...actual,
    verifyEmail: (...args: unknown[]) => verifyEmailMock(...args),
  };
});

import VerifyEmailPage from "./page";

describe("VerifyEmailPage (F036 §4.3 StrictMode single-use token safety)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    verifyEmailMock.mockReset();
    globalMutateMock.mockClear();
  });

  it("submits single-use verification token exactly once under React StrictMode and displays verified state", async () => {
    let callCount = 0;
    verifyEmailMock.mockImplementation(async () => {
      callCount += 1;
      if (callCount > 1) {
        throw new Error("INVALID_EMAIL_VERIFICATION_TOKEN");
      }
      return { verified: true, email: "founder@acme.edu" };
    });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <StrictMode>
          <VariableContextComponent
            mainUrl="http://localhost:3000"
            frontendUrl="http://localhost:3000"
            apiBaseUrl="http://localhost:4000/api"
            billingEnabled={false}
            selfHosted={true}
            genericOauthEnabled={false}
            oauthDisplayName="SSO"
            storageProvider="local"
            disableRegistration={false}
            version="1.0.0-test"
            supportUrl={null}
            supportEmail={null}
            turnstileSiteKey={null}
          >
            <VerifyEmailPage />
          </VariableContextComponent>
        </StrictMode>,
      );
    });

    // Flush microtasks for promise resolution + globalMutate
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(verifyEmailMock).toHaveBeenCalledTimes(1);
    expect(verifyEmailMock).toHaveBeenCalledWith(
      { token: "strict-mode-single-use-token" },
      "http://localhost:4000/api",
    );
    expect(container.querySelector('[data-testid="verify-email-success"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="verify-email-error"]')).toBeNull();
  });
});
