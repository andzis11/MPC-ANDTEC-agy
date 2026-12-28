<div align="center">
  <img src="web/public/andtec-logo.png" alt="ANDTEC Swarm" width="380" />
  <h1>ANDTEC Swarm (MPC-ANDTEC-agy)</h1>
  <p><em>by <strong>andzis</strong></em></p>
  <p><strong>Local-first bug bounty control plane, in-scope HTTPS MITM proxy, OOB collector, and MCP server for Antigravity</strong></p>

  <p>
    <img src="https://img.shields.io/badge/by-andzis-7C5CFF?style=flat-square" alt="by andzis" />
    <img src="https://img.shields.io/badge/Version-v1.2.0--flow-0EA5E9?style=flat-square" alt="Version v1.2.0-flow" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 22" />
    <img src="https://img.shields.io/badge/SQLite-WAL_Built--in-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite WAL" />
    <img src="https://img.shields.io/badge/MCP-14_Tools_%2B_2_Resources-0EA5E9?style=flat-square" alt="MCP 14 Tools" />
    <img src="https://img.shields.io/badge/Loopback_Default-127.0.0.1-1E293B?style=flat-square" alt="Loopback First" />
  </p>
</div>

---

**ANDTEC Swarm** (`v1.2.0-flow`) is a self-hosted bug bounty control plane and Model Context Protocol (MCP) bridge built on Node.js 22+, built-in `node:sqlite` (WAL mode), and React + Tailwind CSS. It runs locally alongside Antigravity and stores scopes, decrypted proxy traffic, OOB callbacks, recon assets, LLM usage logs, and redacted finding receipts in one local SQLite database without sending engagement data to external SaaS platforms.

---

## Screenshots

### Operations Dashboard
Live overview of LLM token and cache usage, decrypted HTTPS proxy activity, local OOB callback hits, confirmed findings by severity, and the 9 built-in swarm agents.

![ANDTEC Operations Dashboard](docs/screenshots/dashboard.png)

### In-Scope HTTPS MITM Proxy & Policy Middleware
Local HTTP and HTTPS recording proxy (`:9788`) with an opt-in local Root CA (`CA (.pem)` download), automatic header injection, per-workspace rate limiting, `MITM` and `Replay` flags, and deny-wins `403 Blocked` enforcement for out-of-scope hosts.

![ANDTEC HTTPS MITM Proxy](docs/screenshots/traffic-mitm.png)

### Enriched Asset Inventory (OpenAPI, Next.js & GraphQL)
Paginated asset table with workspace, type, class, and text filters, status codes, CNAMEs, auto-detected technology stacks, and structured imports from OpenAPI specs, Next.js `_buildManifest.js`, and GraphQL operations.

![ANDTEC Asset Inventory](docs/screenshots/assets-inventory.png)

---

## Core Capabilities (`v1.2.0-flow`)

### Changes in `v1.2.0-flow`
- Blocks browser drive-by CSRF/RCE and DNS rebinding against loopback (`127.0.0.1:9787`) endpoints (`/api/*` and `/mcp`) by enforcing loopback `Host` headers, rejecting `Sec-Fetch-Site: cross-site` and untrusted or `null` `Origin` headers, and requiring `Content-Type: application/json` on non-empty request bodies.
- Enforces active WAF circuit-breaker pausing on `:9788`: outbound HTTP, HTTPS `CONNECT`, and replay requests to hosts paused after `403`/`429` bursts now stop locally with `HTTP 429` until resumed via `POST /api/proxy/resume` or the Proxy UI.
- Validates `--flag=value` target arguments and target list files (`-l`, `-list`, `-dL`, `-iL`) inside the workspace boundary, closing `127.0.0.1` fallback bypasses of `no_automated_scans` and deny-wins rules.
- Registers `intake_gate` (`intake-gate.py`) and `check_dupes` (`check_dupes.py --kill-map`) in the scoped runner catalog alongside `dupe_check`, `project_check`, `cvss_calc`, and `report_gate`.
- Wraps `syncAllWorkspaces` in a single atomic SQLite WAL transaction, serializes stdio MCP fallback without boot write storms, recovers fallback scopes from `ATTACKER-LEDGER.md`, prunes orphan workspace rows, and fixes 11-state finding classification (`NOT_REPRODUCED`, `REPRODUCED_NOT_REPORTABLE`, and negated duplicate or false-positive checklists).

### 1. Local MCP Server for Antigravity (`14 Tools + 2 Resources`)
Exposes ANDTEC to Antigravity over **Streamable HTTP** (`http://127.0.0.1:9787/mcp`) and **Stdio** (`node --no-warnings=ExperimentalWarning server/mcp.mjs --stdio`):
- Workspace and scope tools: `andtec_list_workspaces`, `andtec_get_workspace`, `andtec_check_scope`
- Asset tools: `andtec_list_assets`, `andtec_import_assets` (supports `text`, `har`, `json`, `openapi`, `nextjs`, `graphql`, and optional `baseUrl`)
- Traffic and replay tools: `andtec_query_traffic`, `andtec_replay_request`
- OOB callback tools: `andtec_create_oob_token`, `andtec_poll_oob_hits`
- Scoped CLI runner: `andtec_run_tool` (enforces deny-wins Scope Guard and passes `NODE_EXTRA_CA_CERTS` / `ANDTEC_CA_CERT`)
- Findings and report gate tools: `andtec_list_findings`, `andtec_record_finding`, `andtec_calculate_cvss`, `andtec_run_report_gate`
- Resources: `andtec://overview`, `andtec://workspaces`

In `--stdio` mode, `server/mcp.mjs` forwards JSON-RPC requests to the live `127.0.0.1:9787/mcp` daemon so calls appear in the Web UI in real time, falling back to local SQLite if the daemon is offline. Tool catalog lookups are cached in memory so `andtec_check_scope` responds in under 10 ms.

### 2. In-Scope HTTPS MITM Proxy & Workspace Middleware (`127.0.0.1:9788`)
- Generates a local ECDSA P-256 Root CA (`data/ca/andtec-root-ca.cert.pem`) and signs per-host leaf certificates on demand with `ALPNProtocols: ['http/1.1']` and LRU caching. Downloadable via `GET /api/proxy/ca.pem` or `/api/proxy/ca.crt`.
- Decrypts HTTPS traffic only for in-scope (and loopback) hosts when MITM is enabled; out-of-scope hosts are rejected with HTTP `403` under strict scope or left as transparent TCP tunnels when strict scope is off.
- Decodes `gzip`, `br`, and `deflate` response bodies for storage in `traffic_logs` while streaming raw upstream bytes untouched to clients.
- Injects per-workspace custom headers (such as program research identification headers) and throttles requests with a smooth leaky-bucket rate limiter (`max_rps`), auto-parsed from `scope.md` or editable via `PATCH /api/workspaces/:slug` and the Workspace Inspect modal.
- Automatically enriches asset `status_code`, technology headers (`Cloudflare`, `CloudFront`, `AWS API Gateway`, `Next.js`, `Nginx`, etc.), and HTTP method tags from captured responses, and triggers WAF pause alerts on repeated `403`/`429` bursts.

### 3. Deny-Wins Scope Guard & Active Workspace Sync
- Parses `scope.md` rules including plain or bold `Forbidden tools:` lines, `No automated scans: true`, required research headers, and `max_rps` limits.
- Preserves URL path prefixes (`https://github.com/org` stays scoped to `github.com/org` rather than widening to all of `github.com`) and distinguishes exact apex exclusions from wildcard rules so passive tools (`subfinder`, `amass`, `gau`, `dnsx`) can enumerate `*.domain.com` while active HTTP probes to the excluded apex remain blocked.
- Supports fast single-workspace sync (`POST /api/workspaces/:slug/sync`), mtime-based incremental rescanning, recursive recon file counting, and a debounced `fs.watch` listener on the active target directory.

### 4. Bulk & Specialized Asset Importers
- Parses and deduplicates plain text (`subfinder`, `httpx`, `gau` with ANSI stripping), HAR archives, JSON/JSONL (`httpx -json` tech and CNAME extraction), OpenAPI 3.x / Swagger 2.0 specs (HTTP methods, parameter names, and auth schemes), Next.js `_buildManifest.js` route manifests (regex-only, no `eval`), and GraphQL operations (introspection JSON, SDL, and compiled Apollo AST chunks).
- Provides paginated filtering on `GET /api/assets` (`workspace`, `type`, `classification`, `status`, `q`, `limit`, `offset`, `total`) and inline updates via `PATCH /api/assets/:id`.

### 5. OOB Callback Collector (`127.0.0.1:9789`)
- Generates unique local callback URLs (`http://127.0.0.1:9789/t/<token>`) with real-time SSE hit streaming.
- Supports starting an optional `interactsh-client` session from the UI when externally reachable DNS or HTTP callbacks are needed.

### 6. Findings Workbench, Auto-Redaction & Markdown Export
- Manages candidate and confirmed findings with CVSS 3.1/4.0 vector scoring (`cvss_calc.py`), evidence receipt binding, and pre-submit report gate checks (`report_gate.py`, `project_check.py`).
- Automatically redacts `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, `X-Workos-Authorization`, JWTs, secret query parameters, and JSON token fields (`server/redact.mjs`) when binding traffic receipts or exporting reports to `<WORKFLOW_ROOT>/targets/<slug>/findings/ANDTEC-*.md`.

### 7. Multi-Provider LLM Gateway & Hybrid Autopilot
- Connects to OpenAI-compatible gateways, local `9router`, Anthropic, Gemini, Ollama, or ACP bridges with API keys masked (`****1234`) at the server boundary.
- Supports dynamic model discovery, per-agent model overrides, native `tool_calls`, and fenced `andtec_tool` fallback execution.

---

## Architecture

```text
  Antigravity / Operator Browser
       |                  ^
       | MCP (HTTP/Stdio) | UI + REST + SSE (http://127.0.0.1:9787)
       v                  |
+----------------------------------------------------------------------+
|  ANDTEC Swarm Node 22 Server (server/index.mjs)                      |
|                                                                      |
|  - /mcp JSON-RPC 2.0 (14 tools, 2 resources)                         |
|  - Deny-Wins Scope Guard & Path Rules (server/scope.mjs)             |
|  - Local Root CA & Leaf Signer (server/ca.mjs -> data/ca/)           |
|  - In-Scope HTTPS MITM Proxy + Rate Limiter -> :9788 (proxy.mjs)     |
|  - Specialized Asset Importers (server/assets.mjs)                   |
|  - Evidence Auto-Redaction (server/redact.mjs, findings.mjs)         |
|  - Local OOB Listener + interactsh -> :9789 (server/oob.mjs)         |
|  - LLM Gateway & Autopilot Loop (server/llm.mjs, autopilot.mjs)      |
|  - Built-in SQLite WAL Store -> data/andtec.db (gitignored)          |
+----------------------------------------------------------------------+
       |
       | Reads/writes ONLY inside external parent workflow root
       v
  <WORKFLOW_ROOT>/ (outside this Git repository)
  ├── targets/<program>/   (scopes, recon, PoCs, findings, reports)
  ├── bugbounty/           (hunt-registry.jsonl, gate scripts)
  └── .mcp.json            (credential-bearing workspace MCP configs)
```

---

## Quick Start

### Prerequisites
- Node.js `>= 22.0.0` (built-in `node:sqlite`)
- OpenSSL CLI (for local Root CA and per-host MITM leaf certificate generation)
- Python 3 (optional, for `project_check.py`, `cvss_calc.py`, and `report_gate.py`)

### Install & Build UI

```bash
git clone https://github.com/andzis11/MPC-ANDTEC-agy.git
cd MPC-ANDTEC-agy

# Install frontend dependencies and build the static Vite bundle
npm --prefix web install
npm run build:web

# Start ANDTEC (UI: 9787, Proxy: 9788, OOB: 9789)
npm start
```

Open `http://127.0.0.1:9787/` in your browser. To capture decrypted HTTPS traffic for in-scope targets through `http://127.0.0.1:9788`, download the local Root CA from the **Traffic** page (`CA (.pem)`) or pass `--cacert data/ca/andtec-root-ca.cert.pem` to `curl`.

### Environment Variables (Optional)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ANDTEC_HOST` | `127.0.0.1` | Bind host (`0.0.0.0` requires `--allow-lan` and `ANDTEC_AUTH_TOKEN`) |
| `ANDTEC_PORT` | `9787` | Web UI, REST API, SSE, and `/mcp` port |
| `ANDTEC_PROXY_PORT` | `9788` | Scope-enforced HTTP/HTTPS MITM proxy port |
| `ANDTEC_OOB_PORT` | `9789` | Local OOB HTTP collector port |
| `ANDTEC_DB_PATH` | `data/andtec.db` | SQLite database file path |
| `ANDTEC_CA_DIR` | `data/ca` | Local Root CA key and certificate directory |
| `ANDTEC_WORKFLOW_ROOT` | Parent directory `..` | Root folder holding `targets/` and `bugbounty/` |
| `ANDTEC_AUTH_TOKEN` | Unset on loopback | Required bearer token when binding beyond loopback |

### Run in the Background (`systemd --user`)

Copy [andtec-flow.service.example](andtec-flow.service.example) to `~/.config/systemd/user/andtec-flow.service`, replace `/path/to/workflow` and `<USER>` with your paths, then enable and start it:

```bash
mkdir -p logs
systemctl --user daemon-reload
systemctl --user enable --now andtec-flow.service

# Management shortcuts from package.json
npm run bg:status
npm run bg:restart
npm run bg:logs
```

### Connect to Antigravity (`mcp_config.json`)

Add `andtec` to `~/.gemini/config/mcp_config.json` (Stdio bridge):

```json
{
  "mcpServers": {
    "andtec": {
      "command": "node",
      "args": [
        "--no-warnings=ExperimentalWarning",
        "/absolute/path/to/MPC-ANDTEC-agy/server/mcp.mjs",
        "--stdio"
      ]
    }
  }
}
```

Or connect over Streamable HTTP while the daemon is running:

```json
{
  "mcpServers": {
    "andtec": {
      "url": "http://127.0.0.1:9787/mcp"
    }
  }
}
```

### Run Test Suites
All test suites run on isolated ports (`19787-19789`), disposable `/tmp/andtec-*.db` databases, and temporary `/tmp/andtec-ca-*` certificate folders without touching your live instance:

```bash
npm run test:smoke
npm run test:phase4
node --no-warnings=ExperimentalWarning server/llm-test.mjs
node --no-warnings=ExperimentalWarning server/phase2-tools-test.mjs
node --no-warnings=ExperimentalWarning server/phase3-mcp-test.mjs
```

---

## Security & Privacy Design

1. Loopback by default: all three listeners bind to `127.0.0.1` unless both `--allow-lan` and `ANDTEC_AUTH_TOKEN` are set.
2. In-scope MITM boundary: TLS interception applies only to hosts matching the active workspace allowlist (or loopback), and upstream remote TLS certificates are verified strictly (`rejectUnauthorized: true`).
3. No shell interpolation: CLI binaries and OpenSSL commands execute with `shell: false` argument arrays, and Next.js manifest parsing uses regex extraction without `eval`.
4. Secret masking and receipt redaction: provider API keys and `.mcp.json` headers are masked at the API boundary, and bound finding evidence strips cookies, bearer tokens, JWTs, and API keys before storage and Markdown export.
5. Git isolation: [`.gitignore`](.gitignore) excludes `data/` (including `data/ca/` private keys and `andtec.db`), `logs/`, `*.db*`, `.env*`, `.mcp.json`, `mcp_config.json`, `andtec-flow.service`, `targets/`, and `reports/`.

---

Built by **[andzis](https://github.com/andzis11)**
