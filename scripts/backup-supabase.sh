#!/usr/bin/env bash
# ============================================================================
# Mohasba Tracker v2 — Weekly Verified & Encrypted Supabase Backup (pg_dump 17+)
#
# CRITICAL CONNECTION NOTE:
#   Set SUPABASE_DB_BACKUP_URL in a `chmod 600` env file OUTSIDE the repo/build
#   context (default: /etc/mohasba/backup.env, falling back to /srv/mohasba/.backup.env)
#   using the Supabase **Session Pooler URI** on port **5432** (IPv4-safe).
#   NEVER use the Transaction Pooler (port 6543), which breaks pg_dump!
#
# Optional off-VPS encryption/upload/alert env vars:
#   AGE_RECIPIENT="age1..."             # Encrypt local copy with `age` public key
#   RCLONE_REMOTE="mohasba-crypt:backups" # Upload via encrypted `rclone crypt` remote
#   OPS_ALERT_NTFY_URL="https://ntfy.sh/..." # Alert on backup failure
#   BACKUP_DIR="/srv/mohasba/backups"   # Local snapshot directory
#   KEEP_SNAPSHOTS="14"                 # Number of dated snapshots to retain
# ============================================================================
set -euo pipefail
umask 077

if [[ -z "${BACKUP_ENV_FILE:-}" ]]; then
  if [[ -f "/etc/mohasba/backup.env" ]]; then
    BACKUP_ENV_FILE="/etc/mohasba/backup.env"
  else
    BACKUP_ENV_FILE="/srv/mohasba/.backup.env"
  fi
fi
if [[ -f "$BACKUP_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$BACKUP_ENV_FILE"
fi

if [[ -z "${SUPABASE_DB_BACKUP_URL:-}" ]]; then
  echo "ERROR: SUPABASE_DB_BACKUP_URL is unset (source $BACKUP_ENV_FILE or export it)." >&2
  exit 1
fi

if [[ "$SUPABASE_DB_BACKUP_URL" == *":6543/"* ]]; then
  echo "ERROR: Detected port 6543 (Transaction Pooler). Use the Supabase Session Pooler URI on port 5432." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "ERROR: pg_dump not found. Install postgresql-client-17 (PGDG repo)." >&2
  exit 1
fi

PG_DUMP_MAJOR="$(pg_dump --version | sed -nE 's/.* ([0-9]+)\..*/\1/p')"
if [[ -z "$PG_DUMP_MAJOR" || "$PG_DUMP_MAJOR" -lt 17 ]]; then
  echo "ERROR: pg_dump major version >= 17 required (found: $(pg_dump --version))." >&2
  exit 1
fi

BACKUP_DIR="${BACKUP_DIR:-/srv/mohasba/backups}"
KEEP_SNAPSHOTS="${KEEP_SNAPSHOTS:-14}"
DATE_STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"
FINAL_FILE="${BACKUP_DIR}/mohasba-${DATE_STAMP}.sql.gz"
TMP_FILE=""
ENC_TMP=""
BACKUP_SUCCEEDED=0

mkdir -p "$BACKUP_DIR"
TMP_FILE="$(mktemp "${BACKUP_DIR}/.mohasba-${DATE_STAMP}.XXXXXX")"

send_failure_alert() {
  if [[ -n "${OPS_ALERT_NTFY_URL:-}" ]] && command -v curl >/dev/null 2>&1; then
    printf 'url = "%s"\n' "$OPS_ALERT_NTFY_URL" \
      | curl -fsS --max-time 5 -X POST \
        -H "Title: Mohasba Backup FAILED" \
        -H "Priority: high" \
        -d "backup-supabase.sh failed on $(hostname) at $(date -u +%FT%TZ)" \
        -K - >/dev/null 2>&1 || true
  fi
}

cleanup() {
  local exit_code=$?
  if [[ -n "$TMP_FILE" && -f "$TMP_FILE" ]]; then
    rm -f "$TMP_FILE"
  fi
  if [[ -n "$ENC_TMP" && -f "$ENC_TMP" ]]; then
    rm -f "$ENC_TMP"
  fi
  # Never leave an unencrypted plaintext dump behind when encryption is configured and failed
  if [[ "$BACKUP_SUCCEEDED" -ne 1 && -n "${AGE_RECIPIENT:-}" && -f "$FINAL_FILE" ]]; then
    rm -f "$FINAL_FILE"
  fi
  if [[ "$exit_code" -ne 0 && "$BACKUP_SUCCEEDED" -ne 1 ]]; then
    send_failure_alert
  fi
}
trap cleanup EXIT

echo "[$(date -u +%FT%TZ)] Starting verified pg_dump backup (schema=public)..."
# Make plain-text dump idempotent & clean-restorable on Supabase Cloud `psql -v ON_ERROR_STOP=1`:
#   1. Pass --clean --if-exists so in-place restores cleanly replace existing public objects.
#   2. Rewrite `CREATE SCHEMA public;` -> `CREATE SCHEMA IF NOT EXISTS public;`.
#   3. Strip Supabase-managed `public.rls_auto_enable()` function & its ACLs.
#   4. Strip `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin ...`.
#   5. Never modify anything inside `COPY ... FROM stdin;` ... `\.` data blocks.
# Strip password from URI into PGPASSWORD env var so credentials never appear in
# /proc/<pid>/cmdline while preserving full libpq URI host, port, and query params.
PG_URI_SCHEME="${SUPABASE_DB_BACKUP_URL%%://*}"
PG_URI_REST="${SUPABASE_DB_BACKUP_URL#*://}"
if [[ "$PG_URI_REST" == *@* && "${PG_URI_REST%%@*}" == *:* ]]; then
  PG_URI_AUTH="${PG_URI_REST%%@*}"
  PG_URI_HOSTPATH="${PG_URI_REST#*@}"
  PG_URI_USER="${PG_URI_AUTH%%:*}"
  PG_URI_PASS_RAW="${PG_URI_AUTH#*:}"
  PG_URI_PASS_ESC="${PG_URI_PASS_RAW//\\/\\\\}"
  printf -v PGPASSWORD '%b' "${PG_URI_PASS_ESC//%/\\x}"
  export PGPASSWORD
  SAFE_DB_BACKUP_URI="${PG_URI_SCHEME}://${PG_URI_USER}@${PG_URI_HOSTPATH}"
else
  SAFE_DB_BACKUP_URI="$SUPABASE_DB_BACKUP_URL"
fi

pg_dump --schema=public --clean --if-exists --no-owner --format=plain "$SAFE_DB_BACKUP_URI" \
  | awk '
      /^COPY .* FROM stdin;$/ { in_copy = 1; print; next }
      in_copy && /^\\\.$/ { in_copy = 0; print; next }
      in_copy { print; next }

      skip_rls_fn {
        if ($0 ~ /^(\$\$|\$[A-Za-z0-9_]*\$);$/) {
          skip_rls_fn = 0
        }
        next
      }

      /^DROP SCHEMA IF EXISTS public;$/ {
        next
      }

      /^DROP FUNCTION IF EXISTS public\.rls_auto_enable\(\);$/ {
        next
      }

      /^CREATE SCHEMA public;$/ {
        print "CREATE SCHEMA IF NOT EXISTS public;"
        next
      }

      /^CREATE FUNCTION public\.rls_auto_enable\(\)/ {
        skip_rls_fn = 1
        next
      }

      /^(REVOKE|GRANT) .* ON FUNCTION public\.rls_auto_enable\(\)/ {
        next
      }

      /^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin / {
        next
      }

      { print }
    ' \
  | gzip -9 > "$TMP_FILE"

# Validate archive integrity and non-trivial size BEFORE promoting or rotating
if [[ ! -s "$TMP_FILE" ]]; then
  echo "ERROR: Backup output is empty — aborting without touching existing snapshots." >&2
  exit 1
fi

FILE_BYTES="$(wc -c < "$TMP_FILE")"
if [[ "$FILE_BYTES" -lt 128 ]]; then
  echo "ERROR: Backup archive suspiciously small (${FILE_BYTES} bytes) — aborting." >&2
  exit 1
fi

gzip -t "$TMP_FILE"
if ! gzip -dc "$TMP_FILE" | awk '/^COPY public\.users / { found=1 } END { exit !found }'; then
  echo "ERROR: Backup sanity check failed (missing COPY public.users) — aborting." >&2
  exit 1
fi
mv -f "$TMP_FILE" "$FINAL_FILE"
TMP_FILE=""
echo "[$(date -u +%FT%TZ)] Verified snapshot saved: $FINAL_FILE (${FILE_BYTES} bytes)"

UPLOAD_TARGET="$FINAL_FILE"
if [[ -n "${AGE_RECIPIENT:-}" ]]; then
  if ! command -v age >/dev/null 2>&1; then
    echo "ERROR: AGE_RECIPIENT is set but 'age' binary is not installed." >&2
    exit 1
  fi
  ENC_FILE="${FINAL_FILE}.age"
  ENC_TMP="$(mktemp "${BACKUP_DIR}/.mohasba-${DATE_STAMP}.age.XXXXXX")"
  age -r "$AGE_RECIPIENT" -o "$ENC_TMP" "$FINAL_FILE"
  mv -f "$ENC_TMP" "$ENC_FILE"
  ENC_TMP=""
  rm -f "$FINAL_FILE"
  UPLOAD_TARGET="$ENC_FILE"
  echo "[$(date -u +%FT%TZ)] Encrypted snapshot with age (plaintext removed): $ENC_FILE"
fi

if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "ERROR: RCLONE_REMOTE is set but 'rclone' binary is not installed." >&2
    exit 1
  fi
  rclone copyto "$UPLOAD_TARGET" "${RCLONE_REMOTE}/$(basename "$UPLOAD_TARGET")"
  echo "[$(date -u +%FT%TZ)] Uploaded off-VPS copy to ${RCLONE_REMOTE}/$(basename "$UPLOAD_TARGET")"
fi

# Rotate local dated snapshots ONLY after a verified new snapshot succeeded
if [[ -n "${AGE_RECIPIENT:-}" ]]; then
  SNAPSHOT_PATTERN='mohasba-*.sql.gz.age'
else
  SNAPSHOT_PATTERN='mohasba-*.sql.gz'
fi
mapfile -t SNAPSHOTS < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name "$SNAPSHOT_PATTERN" | sort -r)
if [[ "${#SNAPSHOTS[@]}" -gt "$KEEP_SNAPSHOTS" ]]; then
  for OLD in "${SNAPSHOTS[@]:$KEEP_SNAPSHOTS}"; do
    if [[ "$OLD" == *.age ]]; then
      rm -f "$OLD" "${OLD%.age}"
    else
      rm -f "$OLD" "${OLD}.age"
    fi
    echo "[$(date -u +%FT%TZ)] Rotated old snapshot: $OLD"
  done
fi

BACKUP_SUCCEEDED=1
echo "[$(date -u +%FT%TZ)] Backup completed cleanly."
