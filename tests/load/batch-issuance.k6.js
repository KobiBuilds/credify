import http from "k6/http";
import { check, sleep } from "k6";

const API_BASE_URL = (__ENV.API_BASE_URL || "http://localhost:4000/api").replace(/\/+$/, "");
const API_KEY = __ENV.CREDIFY_TEST_API_KEY || "";
const BATCH_SIZE = Math.min(200, Math.max(1, Number(__ENV.BATCH_SIZE || 10)));
const POLL_TIMEOUT_SECONDS = Number(__ENV.POLL_TIMEOUT_SECONDS || 60);

export const options = {
  vus: Number(__ENV.K6_VUS || 2),
  iterations: Number(__ENV.K6_ITERATIONS || 4),
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{endpoint:batch_enqueue}": ["p(95)<1500"],
  },
};

export function setup() {
  if (!API_KEY || !API_KEY.startsWith("cred_test_")) {
    throw new Error(
      "CREDIFY_TEST_API_KEY (cred_test_*) is required for batch-issuance.k6.js so load tests never consume live quotas.",
    );
  }
  return { apiKey: API_KEY };
}

export default function (data) {
  const runId = `k6-${__VU}-${__ITER}-${Date.now()}`;
  const items = [];
  for (let i = 0; i < BATCH_SIZE; i += 1) {
    items.push({
      recipientName: `Load Learner ${__VU}-${__ITER}-${i}`,
      recipientEmail: `load-${runId}-${i}@example.test`,
      achievementName: "Load Benchmark Certificate",
      achievementDescription: "Synthetic test-mode credential for k6 batch throughput validation.",
      sendRecipientEmail: false,
    });
  }

  const headers = {
    Authorization: `Bearer ${data.apiKey}`,
    "Content-Type": "application/json",
    "Credify-Version": "2027-01-01",
    "Idempotency-Key": `k6-batch-${runId}`,
  };

  const enqueueRes = http.post(
    `${API_BASE_URL}/v1/credentials/batch`,
    JSON.stringify({
      isTest: true,
      items,
    }),
    {
      headers,
      tags: { endpoint: "batch_enqueue" },
    },
  );

  check(enqueueRes, {
    "batch enqueue accepted (202)": (r) => r.status === 202,
  });

  if (enqueueRes.status !== 202) {
    return;
  }

  const enqueueBody = enqueueRes.json();
  const batchId = enqueueBody && enqueueBody.batchId;
  if (!batchId) {
    return;
  }

  const deadline = Date.now() + POLL_TIMEOUT_SECONDS * 1000;
  let terminalStatus = null;
  let loggedPollError = false;

  while (Date.now() < deadline) {
    const jobsRes = http.get(`${API_BASE_URL}/v1/jobs?type=BATCH_ISSUANCE&limit=20`, {
      headers: {
        Authorization: `Bearer ${data.apiKey}`,
        "Credify-Version": "2027-01-01",
      },
      tags: { endpoint: "jobs_poll" },
    });
    check(jobsRes, {
      "jobs poll returns 200": (r) => r.status === 200,
    });

    if (jobsRes.status !== 200 && !loggedPollError) {
      loggedPollError = true;
      let detail = "";
      try {
        const errBody = jobsRes.json();
        if (errBody && typeof errBody.message === "string") {
          detail = ` (${errBody.message})`;
        }
      } catch {
        // Non-JSON error body; keep empty detail
      }
      console.error(
        `[batch-issuance.k6] GET /v1/jobs returned HTTP ${jobsRes.status}${detail} — ensure CREDIFY_TEST_API_KEY includes both credentials:write and jobs:read scopes.`,
      );
    }

    if (jobsRes.status === 200) {
      const payload = jobsRes.json();
      const matched =
        payload &&
        Array.isArray(payload.data) &&
        payload.data.find((job) => job.resourceId === batchId);
      if (
        matched &&
        (matched.status === "SUCCEEDED" ||
          matched.status === "PARTIAL_FAILURE" ||
          matched.status === "FAILED" ||
          matched.status === "CANCELLED")
      ) {
        terminalStatus = matched.status;
        break;
      }
    }

    sleep(1);
  }

  check(
    { terminalStatus },
    {
      "batch reached terminal SUCCEEDED status": (s) => s.terminalStatus === "SUCCEEDED",
    },
  );
}
