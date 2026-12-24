// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import { PortalCredentialLookupForm } from "./portal-credential-lookup-form";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("PortalCredentialLookupForm (SEC-L7)", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    pushMock.mockReset();
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  async function mountForm() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<PortalCredentialLookupForm />);
    });
    const input = container.querySelector<HTMLInputElement>("input[name='credentialId']")!;
    const form = container.querySelector<HTMLFormElement>("form")!;
    return { input, form, container };
  }

  it("rejects invalid characters inline and navigates via GET router.push for valid Credential IDs", async () => {
    const { input, form, container: el } = await mountForm();
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;

    // 1. Invalid path traversal / script characters produce inline alert without navigation
    await act(async () => {
      nativeInputValueSetter.call(input, "../admin?x=1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(el.querySelector("[role='alert']")?.textContent).toContain("Credential IDs may only");

    // 2. Valid 12-char Base58 publicCode navigates via GET /c/<code>
    await act(async () => {
      nativeInputValueSetter.call(input, "  7xKpQ9mN2bR4  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(el.querySelector("[role='alert']")).toBeNull();
    expect(pushMock).toHaveBeenCalledWith("/c/7xKpQ9mN2bR4");

    // 3. Valid prefixed crd_ ID alias navigates via GET /c/<crd_...>
    await act(async () => {
      nativeInputValueSetter.call(input, "crd_0196f8a2b3c47abc8def012345");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(el.querySelector("[role='alert']")).toBeNull();
    expect(pushMock).toHaveBeenCalledWith("/c/crd_0196f8a2b3c47abc8def012345");
  });
});
