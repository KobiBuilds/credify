import type { Page } from "@playwright/test";

/**
 * Switches Credify's active theme (`[data-theme="dark"]`) and waits for all finite
 * CSS transitions (`transition-colors`, etc.) to settle before running axe-core contrast scans.
 */
export async function setE2eTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.evaluate(async (target) => {
    document.documentElement.classList.toggle("dark", target === "dark");
    document.documentElement.dataset.theme = target;
    // Force style recalculation and wait two frames so CSS transitions register
    void document.documentElement.offsetHeight;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const transitions = document
      .getAnimations()
      .filter((anim) => typeof CSSTransition !== "undefined" && anim instanceof CSSTransition);
    for (const transition of transitions) {
      transition.finish();
    }
    await Promise.all(transitions.map((t) => t.finished.catch(() => undefined)));
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }, theme);
}
