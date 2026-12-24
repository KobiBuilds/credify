import { Injectable } from "@nestjs/common";
import { LINKEDIN_ORG_ID_REGEX, type WalletShareActionDto } from "@credify/helpers";
import type { WalletProvider, WalletShareInput } from "./wallet-provider.interface.js";

@Injectable()
export class LinkedInDeepLinkProvider implements WalletProvider {
  readonly id = "linkedin" as const;

  isApplicable(input: WalletShareInput): boolean {
    if (input.isTest) {
      return false;
    }
    if (input.effectiveStatus !== undefined) {
      if (
        input.effectiveStatus === "REVOKED" ||
        input.effectiveStatus === "SUSPENDED" ||
        input.effectiveStatus === "NOT_YET_VALID"
      ) {
        return false;
      }
    } else if (input.status === "REVOKED" || input.status === "SUSPENDED") {
      return false;
    }
    if (input.validFrom && input.validFrom.getTime() > Date.now()) {
      return false;
    }
    return true;
  }

  async buildShareAction(input: WalletShareInput): Promise<WalletShareActionDto> {
    const params = new URLSearchParams();
    params.set("startTask", "CERTIFICATION_NAME");
    params.set("name", input.achievementName);

    const orgId = input.linkedinOrganizationId?.trim();
    if (orgId && LINKEDIN_ORG_ID_REGEX.test(orgId)) {
      params.set("organizationId", orgId);
    } else {
      params.set("organizationName", input.issuerName);
    }

    params.set("issueYear", String(input.issuedAt.getUTCFullYear()));
    params.set("issueMonth", String(input.issuedAt.getUTCMonth() + 1));

    if (input.expiresAt) {
      params.set("expirationYear", String(input.expiresAt.getUTCFullYear()));
      params.set("expirationMonth", String(input.expiresAt.getUTCMonth() + 1));
    }

    params.set("certUrl", input.portalUrl);
    params.set("certId", input.credentialId);

    return {
      provider: this.id,
      label: "Add to LinkedIn Profile",
      kind: "redirect_url",
      url: `https://www.linkedin.com/profile/add?${params.toString()}`,
    };
  }
}
