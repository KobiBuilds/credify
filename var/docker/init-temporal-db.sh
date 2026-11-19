#!/bin/sh
set -eu

export SQL_PLUGIN=postgres12
export SQL_HOST="${PGHOST:-postgres}"
export SQL_PORT="${PGPORT:-5432}"
export SQL_USER="${PGUSER:-postgres}"
export SQL_PASSWORD="${PGPASSWORD:-}"

echo "[init-temporal-db] Initializing Temporal persistence & visibility schemas on Postgres ${SQL_HOST}:${SQL_PORT}..."

temporal-sql-tool --database temporal create-database || true
temporal-sql-tool --database temporal setup-schema -v 0.0 || true
temporal-sql-tool --database temporal update-schema -d /etc/temporal/schema/postgresql/v12/temporal/versioned

temporal-sql-tool --database temporal_visibility create-database || true
temporal-sql-tool --database temporal_visibility setup-schema -v 0.0 || true
temporal-sql-tool --database temporal_visibility update-schema -d /etc/temporal/schema/postgresql/v12/visibility/versioned

echo "[init-temporal-db] Temporal PostgreSQL schemas ready."
