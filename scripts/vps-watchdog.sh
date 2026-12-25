#!/usr/bin/env bash
# ============================================================================
# Mohasba Tracker v2 — VPS Health, Resource, Backup & Restart Watchdog
#
# Cron (every 5 minutes):
#   */5 * * * * /srv/mohasba/scripts/vps-watchdog.sh >/dev/null 2>&1
#
# Checks:
#   1. Production (127.0.0.1:3000) & Staging (127.0.0.1:3001) /api/health
#   2. Prod & Staging PG17 container health status
#   3. Root disk usage (< 85%)
#   4. Host MemAvailable (>= 1536 MB)
#   5. Production remote backup freshness (.last-remote-success < 36h)
#   6. Container restart spikes across Prod & Staging Mohasba services
#
# Alerting:
#   Deduplicated Telegram alerts via OPS_TELEGRAM_BOT_TOKEN / OPS_TELEGRAM_CHAT_ID
#   (reads from BACKUP_ENV_FILE; sends via curl --config - so token stays off argv).
#   Sends recovery notice when all checks return healthy.
# ============================================================================
set -euo pipefail

BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-}"
if [[ -z "$BACKUP_ENV_FILE" ]]; then
  if [[ -f /etc/mohasba/backup.env ]]; then
    BACKUP_ENV_FILE="/etc/mohasba/backup.env"
  elif [[ -f /srv/mohasba/.backup.env ]]; then
    BACKUP_ENV_FILE="/srv/mohasba/.backup.env"
  fi
fi
if [[ -n "$BACKUP_ENV_FILE" && -f "$BACKUP_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$BACKUP_ENV_FILE"
fi

TG_BOT_TOKEN="${OPS_TELEGRAM_BOT_TOKEN:-${FEEDBACK_TELEGRAM_BOT_TOKEN:-}}"
TG_CHAT_ID="${OPS_TELEGRAM_CHAT_ID:-${FEEDBACK_TELEGRAM_CHAT_ID:-}}"

RESOLVED_BACKUP_DIR="${BACKUP_DIR:-/srv/mohasba/backups}"
STATE_DIR="${WATCHDOG_STATE_DIR:-${RESOLVED_BACKUP_DIR}/.watchdog}"
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

ALERT_STATE_FILE="${STATE_DIR}/last-alert.state"
RESTART_STATE_FILE="${STATE_DIR}/restarts.state"
TMP_RESTARTS="${RESTART_STATE_FILE}.tmp.$$"
trap 'rm -f "$TMP_RESTARTS"' EXIT
DISK_WARN_PCT="${WATCHDOG_DISK_WARN_PCT:-85}"
RAM_MIN_MB="${WATCHDOG_RAM_MIN_MB:-1536}"
BACKUP_MAX_AGE_SEC="${WATCHDOG_BACKUP_MAX_AGE_SEC:-129600}" # 36 hours
REPEAT_ALERT_SEC="${WATCHDOG_REPEAT_ALERT_SEC:-21600}"      # 6 hours

PROD_HEALTH_URL="${WATCHDOG_PROD_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
STG_HEALTH_URL="${WATCHDOG_STG_HEALTH_URL:-http://127.0.0.1:3001/api/health}"
BACKUP_MARKER="${WATCHDOG_BACKUP_MARKER:-${RESOLVED_BACKUP_DIR}/.last-remote-success}"

CONTAINERS=(
  mohasba-app
  mohasba-prod-postgres-1
  mohasba-prod-postgrest-1
  mohasba-test-app
  mohasba-stg-postgres-1
  mohasba-stg-postgrest-1
)

ISSUES=()
ISSUE_KEYS=()

add_issue() {
  local key="$1"
  local detail="$2"
  ISSUE_KEYS+=("$key")
  ISSUES+=("$detail")
}

send_telegram() {
  local text="$1"
  if [[ -z "$TG_BOT_TOKEN" || -z "$TG_CHAT_ID" ]]; then
    echo "[watchdog] Telegram not configured; message: $text" >&2
    return 0
  fi
  curl -fsS --max-time 10 --config - \
    --data-urlencode "chat_id=${TG_CHAT_ID}" \
    --data-urlencode "text=${text}" >/dev/null 2>&1 <<EOF
url = "https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage"
EOF
}

check_http_health() {
  local key="$1"
  local label="$2"
  local url="$3"
  local body
  if ! body="$(curl -fsS --max-time 5 "$url" 2>/dev/null)"; then
    add_issue "${key}_unreachable" "${label} /api/health unreachable (${url})"
    return
  fi
  if [[ "$body" != *'"ok":true'* ]]; then
    add_issue "${key}_non_ok" "${label} /api/health returned non-ok payload"
  fi
}

# 1. HTTP Health checks
check_http_health "health_prod" "PROD" "$PROD_HEALTH_URL"
check_http_health "health_stg" "STAGING" "$STG_HEALTH_URL"

# 2. PG17 container health checks
for pg in mohasba-prod-postgres-1 mohasba-stg-postgres-1; do
  st="$(docker inspect -f '{{.State.Health.Status}}' "$pg" 2>/dev/null || echo missing)"
  if [[ "$st" != "healthy" ]]; then
    add_issue "pg_${pg}" "PostgreSQL ${pg} status=${st}"
  fi
done

# 3. Root disk usage
DISK_PCT="$(df -P / | awk 'NR==2 {gsub(/%/,"",$5); print $5}')"
if [[ -n "$DISK_PCT" && "$DISK_PCT" -ge "$DISK_WARN_PCT" ]]; then
  add_issue "disk_high" "Root disk usage at ${DISK_PCT}% (threshold ${DISK_WARN_PCT}%)"
fi

# 4. Available RAM
MEM_AVAIL_KB="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
MEM_AVAIL_MB=$(( MEM_AVAIL_KB / 1024 ))
if [[ "$MEM_AVAIL_MB" -lt "$RAM_MIN_MB" ]]; then
  add_issue "ram_low" "Low MemAvailable: ${MEM_AVAIL_MB} MB (threshold ${RAM_MIN_MB} MB)"
fi

# 5. Production backup freshness
NOW_EPOCH="$(date -u +%s)"
if [[ ! -f "$BACKUP_MARKER" ]]; then
  add_issue "backup_missing" "Missing production remote backup marker (${BACKUP_MARKER})"
else
  MARKER_EPOCH="$(stat -c %Y "$BACKUP_MARKER" 2>/dev/null || echo 0)"
  AGE_SEC=$(( NOW_EPOCH - MARKER_EPOCH ))
  if [[ "$AGE_SEC" -gt "$BACKUP_MAX_AGE_SEC" ]]; then
    AGE_HR=$(( AGE_SEC / 3600 ))
    add_issue "backup_stale" "Production backup stale: last remote success ${AGE_HR}h ago (threshold 36h)"
  fi
fi

# 6. Container restart spikes
declare -A PREV_RESTARTS=()
if [[ -f "$RESTART_STATE_FILE" ]]; then
  while IFS='=' read -r cname ccount; do
    [[ -n "$cname" ]] && PREV_RESTARTS["$cname"]="${ccount:-0}"
  done < "$RESTART_STATE_FILE"
fi

: > "$TMP_RESTARTS"
HAS_RESTART_ISSUE=0
for ctr in "${CONTAINERS[@]}"; do
  cur="$(docker inspect -f '{{.RestartCount}}' "$ctr" 2>/dev/null || echo -1)"
  if [[ "$cur" == "-1" ]]; then
    add_issue "missing_${ctr}" "Container missing: ${ctr}"
    continue
  fi
  printf '%s=%s\n' "$ctr" "$cur" >> "$TMP_RESTARTS"
  prev="${PREV_RESTARTS[$ctr]:-}"
  if [[ -n "$prev" && "$cur" -gt "$prev" ]]; then
    delta=$(( cur - prev ))
    HAS_RESTART_ISSUE=1
    add_issue "restart_${ctr}" "Container ${ctr} restarted (+${delta}, total=${cur})"
  fi
done

commit_restarts_state() {
  if [[ -f "$TMP_RESTARTS" ]]; then
    mv "$TMP_RESTARTS" "$RESTART_STATE_FILE"
    chmod 600 "$RESTART_STATE_FILE"
  fi
}

if [[ "$HAS_RESTART_ISSUE" -eq 0 ]]; then
  commit_restarts_state
fi

# 7. Deduplicated alert / recovery dispatch (hash stable keys, not volatile numeric telemetry)
if [[ "${#ISSUES[@]}" -gt 0 ]]; then
  SIG="$(printf '%s\n' "${ISSUE_KEYS[@]}" | sort | sha256sum | awk '{print $1}')"
  PREV_SIG=""
  PREV_TS=0
  if [[ -f "$ALERT_STATE_FILE" ]]; then
    PREV_SIG="$(awk -F'|' '{print $1}' "$ALERT_STATE_FILE" 2>/dev/null || true)"
    PREV_TS="$(awk -F'|' '{print $2}' "$ALERT_STATE_FILE" 2>/dev/null || echo 0)"
  fi

  SHOULD_NOTIFY=0
  if [[ "$SIG" != "$PREV_SIG" ]]; then
    SHOULD_NOTIFY=1
  elif (( NOW_EPOCH - PREV_TS >= REPEAT_ALERT_SEC )); then
    SHOULD_NOTIFY=1
  fi

  if [[ "$SHOULD_NOTIFY" -eq 1 ]]; then
    MSG="🚨 [Mohasba VPS Watchdog] Alert ($(date -u +%Y-%m-%dT%H:%M:%SZ)):"
    for item in "${ISSUES[@]}"; do
      MSG+=$'\n'"• ${item}"
    done
    if send_telegram "$MSG"; then
      printf '%s|%s\n' "$SIG" "$NOW_EPOCH" > "$ALERT_STATE_FILE"
      chmod 600 "$ALERT_STATE_FILE"
      commit_restarts_state
    else
      echo "[watchdog] Failed to send Telegram alert; will retry on next tick." >&2
    fi
  else
    commit_restarts_state
  fi
  exit 0
fi

# All healthy — emit recovery notification if previously alerting
if [[ -f "$ALERT_STATE_FILE" ]]; then
  if send_telegram "✅ [Mohasba VPS Watchdog] All checks recovered (Prod/Staging healthy, Disk ${DISK_PCT}%, RAM avail ${MEM_AVAIL_MB} MB)."; then
    rm -f "$ALERT_STATE_FILE"
  else
    echo "[watchdog] Failed to send recovery Telegram notice; will retry on next tick." >&2
  fi
fi

# Optional external dead-man's-switch heartbeat (outside VPS failure domain, e.g. Healthchecks.io)
if [[ -n "${WATCHDOG_HEARTBEAT_URL:-}" ]]; then
  curl -fsS --max-time 8 --config - >/dev/null 2>&1 <<EOF || true
url = "${WATCHDOG_HEARTBEAT_URL}"
EOF
fi
