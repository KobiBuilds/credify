import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, "..");

const assetPairs = [
  {
    src: path.join(pkgRoot, "src", "providers", "credentials", "obv3-contexts"),
    dest: path.join(pkgRoot, "dist", "providers", "credentials", "obv3-contexts"),
  },
  {
    src: path.join(pkgRoot, "src", "providers", "credentials", "obv3-schemas"),
    dest: path.join(pkgRoot, "dist", "providers", "credentials", "obv3-schemas"),
  },
  {
    src: path.join(pkgRoot, "src", "assets", "fonts"),
    dest: path.join(pkgRoot, "dist", "assets", "fonts"),
  },
  {
    src: path.join(pkgRoot, "src", "assets", "starters"),
    dest: path.join(pkgRoot, "dist", "assets", "starters"),
  },
];

for (const { src, dest } of assetPairs) {
  if (!existsSync(src)) {
    continue;
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
}
