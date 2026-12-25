#!/usr/bin/env bash
# ============================================================================
# Mohasba Tracker v2 — Advisory-Locked Single-Transaction SQL Migration Runner
#
# Usage:
#   COMPOSE_PROJECT_NAME=mohasba-stg ./scripts/apply-migration.sh
#   COMPOSE_PROJECT_NAME=mohasba-stg ./scripts/apply-migration.sh --seed-only
#   ./scripts/apply-migration.sh --container <pg_container_name> [--migrations-dir supabase/migrations]
# ============================================================================
set -euo pipefail

PROJECT_NAME="${COMPOSE_PROJECT_NAME:-}"
PG_CONTAINER=""
PG_USER="${POSTGRES_USER:-postgres}"
PG_DB="${POSTGRES_DB:-postgres}"
MIGRATIONS_DIR="supabase/migrations"
SEED_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project|-p)
      PROJECT_NAME="$2"
      shift 2
      ;;
    --container)
      PG_CONTAINER="$2"
      shift 2
      ;;
    --migrations-dir)
      MIGRATIONS_DIR="$2"
      shift 2
      ;;
    --seed-only)
      SEED_ONLY=1
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$PG_CONTAINER" ]]; then
  if [[ -z "$PROJECT_NAME" ]]; then
    echo "ERROR: Set COMPOSE_PROJECT_NAME (e.g. mohasba-prod or mohasba-stg) or pass --project / --container." >&2
    exit 1
  fi
  PG_CONTAINER="$(docker ps --filter "label=com.docker.compose.project=${PROJECT_NAME}" --filter "label=com.docker.compose.service=postgres" --format '{{.Names}}' | head -n 1)"
  if [[ -z "$PG_CONTAINER" ]]; then
    echo "ERROR: No running postgres container found for Compose project '${PROJECT_NAME}'." >&2
    exit 1
  fi
fi

if [[ ! -d "$MIGRATIONS_DIR" ]]; then
  echo "ERROR: Migrations directory not found: $MIGRATIONS_DIR" >&2
  exit 1
fi

run_psql() {
  docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" "$@"
}

# Ensure ledger schema & table exist
run_psql -q <<'SQL'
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

mapfile -t MIGRATION_FILES < <(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' | sort)
if [[ "${#MIGRATION_FILES[@]}" -eq 0 ]]; then
  echo "ERROR: No .sql migration files found in $MIGRATIONS_DIR" >&2
  exit 1
fi

APPLIED_COUNT=0
SKIPPED_COUNT=0

for FILE in "${MIGRATION_FILES[@]}"; do
  BASENAME="$(basename "$FILE")"
  SHA256="$(sha256sum "$FILE" | awk '{print $1}')"

  if [[ "$SEED_ONLY" -eq 1 ]]; then
    SEED_RES="$(run_psql -tA -v fname="$BASENAME" -v fsha="$SHA256" <<'SQL'
BEGIN;
SELECT pg_catalog.pg_advisory_xact_lock(77420252);
SELECT COALESCE((SELECT sha256 FROM app_meta.schema_migrations WHERE filename = :'fname'), '') AS existing_sha \gset
SELECT (:'existing_sha' = '') AS should_seed, (:'existing_sha' <> '' AND :'existing_sha' <> :'fsha') AS sha_mismatch \gset
\if :sha_mismatch
DO $$ BEGIN RAISE EXCEPTION 'Migration checksum mismatch'; END $$;
\endif
\if :should_seed
INSERT INTO app_meta.schema_migrations (filename, sha256) VALUES (:'fname', :'fsha');
SELECT 'SEEDED';
\else
SELECT 'SKIPPED';
\endif
COMMIT;
SQL
)"
    if [[ "$SEED_RES" == *"SEEDED"* ]]; then
      echo "[apply-migration] Seeded ledger: ${BASENAME} (${SHA256:0:12})"
      APPLIED_COUNT=$((APPLIED_COUNT + 1))
    else
      SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
    fi
    continue
  fi

  # Fast-path ledger check so already-applied historical migrations (e.g. 0001..0018)
  # skip cleanly without re-validating legacy files; the locked transaction below still
  # re-checks under pg_advisory_xact_lock(77420252) to eliminate concurrent-deploy TOCTOU.
  FAST_SHA="$(run_psql -tA -v fname="$BASENAME" <<'SQL'
SELECT sha256 FROM app_meta.schema_migrations WHERE filename = :'fname';
SQL
)"
  if [[ -n "$FAST_SHA" ]]; then
    if [[ "$FAST_SHA" != "$SHA256" ]]; then
      echo "ERROR: Migration checksum mismatch for ${BASENAME} (ledger=${FAST_SHA}, disk=${SHA256}). Refusing to proceed." >&2
      exit 1
    fi
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
    continue
  fi

  # Extract leading numeric migration prefix (e.g. 0003 -> 3).
  # Historical Supabase migrations (< 0019) wrapped themselves in top-level BEGIN/COMMIT;
  # for fresh self-host installs we strip ONLY those top-level BEGIN/COMMIT lines while
  # hashing the original file bytes. New migrations (>= 0019) hard-fail if they include
  # top-level transaction control so the runner always owns the single atomic transaction.
  MIG_NUM=-1
  if [[ "$BASENAME" =~ ^0*([0-9]+)_ ]]; then
    MIG_NUM="${BASH_REMATCH[1]}"
  fi
  IS_LEGACY_MIG=0
  if [[ "$MIG_NUM" -ge 1 && "$MIG_NUM" -lt 19 ]]; then
    IS_LEGACY_MIG=1
  fi

  # Dollar-quote, single-quote & nested /* ... */ block-comment aware scanner:
  # detects top-level transaction control statements (BEGIN, START TRANSACTION,
  # COMMIT, END [WORK|TRANSACTION], ROLLBACK) anywhere outside quotes/comments —
  # including standalone END;, inline `; COMMIT;`, and `SELECT 1; /* ... */ COMMIT;`.
  TX_CONTROL_AWK='
    BEGIN { dq = ""; in_sq = 0; bc_depth = 0; found = 0 }
    {
      raw = $0
      rest = $0
      outside = ""
      while (length(rest) > 0) {
        if (bc_depth > 0) {
          p_open = index(rest, "/*")
          p_close = index(rest, "*/")
          if (p_close == 0) {
            rest = ""
          } else if (p_open > 0 && p_open < p_close) {
            bc_depth++
            rest = substr(rest, p_open + 2)
          } else {
            bc_depth--
            rest = substr(rest, p_close + 2)
            outside = outside " "
          }
        } else if (dq != "") {
          idx = index(rest, dq)
          if (idx > 0) {
            rest = substr(rest, idx + length(dq))
            dq = ""
          } else {
            rest = ""
          }
        } else if (in_sq) {
          idx = index(rest, "\x27")
          if (idx > 0) {
            if (substr(rest, idx + 1, 1) == "\x27") {
              rest = substr(rest, idx + 2)
            } else {
              rest = substr(rest, idx + 1)
              in_sq = 0
            }
          } else {
            rest = ""
          }
        } else {
          # Find earliest of: -- comment, /* block comment, single quote, or $tag$ dollar quote
          p_cm = index(rest, "--")
          p_bc = index(rest, "/*")
          p_sq = index(rest, "\x27")
          p_dq = match(rest, /\$[A-Za-z_0-9]*\$/) ? RSTART : 0
          p_dq_len = p_dq ? RLENGTH : 0

          earliest = 0
          kind = ""
          if (p_cm > 0 && (earliest == 0 || p_cm < earliest)) { earliest = p_cm; kind = "cm" }
          if (p_bc > 0 && (earliest == 0 || p_bc < earliest)) { earliest = p_bc; kind = "bc" }
          if (p_sq > 0 && (earliest == 0 || p_sq < earliest)) { earliest = p_sq; kind = "sq" }
          if (p_dq > 0 && (earliest == 0 || p_dq < earliest)) { earliest = p_dq; kind = "dq" }

          if (earliest == 0) {
            outside = outside rest
            rest = ""
          } else if (kind == "cm") {
            outside = outside substr(rest, 1, earliest - 1)
            rest = ""
          } else if (kind == "bc") {
            outside = outside substr(rest, 1, earliest - 1) " "
            rest = substr(rest, earliest + 2)
            bc_depth = 1
          } else if (kind == "sq") {
            outside = outside substr(rest, 1, earliest - 1) " "
            rest = substr(rest, earliest + 1)
            in_sq = 1
          } else {
            outside = outside substr(rest, 1, earliest - 1) " "
            dq = substr(rest, earliest, p_dq_len)
            rest = substr(rest, earliest + p_dq_len)
          }
        }
      }

      upper = toupper(outside)
      n = split(upper, stmts, ";")
      line_has_tx = 0
      line_only_tx = 1
      has_nonempty = 0
      for (i = 1; i <= n; i++) {
        s = stmts[i]
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", s)
        if (s == "") continue
        has_nonempty = 1
        if (s ~ /^(BEGIN([[:space:]]+(WORK|TRANSACTION))?|START[[:space:]]+TRANSACTION|COMMIT([[:space:]]+(WORK|TRANSACTION))?|END([[:space:]]+(WORK|TRANSACTION))?|ROLLBACK([[:space:]]+(WORK|TRANSACTION))?)$/) {
          line_has_tx = 1
        } else {
          line_only_tx = 0
        }
      }

      if (mode == "strip") {
        if (!(has_nonempty && line_has_tx && line_only_tx)) print raw
      } else if (line_has_tx) {
        found = 1
      }
    }
    END { if (mode != "strip") exit !found }
  '

  if [[ "$IS_LEGACY_MIG" -eq 0 ]]; then
    if awk -v mode="check" "$TX_CONTROL_AWK" "$FILE"; then
      echo "ERROR: Migration ${BASENAME} contains top-level BEGIN/COMMIT statements; remove them so the runner owns the atomic transaction." >&2
      exit 1
    fi
  fi

  # Single advisory-locked atomic transaction: check ledger + validate checksum + apply if absent
  APPLY_OUT="$({
    printf 'BEGIN;\n'
    printf 'SELECT pg_catalog.pg_advisory_xact_lock(77420252);\n'
    printf "SELECT COALESCE((SELECT sha256 FROM app_meta.schema_migrations WHERE filename = :'fname'), '') AS existing_sha \\\\gset\n"
    printf "SELECT (:'existing_sha' = '') AS should_apply, (:'existing_sha' <> '' AND :'existing_sha' <> :'fsha') AS sha_mismatch \\\\gset\n"
    printf '\\if :sha_mismatch\n'
    printf "DO \$\$ BEGIN RAISE EXCEPTION 'Migration checksum mismatch'; END \$\$;\n"
    printf '\\endif\n'
    printf '\\if :should_apply\n'
    if [[ "$IS_LEGACY_MIG" -eq 1 ]]; then
      awk -v mode="strip" "$TX_CONTROL_AWK" "$FILE"
    else
      cat "$FILE"
    fi
    printf "\nINSERT INTO app_meta.schema_migrations (filename, sha256) VALUES (:'fname', :'fsha');\n"
    printf "NOTIFY pgrst, 'reload schema';\n"
    printf "\\\\echo __MIGRATION_STATUS__:APPLIED\n"
    printf '\\else\n'
    printf "\\\\echo __MIGRATION_STATUS__:SKIPPED\n"
    printf '\\endif\n'
    printf 'COMMIT;\n'
  } | run_psql -v fname="$BASENAME" -v fsha="$SHA256" -f -)"

  if [[ "$APPLY_OUT" == *"__MIGRATION_STATUS__:APPLIED"* ]]; then
    echo "[apply-migration] Applied cleanly: ${BASENAME} (${SHA256:0:12})"
    APPLIED_COUNT=$((APPLIED_COUNT + 1))
  else
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
  fi
done

echo "[apply-migration] Done (${APPLIED_COUNT} applied/seeded, ${SKIPPED_COUNT} already present)."
