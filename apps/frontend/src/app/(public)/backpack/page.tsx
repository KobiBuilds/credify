import { cookies } from "next/headers";
import { BackpackClient } from "./backpack-client";

export const dynamic = "force-dynamic";

export default async function LearnerBackpackPage() {
  const cookieStore = await cookies();
  const hasLearnerSession =
    cookieStore.has("credify_learner_session") || cookieStore.has("credify_learner_session_hint");

  return <BackpackClient hasLearnerSession={hasLearnerSession} />;
}
