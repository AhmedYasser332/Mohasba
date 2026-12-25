#!/usr/bin/env bash
# ============================================================================
# Mohasba Tracker v2 — Self-Hosted PostgreSQL 17 Role & Ledger Bootstrap
# Runs automatically inside /docker-entrypoint-initdb.d/ on fresh PG17 init
# and is safe/idempotent to re-run manually on an existing cluster.
# ============================================================================
set -euo pipefail

if [[ -z "${PGRST_AUTHENTICATOR_PASSWORD:-}" ]]; then
  echo "ERROR: PGRST_AUTHENTICATOR_PASSWORD must be set." >&2
  exit 1
fi

if [[ ! "$PGRST_AUTHENTICATOR_PASSWORD" =~ ^[A-Za-z0-9_-]{16,128}$ ]]; then
  echo "ERROR: PGRST_AUTHENTICATOR_PASSWORD must be 16-128 URL-safe chars ([A-Za-z0-9_-]), e.g. openssl rand -hex 24." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
  --username "${POSTGRES_USER:-postgres}" \
  --dbname "${POSTGRES_DB:-postgres}" \
  -v auth_pass="$PGRST_AUTHENTICATOR_PASSWORD" <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
END
$$;

SELECT CASE
  WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticator')
    THEN pg_catalog.format('ALTER ROLE authenticator NOINHERIT LOGIN PASSWORD %L', :'auth_pass')
  ELSE pg_catalog.format('CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD %L', :'auth_pass')
END
\gexec

GRANT anon, authenticated, service_role TO authenticator;

-- Least-privilege public schema posture (matches Supabase hardened baseline)
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- Prevent future superuser-owned functions from defaulting to PUBLIC EXECUTE,
-- and scope service_role default grants strictly to public (never internal schemas like app_meta)
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;

-- Internal migration ledger outside PostgREST-exposed public schema
CREATE SCHEMA IF NOT EXISTS app_meta;
REVOKE ALL ON SCHEMA app_meta FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA app_meta TO service_role;

CREATE TABLE IF NOT EXISTS app_meta.schema_migrations (
  filename   TEXT PRIMARY KEY,
  sha256     TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

REVOKE ALL ON TABLE app_meta.schema_migrations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE app_meta.schema_migrations TO service_role;
SQL

echo "[00-roles.sh] PostgreSQL 17 roles (anon, authenticated, service_role, authenticator) and app_meta.schema_migrations ready."
