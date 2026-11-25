import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";

async function main() {
  const workflowsPath = fileURLToPath(new URL("../dist/workflows/index.js", import.meta.url));
  const outPath = fileURLToPath(new URL("../dist/workflows-bundle.js", import.meta.url));

  const { code } = await bundleWorkflowCode({
    workflowsPath,
  });

  await writeFile(outPath, code, "utf8");
  console.log(`[orchestrator] Bundled Temporal workflows -> ${outPath}`);
}

main().catch((err) => {
  console.error("[orchestrator] Failed to bundle Temporal workflows:", err);
  process.exit(1);
});
