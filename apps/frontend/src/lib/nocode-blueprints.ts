import { CREDIFY_API_VERSION, trimTrailingSlashes } from "@credify/helpers";

export type NoCodeRecipeId = "eventbrite" | "luma" | "stripe_checkout" | "google_sheets";

export interface NoCodeRecipeMeta {
  id: NoCodeRecipeId;
  title: string;
  sourceApp: string;
  triggerLabel: string;
  description: string;
  n8nTriggerNodeType: string;
  makeTriggerModule: string;
  sampleNameExprN8n: string;
  sampleEmailExprN8n: string;
  sampleExternalIdExprN8n: string;
  sampleNameExprMake: string;
  sampleEmailExprMake: string;
  sampleExternalIdExprMake: string;
}

export const PLACEHOLDER_API_KEY = "YOUR_CREDIFY_API_KEY";

export const NOCODE_RECIPES: readonly NoCodeRecipeMeta[] = [
  {
    id: "eventbrite",
    title: "Eventbrite Attendee Checked In",
    sourceApp: "Eventbrite",
    triggerLabel: "Order / Attendee Check-In Webhook",
    description:
      "Automatically issue a verified attendance certificate when an attendee checks in at your Eventbrite event.",
    n8nTriggerNodeType: "n8n-nodes-base.eventbriteTrigger",
    makeTriggerModule: "eventbrite:watchAttendees",
    sampleNameExprN8n: "={{ $json.profile.name }}",
    sampleEmailExprN8n: "={{ $json.profile.email }}",
    sampleExternalIdExprN8n: "=eventbrite:{{ $json.id }}",
    sampleNameExprMake: "{{1.profile.name}}",
    sampleEmailExprMake: "{{1.profile.email}}",
    sampleExternalIdExprMake: "eventbrite:{{1.id}}",
  },
  {
    id: "luma",
    title: "Luma Guest Checked In",
    sourceApp: "Luma",
    triggerLabel: "Luma Guest Check-In Webhook",
    description:
      "Award a verifiable digital badge to Luma event guests as soon as they check in or complete registration.",
    n8nTriggerNodeType: "n8n-nodes-base.webhook",
    makeTriggerModule: "gateway:CustomWebHook",
    sampleNameExprN8n: "={{ $json.data.user_name }}",
    sampleEmailExprN8n: "={{ $json.data.user_email }}",
    sampleExternalIdExprN8n: "=luma:{{ $json.data.api_id }}",
    sampleNameExprMake: "{{1.data.user_name}}",
    sampleEmailExprMake: "{{1.data.user_email}}",
    sampleExternalIdExprMake: "luma:{{1.data.api_id}}",
  },
  {
    id: "stripe_checkout",
    title: "Stripe Checkout Completed",
    sourceApp: "Stripe Checkout",
    triggerLabel: "checkout.session.completed",
    description:
      "Issue a verified course or membership credential immediately after a customer finishes Stripe Checkout.",
    n8nTriggerNodeType: "n8n-nodes-base.stripeTrigger",
    makeTriggerModule: "stripe:watchEvents",
    sampleNameExprN8n: "={{ $json.data.object.customer_details.name }}",
    sampleEmailExprN8n: "={{ $json.data.object.customer_details.email }}",
    sampleExternalIdExprN8n: "=stripe:{{ $json.data.object.id }}",
    sampleNameExprMake: "{{1.data.object.customer_details.name}}",
    sampleEmailExprMake: "{{1.data.object.customer_details.email}}",
    sampleExternalIdExprMake: "stripe:{{1.data.object.id}}",
  },
  {
    id: "google_sheets",
    title: "Google Sheets Row Added",
    sourceApp: "Google Sheets",
    triggerLabel: "New Spreadsheet Row",
    description:
      "Turn any Google Sheet roster into automated OB 3.0 issuance whenever a new graduate row is appended.",
    n8nTriggerNodeType: "n8n-nodes-base.googleSheetsTrigger",
    makeTriggerModule: "google-sheets:watchRows",
    sampleNameExprN8n: "={{ $json.recipient_name }}",
    sampleEmailExprN8n: "={{ $json.recipient_email }}",
    sampleExternalIdExprN8n: "=sheet:{{ $json.row_number }}",
    sampleNameExprMake: "{{1.recipient_name}}",
    sampleEmailExprMake: "{{1.recipient_email}}",
    sampleExternalIdExprMake: "sheet:{{1.__ROW_NUMBER__}}",
  },
] as const;

export interface BlueprintBuilderInput {
  recipeId: NoCodeRecipeId;
  apiBaseUrl: string;
  achievementId: string;
  achievementName?: string;
}

export function buildCredentialsEndpointUrl(apiBaseUrl: string): string {
  return `${trimTrailingSlashes(apiBaseUrl)}/v1/credentials`;
}

export function buildN8nWorkflowJson(input: BlueprintBuilderInput): Record<string, unknown> {
  const recipe = NOCODE_RECIPES.find((r) => r.id === input.recipeId) ?? NOCODE_RECIPES[0]!;
  const endpointUrl = buildCredentialsEndpointUrl(input.apiBaseUrl);
  const resolvedAchievementId = input.achievementId.trim() || "ach_REPLACE_WITH_ACHIEVEMENT_ID";

  return {
    name: `Credify — ${recipe.title}`,
    nodes: [
      {
        id: "trigger-1",
        name: recipe.triggerLabel,
        type: recipe.n8nTriggerNodeType,
        typeVersion: 1,
        position: [240, 300],
        parameters:
          recipe.id === "luma"
            ? { path: "credify-luma-checkin", httpMethod: "POST" }
            : recipe.id === "stripe_checkout"
              ? { events: ["checkout.session.completed"] }
              : {},
      },
      {
        id: "credify-issue-1",
        name: "Issue Credify Credential",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [560, 300],
        parameters: {
          method: "POST",
          url: endpointUrl,
          sendHeaders: true,
          headerParameters: {
            parameters: [
              { name: "Authorization", value: `Bearer ${PLACEHOLDER_API_KEY}` },
              { name: "Credify-Version", value: CREDIFY_API_VERSION },
              { name: "Content-Type", value: "application/json" },
            ],
          },
          sendBody: true,
          specifyBody: "json",
          jsonBody: JSON.stringify(
            {
              achievementId: resolvedAchievementId,
              recipientName: recipe.sampleNameExprN8n,
              recipientEmail: recipe.sampleEmailExprN8n,
              externalId: recipe.sampleExternalIdExprN8n,
              sendRecipientEmail: true,
            },
            null,
            2,
          ),
        },
      },
    ],
    connections: {
      [recipe.triggerLabel]: {
        main: [[{ node: "Issue Credify Credential", type: "main", index: 0 }]],
      },
    },
    active: false,
    settings: { executionOrder: "v1" },
    meta: {
      templateAuthor: "Credify",
      achievementName: input.achievementName ?? null,
    },
  };
}

export function buildMakeBlueprintJson(input: BlueprintBuilderInput): Record<string, unknown> {
  const recipe = NOCODE_RECIPES.find((r) => r.id === input.recipeId) ?? NOCODE_RECIPES[0]!;
  const endpointUrl = buildCredentialsEndpointUrl(input.apiBaseUrl);
  const resolvedAchievementId = input.achievementId.trim() || "ach_REPLACE_WITH_ACHIEVEMENT_ID";

  return {
    name: `Credify — ${recipe.title}`,
    flow: [
      {
        id: 1,
        module: recipe.makeTriggerModule,
        version: 1,
        parameters: {},
        mapper: {},
        metadata: {
          designer: { x: 0, y: 0 },
          notes: recipe.description,
        },
      },
      {
        id: 2,
        module: "http:ActionSendData",
        version: 3,
        parameters: {
          handleErrors: false,
          useNewZLibDeCompress: true,
        },
        mapper: {
          url: endpointUrl,
          method: "post",
          headers: [
            { name: "Authorization", value: `Bearer ${PLACEHOLDER_API_KEY}` },
            { name: "Credify-Version", value: CREDIFY_API_VERSION },
            { name: "Content-Type", value: "application/json" },
          ],
          bodyType: "raw",
          contentType: "application/json",
          parseResponse: true,
          data: JSON.stringify(
            {
              achievementId: resolvedAchievementId,
              recipientName: recipe.sampleNameExprMake,
              recipientEmail: recipe.sampleEmailExprMake,
              externalId: recipe.sampleExternalIdExprMake,
              sendRecipientEmail: true,
            },
            null,
            2,
          ),
        },
        metadata: {
          designer: { x: 300, y: 0 },
          achievementName: input.achievementName ?? null,
        },
      },
    ],
    metadata: {
      instant: recipe.id !== "google_sheets",
      version: 1,
      scenario: {
        roundtrips: 1,
        maxErrors: 3,
        autoCommit: true,
      },
    },
  };
}

export function buildZapierWebhookRecipe(input: {
  apiBaseUrl: string;
  achievementId: string;
  recipientName: string;
  recipientEmail: string;
}): {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  return {
    url: buildCredentialsEndpointUrl(input.apiBaseUrl),
    headers: {
      Authorization: `Bearer ${PLACEHOLDER_API_KEY}`,
      "Credify-Version": CREDIFY_API_VERSION,
      "Content-Type": "application/json",
    },
    body: {
      achievementId: input.achievementId.trim() || "ach_REPLACE_WITH_ACHIEVEMENT_ID",
      recipientName: input.recipientName.trim() || "Ada Lovelace",
      recipientEmail: input.recipientEmail.trim() || "ada@example.org",
      sendRecipientEmail: true,
    },
  };
}
