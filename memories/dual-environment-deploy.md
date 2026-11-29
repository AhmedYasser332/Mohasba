# Dual-Environment Deploy Rule

**Rule (2026-11-29 User Directive):**
- Every code update, UI fix, and database migration MUST be deployed and verified on **BOTH** the production instance and the staging/test instance — never update only one of them.
- Keep both instances strictly isolated (separate Docker containers, separate `.env` files, separate Supabase projects, separate Cron targets).
- Once the staging/test database is handed over for live friend testing, **NEVER** run destructive resets (`resetTestDb()` or Playwright E2E suites that wipe the staging DB) without explicit user authorization first.
- Never store real server IPs, passcodes, API keys, or secret URLs in repo files or memories.
