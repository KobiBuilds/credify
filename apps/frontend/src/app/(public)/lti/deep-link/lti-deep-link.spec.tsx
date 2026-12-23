import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";
import { VariableContextComponent } from "@credify/react-shared";
import LtiDeepLinkPickerPage from "./page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("F016 /lti/deep-link picker page (AC-3, AC-6)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    window.history.replaceState({}, "", "/lti/deep-link#session=dl-jwt-123");
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("strips #session fragment, loads achievements without cookie refresh, and renders uppercase name=JWT return form", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/lti/deep-link/session")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer dl-jwt-123");
        return new Response(
          JSON.stringify({
            registrationId: "reg-1",
            registrationName: "Acme Canvas",
            organizationId: "org-1",
            workspaceId: "ws-1",
            contextId: "course-101",
            contextTitle: "Distributed Systems",
            deepLinkReturnUrl: "https://lms.acme.edu/deep_link/return",
            achievements: [
              {
                id: "ach-1",
                name: "Distributed Systems",
                description: "Mastery of distributed consensus.",
                achievementType: "Certificate",
                hasCertificate: true,
                hasBadge: true,
              },
            ],
            existingRules: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/lti/deep-link/complete")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        expect(body.achievementId).toBe("ach-1");
        return new Response(
          JSON.stringify({
            rule: { id: "rule-1" },
            deepLinkReturnUrl: "https://lms.acme.edu/deep_link/return",
            jwt: "signed-lti-dl-response-jwt",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const submitSpy = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(() => undefined);

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <VariableContextComponent
            mainUrl="http://localhost:3000"
            frontendUrl="http://localhost:3000"
            apiBaseUrl="http://localhost:4000/api"
            billingEnabled={false}
            selfHosted={true}
            disableRegistration={false}
            genericOauthEnabled={false}
            oauthDisplayName="SSO"
            storageProvider="local"
            version="0.1.0"
          >
            <LtiDeepLinkPickerPage />
          </VariableContextComponent>
        </SWRConfig>,
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Fragment stripped immediately on mount
    expect(window.location.hash).toBe("");
    expect(container.textContent).toContain("Acme Canvas");
    expect(container.textContent).toContain("Distributed Systems");

    const submitBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Attach Credential to Course"),
    )!;
    await act(async () => {
      submitBtn.click();
    });

    const returnForm = container.querySelector(
      'form[data-testid="lti-deep-link-return-form"]',
    ) as HTMLFormElement | null;
    expect(returnForm).not.toBeNull();
    expect(returnForm?.action).toBe("https://lms.acme.edu/deep_link/return");
    const jwtInput = returnForm?.querySelector('input[name="JWT"]') as HTMLInputElement | null;
    expect(jwtInput?.value).toBe("signed-lti-dl-response-jwt");
    expect(submitSpy).toHaveBeenCalledTimes(1);
  });
});
