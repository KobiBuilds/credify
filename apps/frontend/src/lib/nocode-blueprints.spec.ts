import { describe, expect, it } from "vitest";
import { CREDIFY_API_VERSION } from "@credify/helpers";
import {
  NOCODE_RECIPES,
  PLACEHOLDER_API_KEY,
  buildMakeBlueprintJson,
  buildN8nWorkflowJson,
  buildZapierWebhookRecipe,
} from "./nocode-blueprints";

describe("F037 No-Code Automation Blueprint Builders (n8n, Make, Zapier)", () => {
  it("generates valid secret-free n8n and Make JSON blueprints for all 4 recipes with achievementId and API version", () => {
    const apiBaseUrl = "https://api.credify.example.org/api";
    const achievementId = "ach_0196f8a2b3c47abc8def012345";

    expect(NOCODE_RECIPES.map((r) => r.id)).toEqual([
      "eventbrite",
      "luma",
      "stripe_checkout",
      "google_sheets",
    ]);

    for (const recipe of NOCODE_RECIPES) {
      const n8n = buildN8nWorkflowJson({
        recipeId: recipe.id,
        apiBaseUrl,
        achievementId,
        achievementName: "Cloud Architect",
      });
      const n8nRaw = JSON.stringify(n8n);
      expect(n8nRaw).toContain(`${apiBaseUrl}/v1/credentials`);
      expect(n8nRaw).toContain(achievementId);
      expect(n8nRaw).toContain(CREDIFY_API_VERSION);
      expect(n8nRaw).toContain(`Bearer ${PLACEHOLDER_API_KEY}`);
      expect(n8nRaw).not.toMatch(/cred_(live|test)_/);
      expect(Array.isArray(n8n.nodes)).toBe(true);

      const make = buildMakeBlueprintJson({
        recipeId: recipe.id,
        apiBaseUrl,
        achievementId,
        achievementName: "Cloud Architect",
      });
      const makeRaw = JSON.stringify(make);
      expect(makeRaw).toContain(`${apiBaseUrl}/v1/credentials`);
      expect(makeRaw).toContain(achievementId);
      expect(makeRaw).toContain(CREDIFY_API_VERSION);
      expect(makeRaw).toContain(`Bearer ${PLACEHOLDER_API_KEY}`);
      expect(makeRaw).not.toMatch(/cred_(live|test)_/);
      expect(Array.isArray(make.flow)).toBe(true);
    }

    const zapier = buildZapierWebhookRecipe({
      apiBaseUrl,
      achievementId,
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@example.org",
    });
    expect(zapier.url).toBe(`${apiBaseUrl}/v1/credentials`);
    expect(zapier.headers.Authorization).toBe(`Bearer ${PLACEHOLDER_API_KEY}`);
    expect(zapier.headers["Credify-Version"]).toBe(CREDIFY_API_VERSION);
    expect(zapier.body.achievementId).toBe(achievementId);
  });
});
