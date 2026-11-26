#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# 1. Ensure ~/.bashrc exports tool paths idempotently (only patch interactive guard in cloud /opt/nvm VMs).
if [ -f "$HOME/.bashrc" ]; then
  if [ -d "/opt/nvm" ] || [ "${CREDIFY_SETUP_PATCH_BASHRC:-false}" = "true" ]; then
    sed -i.bak '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null && rm -f "$HOME/.bashrc.bak" || true
  fi
else
  touch "$HOME/.bashrc"
fi

mkdir -p "$HOME/.local/bin" "$HOME/.config/credify"

if [ -d "/opt/nvm" ]; then
  grep -qxF 'export NVM_DIR="/opt/nvm"' "$HOME/.bashrc" || echo 'export NVM_DIR="/opt/nvm"' >> "$HOME/.bashrc"
  grep -qxF 'export PATH="/opt/nvm/current/bin:$HOME/.local/bin:$PATH"' "$HOME/.bashrc" || \
    echo 'export PATH="/opt/nvm/current/bin:$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
  export NVM_DIR="/opt/nvm"
  export PATH="/opt/nvm/current/bin:$HOME/.local/bin:$PATH"
else
  grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' "$HOME/.bashrc" || \
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
  export PATH="$HOME/.local/bin:$PATH"
fi

# 2. Ensure Node.js 24 LTS (.nvmrc) and native pnpm@12.22.0 binary are active.
NODE_TARGET="24"
if [ -f "$REPO_ROOT/.nvmrc" ]; then
  NODE_TARGET="$(tr -d '[:space:]' < "$REPO_ROOT/.nvmrc")"
fi

if [ -n "${NVM_DIR:-}" ] && [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  CURRENT_NODE="$(node -v 2>/dev/null || true)"
  if [[ "$CURRENT_NODE" != "v${NODE_TARGET}."* ]]; then
    nvm install "$NODE_TARGET"
  fi
  nvm alias default "$NODE_TARGET" >/dev/null
  NODE_PREFIX="$(dirname "$(dirname "$(nvm which "$NODE_TARGET")")")"
  if [ -w "$NVM_DIR" ]; then
    ln -sfn "$NODE_PREFIX" "$NVM_DIR/current"
  fi
  export PATH="$NODE_PREFIX/bin:$PATH"
fi

PNPM_TARGET="12.22.0"
if [ "$(pnpm -v 2>/dev/null || true)" != "$PNPM_TARGET" ]; then
  corepack enable 2>/dev/null || true
  corepack prepare "pnpm@${PNPM_TARGET}" --activate 2>/dev/null || npm install -g "pnpm@${PNPM_TARGET}"
fi

# Ensure pnpm is a native ELF/Mach-O executable (not a shebangless shell shim that triggers turbo ENOEXEC).
PNPM_BIN="$(command -v pnpm || true)"
if [ -n "$PNPM_BIN" ]; then
  PNPM_REAL="$(readlink -f "$PNPM_BIN" 2>/dev/null || echo "$PNPM_BIN")"
  if head -c 4 "$PNPM_REAL" 2>/dev/null | grep -q '^# '; then
    PNPM_INSTALL_JS="$(dirname "$PNPM_REAL")/install.js"
    if [ -f "$PNPM_INSTALL_JS" ]; then
      node "$PNPM_INSTALL_JS"
    fi
  fi
fi

# 3. Boot infrastructure: prefer Docker Compose (PG 18.7 + Redis 8 + PG-backed Temporal per ADR-002/ADR-005).
USING_DOCKER="false"
PG_URI_CRED="postgres:postgres_dev_only"

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  USING_DOCKER="true"
  echo "[setup-env] Docker daemon detected — starting PostgreSQL 18.7, Redis 8, and PG-backed Temporal via docker compose..."
  docker compose up -d postgres redis temporal-db-init temporal

  # Ensure both credify and credify_test databases exist.
  docker exec credify_postgres psql -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'credify'" | grep -q 1 || \
    docker exec credify_postgres createdb -U postgres credify
  docker exec credify_postgres psql -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'credify_test'" | grep -q 1 || \
    docker exec credify_postgres createdb -U postgres credify_test

  for _ in $(seq 1 30); do
    if docker exec credify_temporal \
      temporal operator namespace describe --namespace default --address 127.0.0.1:7233 >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
else
  echo "[setup-env] Docker daemon unavailable — falling back to local user-space PostgreSQL, Redis, and Temporal dev server..."
  PG_URI_CRED="postgres"

  if ! command -v psql >/dev/null 2>&1 || ! command -v redis-server >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      if [ "$(id -u)" -eq 0 ]; then
        DEBIAN_FRONTEND=noninteractive apt-get update -qq
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql redis-server openssl curl
      else
        sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
        sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql redis-server openssl curl
      fi
    fi
  fi

  SVC_DIR="$HOME/.local/state/credify-services"
  PG_DATA="$SVC_DIR/postgres"
  REDIS_DIR="$SVC_DIR/redis"
  mkdir -p "$SVC_DIR" "$REDIS_DIR" /tmp/pg-socket

  if ! pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
    PG_INITDB="$(ls /usr/lib/postgresql/*/bin/initdb 2>/dev/null | sort -V | tail -n1 || true)"
    if [ -n "$PG_INITDB" ]; then
      PG_BIN="$(dirname "$PG_INITDB")"
      if [ ! -f "$PG_DATA/PG_VERSION" ]; then
        "$PG_BIN/initdb" -D "$PG_DATA" --username=postgres --auth=trust --encoding=UTF8 --locale=C.UTF-8 >/dev/null
        cat >> "$PG_DATA/postgresql.conf" <<'EOF'
listen_addresses = '127.0.0.1'
port = 5432
unix_socket_directories = '/tmp/pg-socket'
EOF
      elif [ -f "$PG_DATA/postmaster.pid" ]; then
        OLD_PID="$(head -n1 "$PG_DATA/postmaster.pid" 2>/dev/null || true)"
        if [ -n "$OLD_PID" ] && ! kill -0 "$OLD_PID" 2>/dev/null; then
          rm -f "$PG_DATA/postmaster.pid"
        fi
      fi
      "$PG_BIN/pg_ctl" -D "$PG_DATA" -l "$SVC_DIR/postgres.log" start >/dev/null
    fi
  fi

  psql -h 127.0.0.1 -p 5432 -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'credify'" | grep -q 1 || \
    createdb -h 127.0.0.1 -p 5432 -U postgres credify
  psql -h 127.0.0.1 -p 5432 -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'credify_test'" | grep -q 1 || \
    createdb -h 127.0.0.1 -p 5432 -U postgres credify_test

  if ! redis-cli -h 127.0.0.1 -p 6379 ping >/dev/null 2>&1; then
    redis-server \
      --bind 127.0.0.1 \
      --port 6379 \
      --dir "$REDIS_DIR" \
      --pidfile "$SVC_DIR/redis.pid" \
      --logfile "$SVC_DIR/redis.log" \
      --daemonize yes
  fi

  TEMPORAL_CLI_VERSION="1.10.1"
  if [ ! -x "$HOME/.local/bin/temporal" ]; then
    ARCH="$(uname -m)"
    case "$ARCH" in
      x86_64|amd64) TEMPORAL_ARCH="amd64" ;;
      aarch64|arm64) TEMPORAL_ARCH="arm64" ;;
      *) TEMPORAL_ARCH="" ;;
    esac
    if [ -n "$TEMPORAL_ARCH" ]; then
      TMP_DIR="$(mktemp -d)"
      if curl -fsSL \
        "https://github.com/temporalio/cli/releases/download/v${TEMPORAL_CLI_VERSION}/temporal_cli_${TEMPORAL_CLI_VERSION}_linux_${TEMPORAL_ARCH}.tar.gz" \
        -o "$TMP_DIR/temporal.tar.gz"; then
        tar -xzf "$TMP_DIR/temporal.tar.gz" -C "$TMP_DIR"
        install -m 0755 "$TMP_DIR/temporal" "$HOME/.local/bin/temporal"
      fi
      rm -rf "$TMP_DIR"
    fi
  fi

  if [ -x "$HOME/.local/bin/temporal" ] && ! (echo > /dev/tcp/127.0.0.1/7233) >/dev/null 2>&1; then
    setsid "$HOME/.local/bin/temporal" server start-dev \
      --ip 127.0.0.1 \
      --port 7233 \
      --ui-port 8233 \
      --db-filename "$SVC_DIR/temporal.db" \
      >"$SVC_DIR/temporal.log" 2>&1 </dev/null &
    for _ in $(seq 1 20); do
      if (echo > /dev/tcp/127.0.0.1/7233) >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
  fi
fi

# 4. Generate gitignored .env with ephemeral local secrets (if missing) and wire shell defaults.
if [ ! -f "$REPO_ROOT/.env" ]; then
  JWT_VAL="$(openssl rand -hex 32)"
  ENC_VAL="$(openssl rand -hex 32)"
  sed \
    -e "s|^DATABASE_URL=.*|DATABASE_URL=\"postgresql://${PG_URI_CRED}@127.0.0.1:5432/credify_test?schema=public\"|" \
    -e 's|^REDIS_URL=.*|REDIS_URL="redis://127.0.0.1:6379"|' \
    -e "s|^JWT_SECRET=.*|JWT_SECRET=\"${JWT_VAL}\"|" \
    -e "s|^ENCRYPTION_LOCAL_KEY=.*|ENCRYPTION_LOCAL_KEY=\"${ENC_VAL}\"|" \
    "$REPO_ROOT/.env.example" > "$REPO_ROOT/.env"
fi

cat > "$HOME/.config/credify/load-env.sh" <<EOF
if [ -f "${REPO_ROOT}/.env" ]; then
  while IFS='=' read -r _k _v; do
    case "\$_k" in
      [A-Za-z_][A-Za-z0-9_]*) ;;
      *) continue ;;
    esac
    _v="\${_v#\"}"
    _v="\${_v%\"}"
    if [ -z "\${!_k+x}" ] && [ -n "\$_v" ]; then
      export "\$_k=\$_v"
    fi
  done < "${REPO_ROOT}/.env"
  unset _k _v
fi
EOF

grep -qxF '[ -f "$HOME/.config/credify/load-env.sh" ] && . "$HOME/.config/credify/load-env.sh"' "$HOME/.bashrc" || \
  echo '[ -f "$HOME/.config/credify/load-env.sh" ] && . "$HOME/.config/credify/load-env.sh"' >> "$HOME/.bashrc"

# shellcheck disable=SC1091
. "$HOME/.config/credify/load-env.sh"

# 5. Install workspace dependencies, generate Prisma 7 client, migrate & seed DBs, and verify config.
CI=true pnpm install --frozen-lockfile
pnpm run db:generate

if [ -d "$REPO_ROOT/libraries/server/src/database/prisma/migrations" ] && \
   [ "$(ls -A "$REPO_ROOT/libraries/server/src/database/prisma/migrations" 2>/dev/null)" ]; then
  for DB_NAME in credify credify_test; do
    DATABASE_URL="postgresql://${PG_URI_CRED}@127.0.0.1:5432/${DB_NAME}?schema=public" pnpm run db:migrate:deploy
    if [ -f "$REPO_ROOT/libraries/server/src/database/prisma/seed.ts" ]; then
      DATABASE_URL="postgresql://${PG_URI_CRED}@127.0.0.1:5432/${DB_NAME}?schema=public" pnpm run db:seed
    fi
  done
fi

pnpm turbo run build --filter=@credify/commands
pnpm run config:check
echo "[setup-env] Environment ready (docker=${USING_DOCKER}, node=$(node -v), pnpm=$(pnpm -v))."
