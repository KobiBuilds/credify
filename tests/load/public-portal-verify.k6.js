import http from "k6/http";
import { check, sleep } from "k6";

const API_BASE_URL = (__ENV.API_BASE_URL || "http://localhost:4000/api").replace(/\/+$/, "");
const CREDENTIAL_ID = __ENV.CREDENTIAL_ID || "";
const MAX_VUS = Number(__ENV.K6_MAX_VUS || 20);
const DURATION = __ENV.K6_DURATION || "60s";

export const options = {
  stages: [
    { duration: "15s", target: Math.max(1, Math.floor(MAX_VUS / 2)) },
    { duration: DURATION, target: MAX_VUS },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.005"],
    "http_req_duration{endpoint:verify}": ["p(95)<300"],
    "http_req_duration{endpoint:portal}": ["p(95)<350"],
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
  if (!body || !body.signedPayloadJson) {
    throw new Error("Public credential response did not contain signedPayloadJson.");
  }

  return {
    credentialId: CREDENTIAL_ID,
    verifyBody: JSON.stringify({ credential: body.signedPayloadJson }),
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

  sleep(0.2);
}
