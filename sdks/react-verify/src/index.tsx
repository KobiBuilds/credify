export interface CredentialVerifierProps {
  credentialId: string;
  didWebDomain?: string;
  theme?: "light" | "dark";
}

export function CredentialVerifier({
  credentialId,
  didWebDomain,
  theme = "dark",
}: CredentialVerifierProps) {
  return (
    <div data-credify-verifier={credentialId} data-domain={didWebDomain} data-theme={theme}>
      <span>Credential Verifier ({credentialId})</span>
    </div>
  );
}
