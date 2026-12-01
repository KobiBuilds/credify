import { initObservability } from "./otel.bootstrap.js";
import { initSentry } from "./sentry.bootstrap.js";

const serviceName = process.env.OTEL_SERVICE_NAME?.trim() || "credify";
initObservability({ serviceName });
initSentry({ serviceName });
