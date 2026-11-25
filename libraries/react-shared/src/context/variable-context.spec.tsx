import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { VariableContextComponent, loadVars, useVariables } from "./variable-context.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("VariableContextComponent", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    delete window.__CREDIFY_VARS__;
  });

  it("synchronously populates window.__CREDIFY_VARS__ before child mount useEffect fires", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    let capturedInMountEffect = "";
    let capturedFromHook = "";

    function ChildProbe() {
      const vars = useVariables();
      capturedFromHook = vars.apiBaseUrl;
      useEffect(() => {
        capturedInMountEffect = loadVars().apiBaseUrl;
      }, []);
      return null;
    }

    await act(async () => {
      root!.render(
        <VariableContextComponent
          mainUrl="https://certs.acme.edu"
          frontendUrl="https://certs.acme.edu"
          apiBaseUrl="https://certs.acme.edu/api"
          billingEnabled={false}
          selfHosted={true}
          genericOauthEnabled={false}
          oauthDisplayName="SSO"
          storageProvider="local"
          disableRegistration={false}
          version="0.1.0"
        >
          <ChildProbe />
        </VariableContextComponent>,
      );
    });

    expect(capturedFromHook).toBe("https://certs.acme.edu/api");
    expect(capturedInMountEffect).toBe("https://certs.acme.edu/api");
  });
});
