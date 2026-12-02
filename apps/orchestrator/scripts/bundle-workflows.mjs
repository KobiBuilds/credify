import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";

async function main() {
  const require = createRequire(import.meta.url);
  const workflowsPath = fileURLToPath(new URL("../dist/workflows/index.js", import.meta.url));
  const outPath = fileURLToPath(new URL("../dist/workflows-bundle.js", import.meta.url));
  const otelWorkflowInterceptorPath =
    require.resolve("@temporalio/interceptors-opentelemetry/lib/workflow");

  const { code } = await bundleWorkflowCode({
    workflowsPath,
    workflowInterceptorModules: [otelWorkflowInterceptorPath],
  });

  await writeFile(outPath, code, "utf8");
  console.log(`[orchestrator] Bundled Temporal workflows with OTel interceptors -> ${outPath}`);
}

main().catch((err) => {
  console.error("[orchestrator] Failed to bundle Temporal workflows:", err);
  process.exit(1);
});
