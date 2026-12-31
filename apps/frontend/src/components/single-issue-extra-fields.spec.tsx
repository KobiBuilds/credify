// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  SingleIssueExtraFields,
} from "./single-issue-extra-fields";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("SingleIssueExtraFields progressive disclosure", () => {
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
  });

  it("keeps Expires At & Send Email visible while collapsing Advanced Options by default with active count badge", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <SingleIssueExtraFields
          value={{
            ...INITIAL_SINGLE_ISSUE_EXTRA_STATE,
            externalId: "cohort-2026-1",
          }}
          onChange={vi.fn()}
          advancedSlotCount={1}
          advancedSlot={<div data-testid="custom-advanced-slot">Valid From</div>}
        />,
      );
    });

    expect(container.querySelector('[data-testid="single-issue-expires-at"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="single-issue-send-email"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="single-issue-external-id"]')).toBeNull();
    expect(container.querySelector('[data-testid="custom-advanced-slot"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="issue-advanced-options-count"]')?.textContent,
    ).toContain("2 set");

    const toggle = container.querySelector(
      '[data-testid="issue-advanced-options-toggle"]',
    ) as HTMLButtonElement | null;
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      toggle?.click();
    });

    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-testid="single-issue-external-id"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="single-issue-visibility"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="custom-advanced-slot"]')).not.toBeNull();
  });

  it("omits Scheduling hint when advancedSlot is absent and collapses again when resetSignal changes", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <SingleIssueExtraFields
          value={INITIAL_SINGLE_ISSUE_EXTRA_STATE}
          onChange={vi.fn()}
          resetSignal="ach_1"
        />,
      );
    });

    const toggle = container.querySelector(
      '[data-testid="issue-advanced-options-toggle"]',
    ) as HTMLButtonElement | null;
    expect(toggle?.textContent).toContain("Visibility, external ID & custom fields");
    expect(toggle?.textContent).not.toContain("Scheduling");

    act(() => {
      toggle?.click();
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-testid="single-issue-external-id"]')).not.toBeNull();

    // Changing resetSignal (e.g., modal close/reopen or switching credential target) collapses accordion
    act(() => {
      root?.render(
        <SingleIssueExtraFields
          value={INITIAL_SINGLE_ISSUE_EXTRA_STATE}
          onChange={vi.fn()}
          resetSignal="ach_2"
          advancedSlot={<div data-testid="slot-reopen">Valid From</div>}
        />,
      );
    });

    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="single-issue-external-id"]')).toBeNull();
    expect(toggle?.textContent).toContain("Scheduling, visibility, external ID & custom fields");
  });
});
