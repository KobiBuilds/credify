// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VariableContextComponent, type DesignOverlayElement } from "@credify/react-shared";
import { StudioCanvasStage } from "./studio-canvas-stage";
import { DEFAULT_STUDIO_SAMPLE_DATA } from "./studio-types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("StudioCanvasStage Badge Legibility Preview (QA-002)", () => {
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

  it("composites scaled badge text overlays across 64px, 160px, and 512px legibility circles and omits placeholder org logo boxes", async () => {
    const elements: DesignOverlayElement[] = [
      {
        id: "el-title",
        type: "text",
        binding: "{{achievement_name}}",
        x: 112,
        y: 420,
        width: 800,
        height: 160,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 56,
        fontWeight: 700,
        color: "#ffffff",
        align: "center",
      },
      {
        id: "el-logo",
        type: "logo",
        x: 412,
        y: 160,
        width: 200,
        height: 120,
        objectFit: "contain",
      },
    ];

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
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
          version="1.0.0"
          supportUrl={null}
          supportEmail={null}
        >
          <StudioCanvasStage
            orgId="org-1"
            workspaceId="ws-1"
            apiBaseUrl="http://localhost:4000/api"
            allowLoopbackHttp={true}
            canManage={true}
            designKind="BADGE"
            widthPx={1024}
            heightPx={1024}
            transparentBg={true}
            starterKey={null}
            tintMode="ORG_BRAND"
            accentColorHex="#4F46E5"
            safeBgUrl={null}
            orgLogoUrl={null}
            elements={elements}
            selectedId={null}
            lockedIds={new Set()}
            canvasMode="sample"
            snapEnabled={true}
            zoomPct={100}
            sampleData={{
              ...DEFAULT_STUDIO_SAMPLE_DATA,
              achievementName: "Cloud Architect Badge",
            }}
            openPopover={null}
            onSelectElement={vi.fn()}
            onDoubleClickText={vi.fn()}
            onTogglePopover={vi.fn()}
            onZoomChange={vi.fn()}
            onPushUndoSnapshot={vi.fn()}
            onUpdateElementLive={vi.fn()}
            onInsertInlineAttribute={vi.fn()}
            onCenterHorizontal={vi.fn()}
            onMoveLayer={vi.fn()}
            onToggleLock={vi.fn()}
            onDuplicateLayer={vi.fn()}
            onDeleteLayer={vi.fn()}
          />
        </VariableContextComponent>,
      );
    });

    const strip = container.querySelector('[data-testid="badge-legibility-strip"]');
    expect(strip).not.toBeNull();

    for (const px of [64, 160, 512]) {
      const overlay = strip!.querySelector(`[data-testid="badge-legibility-overlay-${px}"]`);
      expect(overlay).not.toBeNull();
      expect(overlay!.textContent).toContain("Cloud Architect Badge");
      // Unuploaded org logo placeholder text must not pollute the legibility preview
      expect(overlay!.textContent).not.toContain("Org Logo");
    }

    // Interactive canvas empty Org Logo slot renders a subtle icon-only ghost outline (no clipped text)
    const ghostLogo = container.querySelector('[data-testid="canvas-logo-placeholder-el-logo"]');
    expect(ghostLogo).not.toBeNull();
    expect(ghostLogo!.textContent).toBe("");
  });
});
