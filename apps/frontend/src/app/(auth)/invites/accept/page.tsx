import { cookies } from "next/headers";
import { AcceptInviteClient } from "./accept-invite-client";

export const dynamic = "force-dynamic";

export default async function AcceptInvitePage() {
  const cookieStore = await cookies();
  const hasSessionCookie =
    cookieStore.has("access_token") ||
    cookieStore.has("credify_has_session") ||
    cookieStore.has("credify_session_hint");

  return <AcceptInviteClient hasSessionCookie={hasSessionCookie} />;
}
