import type { LmsProviderId } from "@credify/helpers";

export interface LtiOidcLoginInput {
  authLoginUrl: string;
  clientId: string;
  targetLinkUri: string;
  loginHint: string;
  ltiMessageHint?: string | null;
  state: string;
  nonce: string;
}

export interface LtiVerifyLaunchInput {
  idToken: string;
  issuer: string;
  clientId: string;
  jwksUrl: string;
  expectedNonce: string;
  expectedTargetLinkUri: string;
}

export interface VerifiedLmsLaunchClaims {
  messageType: "LtiResourceLinkRequest" | "LtiDeepLinkingRequest";
  version: "1.3.0";
  deploymentId: string;
  sub: string;
  jti: string | null;
  nonce: string;
  name: string;
  email: string | null;
  roles: string[];
  context: {
    id: string;
    title: string | null;
    label: string | null;
  } | null;
  resourceLink: {
    id: string;
    title: string | null;
  } | null;
  custom: Record<string, string>;
  deepLinkingSettings: {
    deepLinkReturnUrl: string;
    data: string | null;
    acceptTypes: string[];
    acceptPresentationDocumentTargets: string[];
  } | null;
  agsEndpoint: {
    lineitem: string | null;
    lineitems: string | null;
    scope: string[];
  } | null;
}

export interface LtiDeepLinkContentItem {
  type: "ltiResourceLink";
  title: string;
  url: string;
  custom?: Record<string, string>;
}

export interface LtiDeepLinkSignInput {
  clientId: string;
  issuer: string;
  deploymentId: string;
  toolKeyKid: string;
  toolPrivateKeyPem: string;
  deepLinkReturnUrl: string;
  data?: string | null;
  contentItems: LtiDeepLinkContentItem[];
}

export interface LmsScoreFetchInput {
  issuer: string;
  authLoginUrl: string;
  authTokenUrl: string;
  jwksUrl: string;
  platformInstanceOrigin?: string | null;
  configuredLineItemUrl?: string | null;
  lineItemUrl: string;
  clientId: string;
  toolKeyKid: string;
  toolPrivateKeyPem: string;
  lmsUserSub: string;
}

export interface LmsWebhookVerifyInput {
  rawBody: Buffer | string;
  signatureHeader: string | undefined;
  webhookSecret: string;
  nowSeconds?: number;
}

export interface VerifiedLmsCompletionPayload {
  eventId: string;
  lmsUserSub: string;
  recipientEmail: string;
  recipientName: string;
  contextId?: string;
  scorePct?: number | null;
}

export interface LmsProvider {
  readonly id: LmsProviderId;
  generateRegistrationKeypair(): Promise<{
    kid: string;
    publicKeyJwk: Record<string, unknown>;
    privateKeyPem: string;
  }>;
  buildOidcAuthRedirectUrl(input: LtiOidcLoginInput): Promise<{ redirectUrl: string }>;
  verifyLaunchAssertion(input: LtiVerifyLaunchInput): Promise<VerifiedLmsLaunchClaims>;
  signDeepLinkingResponse(input: LtiDeepLinkSignInput): Promise<{ jwt: string }>;
  fetchLearnerScorePct(input: LmsScoreFetchInput): Promise<number | null>;
  verifyCompletionWebhook(input: LmsWebhookVerifyInput): VerifiedLmsCompletionPayload;
}
