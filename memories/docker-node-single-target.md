# Docker / Node.js Single Server Target (No Cloudflare Workers)

**Rule:** Mohasba Tracker v2 targets **Docker (`node:22-alpine`, `output: 'standalone'`) on Linux / Oracle VPS** as its single official server runtime. Do NOT restrict `src/server/*` for Cloudflare Workers (`workerd`) compatibility or avoid battle-tested Node.js libraries (e.g., `web-push`, Google OAuth).

- Keep `src/domain/*` 100% pure TypeScript (zero Node/DOM/React imports) so Web, Desktop (`Tauri v2`), and Android (`Capacitor 8`) share it cleanly.
- Cloudflare DNS / Cloudflare Tunnel (`cloudflared`) remain optional networking/reverse-proxy layers, completely independent of Cloudflare Workers.
- Zero Vercel hosting remains enforced.
