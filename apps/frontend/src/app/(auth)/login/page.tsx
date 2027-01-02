import { cookies } from "next/headers";
import { fetchAuthProvidersSsr } from "../../../lib/auth-ssr";
import { LoginClient } from "./login-client";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const [cookieStore, initialProviders] = await Promise.all([cookies(), fetchAuthProvidersSsr()]);
  const hasSessionCookie =
    cookieStore.has("access_token") ||
    cookieStore.has("credify_has_session") ||
    cookieStore.has("credify_session_hint");

  return <LoginClient hasSessionCookie={hasSessionCookie} initialProviders={initialProviders} />;
}
