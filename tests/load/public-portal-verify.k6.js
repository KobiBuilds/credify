import http from "k6/http";
import { check, sleep } from "k6";

const API_BASE_URL = (__ENV.API_BASE_URL || "http://localhost:4000/api").replace(/\/+$/, "");
const CREDENTIAL_ID = __ENV.CREDENTIAL_ID || "";
// Use PORTAL_MAX_VUS / PORTAL_DURATION instead of k6's reserved K6_DURATION env var,
// which k6 interprets as `--duration` and silently replaces `options.stages` with 1 VU.
const MAX_VUS = Math.max(1, Number(__ENV.PORTAL_MAX_VUS || __ENV.K6_MAX_VUS || 20));
const DURATION = __ENV.PORTAL_DURATION || "60s";
const VERIFY_P95_MS = Math.max(100, Number(__ENV.VERIFY_P95_MS || 300));
const PORTAL_P95_MS = Math.max(100, Number(__ENV.PORTAL_P95_MS || 350));

let loggedPortalError = false;
let loggedVerifyError = false;

export const options = {
  stages: [
    { duration: "15s", target: Math.max(1, Math.floor(MAX_VUS / 2)) },
    { duration: DURATION, target: MAX_VUS },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.005"],
    "http_req_duration{endpoint:verify}": [`p(95)<${VERIFY_P95_MS}`],
    "http_req_duration{endpoint:portal}": [`p(95)<${PORTAL_P95_MS}`],
  },
};

export function setup() {
  if (!CREDENTIAL_ID) {
    throw new Error(
      "CREDENTIAL_ID environment variable is required for public-portal-verify.k6.js",
    );
  }

  const res = http.get(`${API_BASE_URL}/public/credentials/${encodeURIComponent(CREDENTIAL_ID)}`, {
    tags: { endpoint: "setup" },
  });

  if (res.status !== 200) {
    throw new Error(`Setup failed fetching credential ${CREDENTIAL_ID}: HTTP ${res.status}`);
  }

  const body = res.json();
  if (!body || !body["@context"]) {
    throw new Error("Public credential response did not contain raw OBv3 JSON-LD (@context).");
  }

  return {
    credentialId: CREDENTIAL_ID,
    verifyBody: JSON.stringify({ credential: body }),
  };
}

export default function (data) {
  const portalRes = http.get(
    `${API_BASE_URL}/public/portal/credentials/${encodeURIComponent(data.credentialId)}`,
    { tags: { endpoint: "portal" } },
  );
  check(portalRes, {
    "portal returns 200": (r) => r.status === 200,
    "portal contains credential id": (r) => r.body && r.body.includes(data.credentialId),
  });
  if (portalRes.status !== 200 && !loggedPortalError) {
    loggedPortalError = true;
    console.error(
      `[public-portal-verify.k6] GET /public/portal/credentials returned HTTP ${portalRes.status}${portalRes.status === 429 ? " (raise RATE_LIMIT_MULTIPLIER on target non-prod env)" : ""}.`,
    );
  }

  const verifyRes = http.post(`${API_BASE_URL}/verify`, data.verifyBody, {
    headers: { "Content-Type": "application/json" },
    tags: { endpoint: "verify" },
  });
  check(verifyRes, {
    "verify returns 200": (r) => r.status === 200,
    "verify marks credential valid": (r) => {
      try {
        const parsed = r.json();
        return parsed && parsed.status === "VALID";
      } catch {
        return false;
      }
    },
  });
  if (verifyRes.status !== 200 && !loggedVerifyError) {
    loggedVerifyError = true;
    console.error(
      `[public-portal-verify.k6] POST /verify returned HTTP ${verifyRes.status}${verifyRes.status === 429 ? " (default limit is 60/60s per IP; raise RATE_LIMIT_MULTIPLIER on target non-prod env)" : ""}.`,
    );
  }

  sleep(0.2);
}
