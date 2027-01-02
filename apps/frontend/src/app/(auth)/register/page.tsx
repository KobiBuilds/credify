import { fetchAuthProvidersSsr } from "../../../lib/auth-ssr";
import { RegisterClient } from "./register-client";

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const initialProviders = await fetchAuthProvidersSsr();
  return <RegisterClient initialProviders={initialProviders} />;
}
