import type { CredentialVisibility } from "@credify/helpers";

export interface OrganizationBrandingSource {
  name: string;
  logoUrl?: string | null;
  logoStorageKey?: string | null;
  brandPrimaryColor?: string | null;
  faviconUrl?: string | null;
  hideCredifyBranding?: boolean;
  issuerWebsiteUrl?: string | null;
  portalSupportEmail?: string | null;
  portalFooterText?: string | null;
  linkedinOrganizationId?: string | null;
  defaultLocale?: string | null;
  searchEngineIndexing?: boolean | null;
}

export interface WorkspaceBrandingOverrides {
  displayName?: string | null;
  logoUrl?: string | null;
  logoStorageKey?: string | null;
  brandPrimaryColor?: string | null;
  faviconUrl?: string | null;
  issuerWebsiteUrl?: string | null;
  portalSupportEmail?: string | null;
  portalFooterText?: string | null;
  linkedinOrganizationId?: string | null;
  defaultLocale?: string | null;
  searchEngineIndexing?: boolean | null;
}

export interface EffectiveBranding {
  displayName: string;
  logoUrl: string | null;
  logoStorageKey: string | null;
  brandPrimaryColor: string | null;
  faviconUrl: string | null;
  hideCredifyBranding: boolean;
  issuerWebsiteUrl: string | null;
  portalSupportEmail: string | null;
  portalFooterText: string | null;
  linkedinOrganizationId: string | null;
  defaultLocale: string;
  searchEngineIndexing: boolean;
}

/**
 * Resolves effective branding for an Organization + optional Workspace override (F043 §4.4).
 * Null/undefined workspace fields inherit from Organization.
 */
export function resolveEffectiveBranding(
  organization: OrganizationBrandingSource,
  workspace?: WorkspaceBrandingOverrides | null,
): EffectiveBranding {
  return {
    displayName: workspace?.displayName ?? organization.name,
    logoUrl: workspace?.logoUrl ?? organization.logoUrl ?? null,
    logoStorageKey: workspace?.logoStorageKey ?? organization.logoStorageKey ?? null,
    brandPrimaryColor: workspace?.brandPrimaryColor ?? organization.brandPrimaryColor ?? null,
    faviconUrl: workspace?.faviconUrl ?? organization.faviconUrl ?? null,
    hideCredifyBranding: organization.hideCredifyBranding ?? false,
    issuerWebsiteUrl: workspace?.issuerWebsiteUrl ?? organization.issuerWebsiteUrl ?? null,
    portalSupportEmail: workspace?.portalSupportEmail ?? organization.portalSupportEmail ?? null,
    portalFooterText: workspace?.portalFooterText ?? organization.portalFooterText ?? null,
    linkedinOrganizationId:
      workspace?.linkedinOrganizationId ?? organization.linkedinOrganizationId ?? null,
    defaultLocale: workspace?.defaultLocale ?? organization.defaultLocale ?? "en",
    searchEngineIndexing:
      workspace?.searchEngineIndexing ?? organization.searchEngineIndexing ?? true,
  };
}

/**
 * Resolves effective search engine indexing policy (F043 §4.5).
 * Non-PUBLIC credentials always resolve to false.
 * PUBLIC credentials cascade: achievement -> workspace -> organization -> true.
 */
export function resolveEffectiveSearchEngineIndexing(
  visibility: CredentialVisibility,
  organizationIndexing?: boolean | null,
  workspaceIndexing?: boolean | null,
  achievementIndexing?: boolean | null,
): boolean {
  if (visibility !== "PUBLIC") {
    return false;
  }
  return achievementIndexing ?? workspaceIndexing ?? organizationIndexing ?? true;
}
