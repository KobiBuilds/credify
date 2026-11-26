export const CLI_VERSION = "0.1.0";

export function runCli(argv: string[] = process.argv.slice(2)): number {
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log(`@credify/cli v${CLI_VERSION}`);
    return 0;
  }

  console.log(
    `Credify CLI v${CLI_VERSION} — Template DX & Badgr/Certifier/Credly migrations (F015).`,
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(runCli());
}
