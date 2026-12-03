## SUMMARY - Centinela Cloud Deployment (30/11/2026)

**Objective**: Leave @Memorandubot operating 100% in the cloud without depending on the PC, with GitHub and Supabase MCP integrated, at $0.00 guaranteed cost.

**Status**: 
- ✅ MCP Render configured in OpenCode (remote server, 50 tools, server-side policy deny for update/delete/restart to guarantee $0.00)
- ✅ Mirror repo created: github.com/codmemoss/centinela-cloud (public, no real secrets, no certs/server.pfx exposed)
- ✅ Render service created: srv-dc6g4onf3r2c73a05lqg (plan free, Oregon, URL: https://centinela-asistente.onrender.com)
- ✅ 13 env vars from .env uploaded successfully
- ✅ Local daemon stopped (no 409 conflict on Telegram)
- ✅ Obsidian 01_ESTADO.md and 02_DECISIONES.md updated
- ✅ $0.00 cost guarantee: Render free plan, no payment method registered, suspends not charges

**Pending**:
- Health endpoint responding (Docker build in progress, may take 5-20 min first time)
- GitHub secret RENDER_URL (to be completed next session via MCP remote)
- runtime: cloud appearing in /health endpoint

**Cost**: $0.00 guaranteed - no card registered, suspends not charges.

**Skills MCP**: Only remote servers exposed (github, supabase, render) with per-server policy. No global deny. 64 tools exposed out of 96 connected (supabase: 6, github: 42, filesystem: 16, render: 16).
