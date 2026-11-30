<div align="center">
  <img src="web/public/andtec-logo.png" alt="ANDTEC Swarm" width="380" />
  <h1>ANDTEC Swarm (MPC-ANDTEC-agy)</h1>
  <p><em>by <strong>andzis</strong></em></p>
  <p><strong>Local-first bug bounty control plane, scope-enforced proxy, OOB collector, and MCP server for Antigravity</strong></p>

  <p>
    <img src="https://img.shields.io/badge/by-andzis-7C5CFF?style=flat-square" alt="by andzis" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 22" />
    <img src="https://img.shields.io/badge/SQLite-WAL_Built--in-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite WAL" />
    <img src="https://img.shields.io/badge/MCP-14_Tools_%2B_2_Resources-0EA5E9?style=flat-square" alt="MCP 14 Tools" />
    <img src="https://img.shields.io/badge/Loopback_Default-127.0.0.1-1E293B?style=flat-square" alt="Loopback First" />
  </p>
</div>

---

**ANDTEC Swarm** is a self-hosted bug bounty operations platform and Model Context Protocol (MCP) bridge built on Node.js 22+, built-in `node:sqlite` (WAL mode), and React + Tailwind CSS. It runs cleanly on localhost alongside Antigravity and keeps scopes, proxy captures, OOB callbacks, recon assets, LLM interactions, and evidence-backed findings in one local workspace without sending engagement data to third-party SaaS dashboards.

---

## Screenshots

### Operations Dashboard
Real-time telemetry for LLM token and cache usage, live HTTP proxy captures, OOB listener state, confirmed findings distribution by severity, and the 9 registered swarm agents.

![ANDTEC Operations Dashboard](docs/screenshots/dashboard.png)

### Swarm Autopilot & OOB Callback Collector
Autonomous multi-agent swarm loop (`Decomposer -> Planner -> Executor -> Validator`) with token budgets, execution trace logs, local HTTP OOB collector (`127.0.0.1:9789`), and an optional `interactsh-client` toggle.

![ANDTEC Swarm Autopilot and OOB Collector](docs/screenshots/swarm-oob.png)

### Swarm Agent Chat & Hybrid Tool Execution
Interactive operator console with per-agent model overrides, searchable model picker across configured providers, scoped tool execution, and markdown responses.

![ANDTEC Swarm Agent Chat](docs/screenshots/agent-chat.png)

---

## What We Built

### 1. Local MCP Server for Antigravity (`14 Tools + 2 Resources`)
Exposes ANDTEC directly to Antigravity over both **Streamable HTTP** (`http://127.0.0.1:9787/mcp`) and **Stdio** (`node --no-warnings=ExperimentalWarning server/mcp.mjs --stdio`):
- **Workspace & Scope**: `andtec_list_workspaces`, `andtec_get_workspace`, `andtec_check_scope`
- **Assets**: `andtec_list_assets`, `andtec_import_assets`
- **Traffic & Replay**: `andtec_query_traffic`, `andtec_replay_request`
- **OOB Callbacks**: `andtec_create_oob_token`, `andtec_poll_oob_hits`
- **Tool Runner**: `andtec_run_tool` (enforces deny-wins Scope Guard before spawning security binaries)
- **Findings & Reporting Gate**: `andtec_list_findings`, `andtec_record_finding`, `andtec_calculate_cvss`, `andtec_run_report_gate`
- **Resources**: `andtec://overview`, `andtec://workspaces`

When running in `--stdio` mode, `server/mcp.mjs` automatically forwards JSON-RPC requests to the live `127.0.0.1:9787/mcp` daemon so calls stream into the Web UI in real time, and falls back to local SQLite initialization when the daemon is stopped.

### 2. Deny-Wins Scope Guard & Recording Proxy (`127.0.0.1:9788`)
- Parses target `scope.md` rules (`in_scope`, `out_of_scope`, `forbidden_tools`, `no_automated_scans`).
- Rejects out-of-scope hosts with HTTP `403` at the local HTTP proxy and blocks banned tools (for example, `nuclei` on programs forbidding automated scanning) before process execution.
- Captures request/response traffic for inspection and mutated replays, plus automatic WAF/rate-limit burst protection that pauses Autopilot on repeated `429`/`403` blocks.

### 3. OOB Callback Collector (`127.0.0.1:9789`)
- Generates tracked tokens (`http://127.0.0.1:9789/t/<token>`) for local SSRF, webhook, and callback verification with live SSE updates.
- Supports spawning an optional `interactsh-client` process from the UI when public DNS/HTTP OOB callbacks are required.

### 4. Bulk Asset Importer & Workspace Sync
- Ingests and deduplicates subdomains, endpoints, `subfinder`/`httpx`/`gau` text streams (stripping ANSI codes and `[status]` tags), browser HAR exports, and JSON/JSONL outputs into SQLite (`INSERT OR IGNORE`).
- Synchronizes target workspaces from an external parent workflow root (`<WORKFLOW_ROOT>/targets/`, configurable via `ANDTEC_WORKFLOW_ROOT`).

### 5. Findings Workbench, Evidence Binding & Markdown Export
- Full Finding Detail Drawer for severity, CVSS 3.1 vector calculation, state transitions, PoC command tracking, and evidence receipt binding (linking Traffic IDs, OOB tokens, or artifacts).
- Exports submission-ready Markdown reports back to `<WORKFLOW_ROOT>/targets/<slug>/findings/ANDTEC-*.md` and integrates with external workspace validation and report gate scripts (`project_check.py`, `report_gate.py`).

### 6. Multi-Provider LLM Gateway & Hybrid Autopilot
- Connects to OpenAI-compatible gateways, local `9router` (`http://127.0.0.1:20128/v1`), Anthropic, Gemini, Ollama, or ACP bridges with API keys stored locally in SQLite and masked (`****1234`) in every API response and UI view.
- Supports dynamic model discovery, searchable model selection, and both native OpenAI `tool_calls` and fenced `andtec_tool` fallback blocks.

---

## Architecture

```text
  Antigravity / Operator Browser
       |                  ^
       | MCP (HTTP/Stdio) | UI + REST + SSE (http://127.0.0.1:9787)
       v                  |
+-------------------------------------------------------------------+
|  ANDTEC Swarm Node 22 Server (server/index.mjs)                   |
|                                                                   |
|  - /mcp JSON-RPC 2.0 (14 tools, 2 resources)                      |
|  - Deny-Wins Scope Guard (server/scope.mjs)                       |
|  - LLM Gateway & Autopilot Loop (server/llm.mjs, autopilot.mjs)   |
|  - Recording Proxy Listener -> 127.0.0.1:9788 (server/proxy.mjs)  |
|  - Local OOB Listener + interactsh -> 127.0.0.1:9789 (oob.mjs)    |
|  - Built-in SQLite WAL Store -> data/andtec.db (gitignored)       |
+-------------------------------------------------------------------+
       |
       | Reads/writes ONLY inside external parent workflow root
       v
  <WORKFLOW_ROOT>/ (outside this Git repository)
  ├── targets/<program>/   (scopes, PoCs, findings, reports)
  ├── bugbounty/           (hunt-registry.jsonl, gate scripts)
  └── .mcp.json            (credential-bearing workspace MCP configs)
```

---

## Quick Start

### Prerequisites
- Node.js `>= 22.0.0` (`node:sqlite` built-in)
- Python 3 (optional, for workspace `project_check.py` / `cvss_calc.py` / `report_gate.py` integration scripts)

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

Open `http://127.0.0.1:9787/` in your browser.

### Environment Variables (Optional)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ANDTEC_HOST` | `127.0.0.1` | Bind host (`0.0.0.0` requires `--allow-lan` and `ANDTEC_AUTH_TOKEN`) |
| `ANDTEC_PORT` | `9787` | Web UI, REST API, SSE, and `/mcp` port |
| `ANDTEC_PROXY_PORT` | `9788` | Scope-enforced HTTP recording proxy port |
| `ANDTEC_OOB_PORT` | `9789` | Local OOB HTTP collector port |
| `ANDTEC_DB_PATH` | `data/andtec.db` | SQLite database file path |
| `ANDTEC_WORKFLOW_ROOT` | Parent directory `..` | Root folder holding `targets/` and `bugbounty/` |
| `ANDTEC_AUTH_TOKEN` | Unset on loopback | Required bearer token when exposing beyond loopback |

### Run Automatically in the Background (`systemd --user`)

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

Add `andtec` to your Antigravity `~/.gemini/config/mcp_config.json` (Stdio bridge):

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

Or connect via Streamable HTTP while the daemon is active:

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
Every automated suite spawns on isolated ports (`19787-19789`) and disposable `/tmp/andtec-*.db` files:

```bash
npm run test:smoke
node --no-warnings=ExperimentalWarning server/llm-test.mjs
node --no-warnings=ExperimentalWarning server/phase2-tools-test.mjs
node --no-warnings=ExperimentalWarning server/phase3-mcp-test.mjs
```

---

## Security & Privacy Design

1. **Loopback by Default**: All three servers bind strictly to `127.0.0.1` unless both `--allow-lan` and `ANDTEC_AUTH_TOKEN` are provided.
2. **No Shell Execution**: CLI tools execute via `child_process.spawn(..., { shell: false })`.
3. **Secret Masking**: API keys saved in SQLite and credentials parsed from external `.mcp.json` files are masked before any API response reaches the UI or MCP clients.
4. **Git Isolation**: [`.gitignore`](.gitignore) excludes `data/`, `logs/`, `*.db*`, `*.sqlite*`, `.env*`, `.mcp.json`, `mcp_config.json`, `andtec-flow.service`, `targets/`, and `reports/` so credentials, captured HTTP traffic, and private vulnerability reports never leave your local machine.

---

Built by **[andzis](https://github.com/andzis11)**
