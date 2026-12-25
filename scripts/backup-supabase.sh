#!/usr/bin/env bash
# ============================================================================
# Mohasba Tracker v2 — Verified, Encrypted, GFS Off-VPS PostgreSQL 17 Backup
#
# Supports TWO capture modes:
#   1. Self-Hosted Local PG17 Docker (recommended v2.5.2+):
#      BACKUP_DOCKER_CONTAINER="mohasba-prod-postgres-1"
#      BACKUP_PG_USER="postgres"
#      BACKUP_PG_DB="postgres"
#   2. Remote PostgreSQL / Supabase Cloud Session Pooler (port 5432, NEVER 6543):
#      SUPABASE_DB_BACKUP_URL="postgresql://user:pass@host:5432/postgres?sslmode=require"
#
# Off-VPS Encryption, GFS Retention & Telegram Alerts (in chmod 600 env file):
#   AGE_RECIPIENT="age1..."                # MANDATORY (fail-closed) when RCLONE_REMOTE is set!
#   RCLONE_REMOTE="gdrive:mohasba-backups/prod" # Uses rclone with scope=drive.file
#   GFS_DAILY_KEEP="14"                    # Daily snapshots retained in /daily
#   GFS_WEEKLY_KEEP="4"                    # Friday snapshots retained in /weekly
#   GFS_MONTHLY_KEEP="6"                   # 1st-of-month snapshots retained in /monthly
#   OPS_TELEGRAM_BOT_TOKEN="..."           # Failure alerts via Telegram (ntfy retired)
#   OPS_TELEGRAM_CHAT_ID="..."
#   BACKUP_DIR="/srv/mohasba/backups"
#   KEEP_SNAPSHOTS="14"                    # Local encrypted snapshots retained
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

# Fail-closed encryption check: NEVER upload plaintext SQL dumps off-VPS
if [[ -n "${RCLONE_REMOTE:-}" && -z "${AGE_RECIPIENT:-}" ]]; then
  echo "ERROR: RCLONE_REMOTE is set without AGE_RECIPIENT. Refusing to upload unencrypted backups." >&2
  exit 1
fi

USE_DOCKER_PG=0
if [[ -n "${BACKUP_DOCKER_CONTAINER:-}" ]]; then
  USE_DOCKER_PG=1
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: BACKUP_DOCKER_CONTAINER is set but 'docker' binary is missing." >&2
    exit 1
  fi
else
  if [[ -z "${SUPABASE_DB_BACKUP_URL:-}" ]]; then
    echo "ERROR: Set BACKUP_DOCKER_CONTAINER or SUPABASE_DB_BACKUP_URL in $BACKUP_ENV_FILE." >&2
    exit 1
  fi
  if [[ "$SUPABASE_DB_BACKUP_URL" == *":6543/"* ]]; then
    echo "ERROR: Detected port 6543 (Transaction Pooler). Use Session Pooler port 5432." >&2
    exit 1
  fi
  if ! command -v pg_dump >/dev/null 2>&1; then
    echo "ERROR: pg_dump not found. Install postgresql-client-17 or use BACKUP_DOCKER_CONTAINER." >&2
    exit 1
  fi
  PG_DUMP_MAJOR="$(pg_dump --version | sed -nE 's/.* ([0-9]+)\..*/\1/p')"
  if [[ -z "$PG_DUMP_MAJOR" || "$PG_DUMP_MAJOR" -lt 17 ]]; then
    echo "ERROR: pg_dump major version >= 17 required (found: $(pg_dump --version))." >&2
    exit 1
  fi
fi

# Choose zstd -9 (preferred) with gzip -9 fallback
if command -v zstd >/dev/null 2>&1; then
  COMP_EXT="zst"
  compress_stream() { zstd -9 -T2 --quiet -c; }
  test_archive() { zstd -t --quiet "$1"; }
  decompress_stream() { zstd -dc --quiet "$1"; }
else
  COMP_EXT="gz"
  compress_stream() { gzip -9 -c; }
  test_archive() { gzip -t "$1"; }
  decompress_stream() { gzip -dc "$1"; }
fi

BACKUP_DIR="${BACKUP_DIR:-/srv/mohasba/backups}"
KEEP_SNAPSHOTS="${KEEP_SNAPSHOTS:-14}"
GFS_DAILY_KEEP="${GFS_DAILY_KEEP:-14}"
GFS_WEEKLY_KEEP="${GFS_WEEKLY_KEEP:-4}"
GFS_MONTHLY_KEEP="${GFS_MONTHLY_KEEP:-6}"
BACKUP_LABEL="${BACKUP_LABEL:-mohasba}"
DATE_STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"
DOW_UTC="$(date -u +%u)"
DOM_UTC="$(date -u +%d)"

FINAL_FILE="${BACKUP_DIR}/${BACKUP_LABEL}-${DATE_STAMP}.sql.${COMP_EXT}"
TMP_FILE=""
ENC_TMP=""
PGPASS_TMP=""
BACKUP_SUCCEEDED=0

mkdir -p "$BACKUP_DIR"
TMP_FILE="$(mktemp "${BACKUP_DIR}/.${BACKUP_LABEL}-${DATE_STAMP}.XXXXXX")"

send_failure_alert() {
  local bot_token="${OPS_TELEGRAM_BOT_TOKEN:-${FEEDBACK_TELEGRAM_BOT_TOKEN:-}}"
  local chat_id="${OPS_TELEGRAM_CHAT_ID:-${FEEDBACK_TELEGRAM_CHAT_ID:-}}"
  if [[ -n "$bot_token" && -n "$chat_id" ]] && command -v curl >/dev/null 2>&1; then
    local msg="🚨 Mohasba Backup FAILED (${BACKUP_LABEL}) on $(hostname) at $(date -u +%FT%TZ)"
    # Pass Telegram URL via stdin config (-K -) so bot token never appears in process argv
    printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$bot_token" \
      | curl -fsS --max-time 8 -X POST \
        --data-urlencode "chat_id=${chat_id}" \
        --data-urlencode "text=${msg}" \
        -K - >/dev/null 2>&1 || true
  fi
}

cleanup() {
  local exit_code=$?
  if [[ -n "$PGPASS_TMP" && -f "$PGPASS_TMP" ]]; then
    rm -f "$PGPASS_TMP"
  fi
  if [[ -n "$TMP_FILE" && -f "$TMP_FILE" ]]; then
    rm -f "$TMP_FILE"
  fi
  if [[ -n "$ENC_TMP" && -f "$ENC_TMP" ]]; then
    rm -f "$ENC_TMP"
  fi
  if [[ "$BACKUP_SUCCEEDED" -ne 1 && -n "${AGE_RECIPIENT:-}" && -f "$FINAL_FILE" ]]; then
    rm -f "$FINAL_FILE"
  fi
  if [[ "$exit_code" -ne 0 && "$BACKUP_SUCCEEDED" -ne 1 ]]; then
    send_failure_alert
  fi
}
trap cleanup EXIT

# ACL-preserving SQL sanitizer:
# - Never touches anything inside COPY ... FROM stdin; ... \. data blocks
# - Preserves ALL REVOKE ALL ... FROM PUBLIC/anon/authenticated and GRANT ... TO service_role
# - Makes public & app_meta CREATE SCHEMA idempotent and strips Supabase-cloud-only noise
sanitize_dump_sql() {
  awk '
    /^COPY .* FROM stdin;$/ { in_copy = 1; print; next }
    in_copy && /^\\\.$/ { in_copy = 0; print; next }
    in_copy { print; next }

    skip_rls_fn {
      if ($0 ~ /^(\$\$|\$[A-Za-z0-9_]*\$);$/) {
        skip_rls_fn = 0
      }
      next
    }

    /^DROP SCHEMA IF EXISTS (public|app_meta);$/ { next }
    /^DROP FUNCTION IF EXISTS public\.rls_auto_enable\(\);$/ { next }

    /^CREATE SCHEMA public;$/ {
      print "CREATE SCHEMA IF NOT EXISTS public;"
      next
    }
    /^CREATE SCHEMA app_meta;$/ {
      print "CREATE SCHEMA IF NOT EXISTS app_meta;"
      next
    }

    /^CREATE FUNCTION public\.rls_auto_enable\(\)/ {
      skip_rls_fn = 1
      next
    }

    /^(REVOKE|GRANT) .* ON FUNCTION public\.rls_auto_enable\(\)/ { next }
    /^ALTER DEFAULT PRIVILEGES FOR ROLE (supabase_admin|supabase_auth_admin|supabase_storage_admin) / { next }
    /^(GRANT|REVOKE) .* (TO|FROM) (supabase_admin|supabase_auth_admin|supabase_storage_admin|dashboard_user|pgbouncer)(;| |$)/ { next }

    { print }
  '
}

SAFE_DUMP_URI=""
if [[ "$USE_DOCKER_PG" -eq 0 ]]; then
  # Create PGPASS_TMP in the parent shell (not inside the pipeline subshell) so
  # the parent EXIT trap ALWAYS deletes the plaintext .pgpass file on exit.
  uri="$SUPABASE_DB_BACKUP_URL"
  scheme="${uri%%://*}"
  rest="${uri#*://}"
  SAFE_DUMP_URI="$uri"
  if [[ "$rest" == *@* && "${rest%%@*}" == *:* ]]; then
    auth="${rest%%@*}"
    hostpath="${rest#*@}"
    user="${auth%%:*}"
    pass_raw="${auth#*:}"
    pass_esc="${pass_raw//\\/\\\\}"
    pass_dec=""
    printf -v pass_dec '%b' "${pass_esc//%/\\x}"
    hostport="${hostpath%%/*}"
    host="${hostport%%:*}"
    port="${hostport#*:}"
    [[ "$port" == "$hostport" ]] && port="5432"
    dbpart="${hostpath#*/}"
    dbname="${dbpart%%\?*}"
    [[ -z "$dbname" ]] && dbname="postgres"
    PGPASS_TMP="$(mktemp "${BACKUP_DIR}/.pgpass.XXXXXX")"
    chmod 600 "$PGPASS_TMP"
    pgpass_escaped="${pass_dec//\\/\\\\}"
    pgpass_escaped="${pgpass_escaped//:/\\:}"
    printf '%s:%s:%s:%s:%s\n' "$host" "$port" "$dbname" "$user" "$pgpass_escaped" > "$PGPASS_TMP"
    export PGPASSFILE="$PGPASS_TMP"
    SAFE_DUMP_URI="${scheme}://${user}@${hostpath}"
  fi
fi

dump_source_sql() {
  if [[ "$USE_DOCKER_PG" -eq 1 ]]; then
    docker exec "$BACKUP_DOCKER_CONTAINER" \
      pg_dump \
      -U "${BACKUP_PG_USER:-postgres}" \
      -d "${BACKUP_PG_DB:-postgres}" \
      --schema=public \
      --schema=app_meta \
      --clean --if-exists --no-owner --format=plain
  else
    pg_dump --schema=public --schema=app_meta --clean --if-exists --no-owner --format=plain "$SAFE_DUMP_URI"
  fi
}

echo "[$(date -u +%FT%TZ)] Starting verified PG17 backup (label=${BACKUP_LABEL}, docker=${USE_DOCKER_PG}, comp=${COMP_EXT})..."

dump_source_sql | sanitize_dump_sql | compress_stream > "$TMP_FILE"

if [[ ! -s "$TMP_FILE" ]]; then
  echo "ERROR: Backup output is empty — aborting without touching existing snapshots." >&2
  exit 1
fi

FILE_BYTES="$(wc -c < "$TMP_FILE")"
if [[ "$FILE_BYTES" -lt 128 ]]; then
  echo "ERROR: Backup archive suspiciously small (${FILE_BYTES} bytes) — aborting." >&2
  exit 1
fi

test_archive "$TMP_FILE"
if ! decompress_stream "$TMP_FILE" | awk '/^COPY public\.users / { found=1 } END { exit !found }'; then
  echo "ERROR: Backup sanity check failed (missing COPY public.users) — aborting." >&2
  exit 1
fi

mv -f "$TMP_FILE" "$FINAL_FILE"
TMP_FILE=""
echo "[$(date -u +%FT%TZ)] Verified compressed snapshot: $FINAL_FILE (${FILE_BYTES} bytes)"

UPLOAD_TARGET="$FINAL_FILE"
if [[ -n "${AGE_RECIPIENT:-}" ]]; then
  if ! command -v age >/dev/null 2>&1; then
    echo "ERROR: AGE_RECIPIENT is set but 'age' binary is not installed." >&2
    exit 1
  fi
  ENC_FILE="${FINAL_FILE}.age"
  ENC_TMP="$(mktemp "${BACKUP_DIR}/.${BACKUP_LABEL}-${DATE_STAMP}.age.XXXXXX")"
  age -r "$AGE_RECIPIENT" -o "$ENC_TMP" "$FINAL_FILE"
  mv -f "$ENC_TMP" "$ENC_FILE"
  ENC_TMP=""
  rm -f "$FINAL_FILE"
  UPLOAD_TARGET="$ENC_FILE"
  echo "[$(date -u +%FT%TZ)] Encrypted snapshot with age (plaintext removed): $ENC_FILE"
fi

filter_matching_snapshots() {
  local want_age="$1"
  awk -v pfx="${BACKUP_LABEL}-" -v want_age="$want_age" '
    {
      name = $0
      sub(/^.*\//, "", name)
      if (index(name, pfx) != 1) next
      tail = substr(name, length(pfx) + 1)
      if (want_age == "1") {
        if (tail ~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.sql\.(zst|gz)\.age$/) print $0
      } else if (want_age == "0") {
        if (tail ~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.sql\.(zst|gz)$/) print $0
      } else {
        if (tail ~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.sql\.(zst|gz)(\.age)?$/) print $0
      }
    }
  '
}

prune_rclone_tier() {
  local tier_path="$1"
  local keep_count="$2"
  local lsf_out=""
  # Propagate rclone lsf failures under set -e; match literal label + exact UTC timestamp & archive suffix.
  lsf_out="$(rclone lsf --files-only "$tier_path")"
  mapfile -t REMOTE_FILES < <(
    printf '%s\n' "$lsf_out" | filter_matching_snapshots "1" | sort -r
  )
  if [[ "${#REMOTE_FILES[@]}" -gt "$keep_count" ]]; then
    for OLD_NAME in "${REMOTE_FILES[@]:$keep_count}"; do
      rclone deletefile --drive-use-trash=false "${tier_path}/${OLD_NAME}"
      echo "[$(date -u +%FT%TZ)] Pruned remote (${tier_path}): ${OLD_NAME}"
    done
  fi
}

if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "ERROR: RCLONE_REMOTE is set but 'rclone' binary is not installed." >&2
    exit 1
  fi
  REMOTE_BASE="${RCLONE_REMOTE%/}"
  UPLOAD_NAME="$(basename "$UPLOAD_TARGET")"

  # 1. Daily tier (always upload + prune strictly after verified upload)
  rclone copyto "$UPLOAD_TARGET" "${REMOTE_BASE}/daily/${UPLOAD_NAME}"
  echo "[$(date -u +%FT%TZ)] Uploaded daily snapshot to ${REMOTE_BASE}/daily/${UPLOAD_NAME}"
  prune_rclone_tier "${REMOTE_BASE}/daily" "$GFS_DAILY_KEEP"

  # 2. Weekly tier (Fridays UTC only; prune strictly inside Friday branch)
  if [[ "$DOW_UTC" == "5" ]]; then
    rclone copyto "$UPLOAD_TARGET" "${REMOTE_BASE}/weekly/${UPLOAD_NAME}"
    echo "[$(date -u +%FT%TZ)] Uploaded Friday weekly snapshot to ${REMOTE_BASE}/weekly/${UPLOAD_NAME}"
    prune_rclone_tier "${REMOTE_BASE}/weekly" "$GFS_WEEKLY_KEEP"
  fi

  # 3. Monthly tier (1st of month UTC only; prune strictly inside 1st branch)
  if [[ "$DOM_UTC" == "01" ]]; then
    rclone copyto "$UPLOAD_TARGET" "${REMOTE_BASE}/monthly/${UPLOAD_NAME}"
    echo "[$(date -u +%FT%TZ)] Uploaded 1st-of-month snapshot to ${REMOTE_BASE}/monthly/${UPLOAD_NAME}"
    prune_rclone_tier "${REMOTE_BASE}/monthly" "$GFS_MONTHLY_KEEP"
  fi

  # Stamp watchdog heartbeat ONLY after verified remote upload succeeds
  touch "${BACKUP_DIR}/.last-remote-success"
fi

# Rotate local snapshots ONLY after verified backup (+ remote upload if enabled) succeeded
# Match literal BACKUP_LABEL + exact UTC timestamp & suffix so overlapping label prefixes never collide.
if [[ -n "${AGE_RECIPIENT:-}" ]]; then
  LOCAL_WANT_AGE="1"
else
  LOCAL_WANT_AGE="0"
fi
mapfile -t SNAPSHOTS < <(find "$BACKUP_DIR" -maxdepth 1 -type f | filter_matching_snapshots "$LOCAL_WANT_AGE" | sort -r)
if [[ "${#SNAPSHOTS[@]}" -gt "$KEEP_SNAPSHOTS" ]]; then
  for OLD in "${SNAPSHOTS[@]:$KEEP_SNAPSHOTS}"; do
    rm -f "$OLD"
    echo "[$(date -u +%FT%TZ)] Rotated old local snapshot: $OLD"
  done
fi

BACKUP_SUCCEEDED=1
echo "[$(date -u +%FT%TZ)] Backup completed cleanly."
