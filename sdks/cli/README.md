# `@credify/cli`

Official **MIT-licensed** CLI for [Credify](https://github.com/KobiBuilds/credify) code-first JSX certificate templates and 1-click historical credential migrations from **Badgr / Canvas Credentials**, **Certifier**, and **Credly**.

## Installation

```bash
npm install -g @credify/cli
# or run on demand
npx @credify/cli --help
```

## Configuration

Set your deployment URL and scoped API key via environment variables (recommended over passing secrets in command arguments, which can leak via process listings and shell history):

```bash
export CREDIFY_BASE_URL="https://your-credify.example.com/api/v1"
export CREDIFY_API_KEY="cred_live_..."
# Optional for `migrate --source certifier --from-api`:
export CERTIFIER_API_KEY="certifier_..."
```

You can also pipe secrets over standard input using `--api-key-stdin` or `--certifier-api-key-stdin`:

```bash
printf '%s' "$CREDIFY_API_KEY" | credify design push ./designs/diploma.tsx --api-key-stdin
```

## Commands

### 1. Preview & Push JSX Certificate & Badge Designs

Author designs using [`@credify/react-certificate`](https://github.com/KobiBuilds/credify/tree/main/sdks/react-certificate#readme), then compile, preview, or push directly to Credify:

> **Security Note:** Loading `.ts`, `.tsx`, `.jsx`, `.js`, or `.mjs` designs executes local code via Node.js. Only run `design preview` or `design push` on design files from trusted sources, or pass pre-compiled `.json` design payloads.

```bash
# Local compile check (offline)
credify design preview ./designs/diploma.tsx

# Server-rendered SVG/PNG preview
credify design preview ./designs/diploma.tsx --push-temp --format png --out ./preview.png

# Push (create or update) design in Credify
credify design push ./designs/diploma.tsx --design-id dsn_123 --json
```

### 2. Migrate Historical Credentials (Badgr, Certifier, Credly)

```bash
# Dry-run Badgr JSON/ZIP export first (zero live writes, zero recipient emails)
credify migrate --source badgr --input ./badgr-export.zip --dry-run

# Execute resumable live migration and generate Nginx/Caddy/Vercel redirect maps
credify migrate \
  --source badgr \
  --input ./badgr-export.zip \
  --achievement-id ach_123 \
  --redirects-out ./redirects
```

Supported `--source` values: `badgr`, `certifier` (CSV or `--from-api`), `credly`.

Resumable live migrations write a checkpoint file (default `.credify-migration-state.json`) with owner-only `0600` permissions (never storing API keys). Add `.credify-migration-state.json` to `.gitignore` so migrated credential IDs and legacy URLs are not committed to version control.

## License

[MIT](https://github.com/KobiBuilds/credify/blob/main/sdks/cli/LICENSE)
