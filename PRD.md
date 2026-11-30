# Product Requirements Document (PRD): ANDTEC

- **Project Name:** ANDTEC (`ANDTEC Swarm`)
- **Workspace Directory:** `<WORKFLOW_ROOT>/andtec-flow/`
- **UI Language:** English
- **Version:** `1.0.0-flow` (Draft for Sign-Off)
- **Date:** 2026-11-30
- **Owner:** Operator (`andzis`)

---

## 1. Executive Summary & Vision

**ANDTEC** is a lightweight, self-hosted bug-bounty control plane and hybrid multi-agent orchestration platform built natively on top of the existing `<WORKFLOW_ROOT>` ecosystem.

It delivers the visual observability, live HTTP traffic recording, OOB callback collection, token telemetry, and multi-agent autopilot experience inspired by ARTEX, while eliminating heavy runtime dependencies (no Docker, no PostgreSQL, no Go/pip host setup) and avoiding runaway LLM API bills via a **Hybrid Brain** architecture:

1. **Antigravity MCP Mode (Zero Extra API Cost):** ANDTEC exposes a local MCP server so Antigravity acts as the primary reasoning engine while ANDTEC handles real-time visual monitoring, HTTP traffic capture, OOB hits, tool execution, scope enforcement, and canonical ledger updates.
2. **Standalone Swarm Autopilot Mode (BYOK / Local / 9router):** ANDTEC also supports autonomous multi-agent loops (`Goal Decomposer -> Planner -> Main Agent / Specialists -> PoC Validator`) backed by OpenAI-compatible APIs, Anthropic, Gemini, Ollama, or the existing local `9router` / `tools/acp-bridge` stack, with strict token budgets and WAF circuit breakers.

---

## 2. Core Design Tenets

1. **Lightweight-First:** Single Node.js v22 backend using built-in `node:sqlite` (WAL mode) plus a React + Vite + Tailwind frontend. Target footprint: **<= 350 MB RAM** during normal operation, cold start under 3 seconds.
2. **Zero-Duplication Workspace Integration:** Directly reads and writes the existing canonical v2 engagement folders in `<WORKFLOW_ROOT>/targets/`, `bugbounty/hunt-registry.jsonl`, `bugbounty/bin/*`, `bugbounty/tools/*`, `.omp/skills/`, and `.mcp.json`. Every file written to a target directory must pass `bugbounty/tools/project_check.py`.
3. **Evidence-First Bug Bounty Discipline:** Findings are tied to real proof (captured HTTP request/response IDs, OOB callback hit IDs, PoC scripts, and `report_gate.py` / `cvss_calc.py` verification). Unverified guesses stay `CANDIDATE`, never `CONFIRMED`.
4. **Deny-Wins Scope & Localhost Safety:** Binds strictly to `127.0.0.1` by default. Scope rules parsed from `targets/<program>/scope.md` and `PROJECT.md` are enforced centrally in both the HTTP proxy and tool runner.

---

## 3. Non-Goals (Scope Boundaries)

To prevent feature drift during implementation, the following are explicitly **out of scope** for v1:

- Multi-tenant SaaS hosting, public internet exposure, or complex team RBAC (single-operator local console only).
- Replacing full Burp Suite / Caido active fuzzing suites (ANDTEC's proxy handles recording, filtering, scope checks, replay, and finding evidence binding; heavy fuzzing delegates to installed CLI tools like `ffuf`, `nuclei`, `dalfox`, `sqlmap`).
- Auto-submitting reports to HackerOne, Bugcrowd, Immunefi, or vendor emails (human approval after `report_gate.py PASS` is mandatory).
- Installing or bundling Docker/Kali images (ANDTEC invokes binaries already installed in `~/.local/bin/` and scripts in `bugbounty/`).

---

## 4. Visual Architecture & UI Specification (English)

The frontend replicates the high-density dark observability aesthetic of the reference dashboard in **English**.

### 4.1 Design System & Brand Assets
- **Brand Assets (`web/public/`):**
  - `andtec-logo.png`: Transparent horizontal wordmark (`A ANDTEC / INNOVATIVE TECHNOLOGY`) used in the expanded sidebar header.
  - `andtec-mark.png`: Transparent square circuit-`A` mark used in the collapsed sidebar, top-right `ANDTEC Swarm` badge, and bottom operator profile card.
  - `favicon.png`: 64x64 browser favicon derived from `andtec-mark.png`.
- **Theme:** Deep obsidian/navy dark mode (`#0B0D14` canvas, `#111522` surface cards, `#181D2F` elevated controls, `#23293F` subtle borders).
- **Accents:** ANDTEC Electric Cyan (`#38BDF8` / `#22D3EE` primary highlight & active states) paired with Steel Blue (`#1D4ED8`) and Violet (`#7C5CFF` secondary chart series), Amber (`#F59E0B` High severity & warnings), Crimson (`#EF4444` Critical & Stop Autopilot), Emerald (`#22C55E` Online / Active / HTTP 200), Slate (`#64748B` Low & metadata).
- **Typography:** Clean sans-serif (`Inter`) for UI labels; monospace (`JetBrains Mono`) for URLs, request IDs, HTTP status codes, token counts, and terminal output.

### 4.2 Layout & Navigation Shell
- **Top Header Bar:**
  - Left: Current view title + breadcrumb (e.g., `Overview` / `ANDTEC System / Overview / Swarm`).
  - Center: Global command search (`Search tasks, assets, agents...`, shortcut `Cmd/Ctrl+K`).
  - Right: System badge (`ANDTEC Swarm · v1.0.0-flow`), settings shortcut, status indicators (`Online · Ping · Uptime · Last updated`).
- **Left Sidebar (`240px` collapsible):**
  - **OPERATIONS**
    - `Dashboard` (active default)
    - `Chat` (badge: message count)
    - `Tasks` (badge: active task count)
    - `Swarm & OOB`
    - `Findings` (badge: confirmed findings count, red pill)
    - `Traffic` (badge: `New`, violet pill)
    - `Tool Execution`
    - `LLM Recordings`
    - `Assets`
    - `Asset Sync`
    - `Workspace`
  - **SYSTEM**
    - `LLM Providers`
    - `Agents`
    - `MCP Servers`
  - **Bottom Footer Card:** Operator profile (`ANDTEC` / `Admin`) + live host telemetry (`CPU: X% | RAM: Y% | Disk: Z%`).

### 4.3 Dashboard (Overview) 5-Panel Grid
1. **LLM Token Usage (Top-Left Wide Card):**
   - Headline total tokens (e.g., `18.4M` or live formatted total), cache efficiency pill (`XX% Cache`), subtitle (`N tasks · Input + Cache + Output`).
   - Timeframe switcher (`7d`, `30d`, `3m`, `1y`), refresh & expand controls.
   - Smooth dual-line spline area chart (Total/Input+Output vs Cached tokens) + 24h average footer.
2. **Live Activity & Traffic (Top-Right Card):**
   - `Live` pulse badge, instant search box, and `Filter` popover (by workspace, method, status class `2xx/3xx/4xx/5xx`, host).
   - Real-time scrolling feed of HTTP transactions from the `:9788` recording proxy:
     - Request ID + Host + optional `Paused` warning pill (amber when WAF/rate-limit breaker trips) + timestamp.
     - Method (`GET/POST/PUT/DELETE`), path, color-coded status (`200`, `403`, `500`), response byte size.
   - Clicking any row opens a side drawer with raw Request/Response headers & body, `Replay Request`, and `Bind to Finding`.
3. **Swarm & OOB (Bottom-Left Card):**
   - `Active` / `Idle` status pill.
   - Left sub-card: **Autopilot Loop** (`N runs`, `M endpoints discovered`).
   - Right sub-card: **OOB Collector** (`Active/Stopped`, `X hits · Y tokens`).
   - Controls: primary toggle button (`Start Autopilot` / `Stop Autopilot` red), `Extract` button (extracts newly discovered hosts/endpoints/secrets from captured traffic into workspace assets), and refresh icon.
   - Bottom dual-series live activity sparkline.
4. **Confirmed Findings (Bottom-Center Card):**
   - Donut chart showing `Total` confirmed findings in center.
   - Breakdown legend: `Critical` (red), `High` (orange), `Medium` (amber), `Low` (slate). Clicking a severity jumps to `Findings` filtered by that severity.
5. **Active Agents (Bottom-Right Card):**
   - Header: `Registered Agents (9 Total)` + search & `+` create custom agent button.
   - Built-in agent cards with `Built-in` tag, bound tool count, and real-time progress/activity bar:
     - `Goal Decomposer` (breaks target & scope into testable intents)
     - `Planner` (prioritizes attack surface & multi-step chains)
     - `Main Agent` (executes CLI tools, proxy probes, and PoC scripts)
     - Plus 6 specialist roles (`Recon Scout`, `Vuln Hunter`, `PoC Validator`, `Gate Auditor`, `OOB Watcher`, `Dupe Checker`).

---

## 5. Technical Architecture

```mermaid
flowchart LR
  UI["React + Vite + Tailwind UI<br/>(127.0.0.1:9787)"] <-->|"REST + SSE / WS"| CORE["ANDTEC Core Server<br/>(Node.js v22 ESM)"]
  CORE <--> DB[("SQLite WAL<br/>andtec-flow/data/andtec.db")]
  CORE <--> PROXY["Recording HTTP Proxy<br/>(127.0.0.1:9788)"]
  CORE <--> OOB["OOB Collector<br/>(127.0.0.1:9789 + Interactsh)"]
  CORE <--> RUNNER["Tool Runner + Scope Guard<br/>(~/.local/bin + bugbounty/)"]
  RUNNER -->|"HTTP_PROXY"| PROXY
  CORE <--> FS["Canonical Workspace FS<br/>(targets/, bugbounty/, .omp/, .mcp.json)"]
  CORE <--> LLM["LLM Gateway<br/>(9router / acp-bridge / API / Ollama)"]
  AGY["Antigravity Agent"] <-->|"Local MCP (stdio / HTTP)"| MCP["ANDTEC MCP Endpoint"]
  MCP <--> CORE
```

### 5.1 Directory Structure (`<WORKFLOW_ROOT>/andtec-flow/`)

```text
andtec-flow/
├── PRD.md                    # This specification
├── package.json              # Root scripts: start, dev, build, test
├── bin/
│   └── andtec                # Single-command launcher (binds 127.0.0.1)
├── data/                     # Runtime state (gitignored): andtec.db, certs/
├── server/
│   ├── index.mjs             # HTTP API + static UI + SSE event bus (:9787)
│   ├── db.mjs                # node:sqlite schema, migrations, WAL helpers
│   ├── config.mjs            # Ports, paths, safety flags, env loader
│   ├── workspace.mjs         # Sync targets/*, PROJECT.md, scope.md, hunt-registry.jsonl
│   ├── scope.mjs             # Deny-wins scope parser & host/URL validator
│   ├── proxy.mjs             # Recording HTTP/CONNECT proxy (:9788) + WAF breaker + replay
│   ├── oob.mjs               # Local OOB HTTP collector (:9789) + optional interactsh adapter
│   ├── runner.mjs            # Safe allowlisted CLI runner + execution-ledger.md writer
│   ├── findings.mjs          # Findings sync (targets/*/findings/) + cvss_calc + report_gate
│   ├── llm.mjs               # Provider gateway, token/cache accounting, LLM recordings
│   ├── swarm.mjs             # Autopilot state machine & 9-agent orchestration loop
│   ├── mcp.mjs               # Local MCP server exposing ANDTEC controls to Antigravity
│   └── metrics.mjs           # Host CPU, RAM, Disk, ping & uptime sampler
└── web/
    ├── index.html
    ├── vite.config.js
    ├── package.json
    └── src/
        ├── App.jsx
        ├── api/              # REST + SSE client hooks
        ├── components/       # Sidebar, Topbar, Charts, TrafficDrawer, Modals
        └── pages/            # Dashboard, Chat, Tasks, SwarmOOB, Findings, Traffic,
                              # ToolExecution, LlmRecordings, Assets, AssetSync,
                              # Workspace, LlmProviders, Agents, McpServers
```

### 5.2 Network Ports (Loopback-Only Default)
*(Note: ports `8787`/`8788` were already occupied on this host, so ANDTEC defaults to `9787`–`9789`.)*

| Service | Default Address | Purpose |
|---|---|---|
| **Web UI + REST API + SSE** | `http://127.0.0.1:9787` | Dashboard frontend, API, real-time event stream, HTTP MCP endpoint |
| **Recording HTTP Proxy** | `http://127.0.0.1:9788` | Captures tool/browser traffic, enforces scope, WAF auto-pause |
| **OOB Callback Collector** | `http://127.0.0.1:9789` | Receives HTTP callbacks for unique tokens (`/t/<token>/*`) |

---

## 6. Workspace Integration Contract (Zero-Duplication)

ANDTEC treats `<WORKFLOW_ROOT>` as the **source of truth** for engagement artifacts and never invents a competing folder structure:

| Workspace Path / Script | How ANDTEC Uses It |
|---|---|
| `targets/<program>/` | Auto-discovered on startup and via `Workspace -> Rescan`. Displays all 70+ existing targets immediately. |
| `targets/<program>/PROJECT.md` | Parses `Lane`, `Engagement mode`, `Authorization`, `Lifecycle status`, `Target`. |
| `targets/<program>/scope.md` | Parses `## In-Scope Assets` and `## Out-of-Scope Assets & Exclusions` into the live **Scope Guard**. |
| `targets/<program>/execution-ledger.md` | Appends every completed tool execution as a valid 6-column row (`Phase \| Skill/tool \| Command/request \| Status \| Artifact \| Rationale`) matching `project_check.py`. |
| `targets/<program>/findings/*.md` | Indexed into `Findings` table; new confirmed findings can be exported back to canonical markdown files. |
| `bugbounty/hunt-registry.jsonl` | Parsed into `Workspace` & `Asset Sync` status overview (domain, date, status, killed hypotheses, verdict). |
| `bugbounty/bin/new-target.py` | Invoked by UI `New Workspace` modal to scaffold canonical v2 target directories. |
| `bugbounty/bin/dupe-check.py` | Invoked by `Dupe Checker` agent and `Tool Execution` preset. |
| `bugbounty/tools/project_check.py` | Invoked via `Validate Project` button and automatically after scaffolding or ledger updates. |
| `bugbounty/tools/cvss_calc.py` | Invoked directly inside the `Findings` detail drawer to calculate verified CVSS 3.1 vectors & severity. |
| `bugbounty/tools/report_gate.py` | Invoked via `Run Report Gate` button on `targets/<program>/report` to display `READY-GATE: PASS/FAIL`. |
| `.omp/skills/` (243+ skills) | Indexed for agent skill binding and searchable in the `Agents` view. |
| `.mcp.json` | Read-only display of configured external MCP servers (secrets masked in UI) + registration snippet for ANDTEC's own local MCP server. |
| `~/.local/bin/*` | Auto-detected installed offensive binaries (`subfinder`, `amass`, `dnsx`, `naabu`, `httpx`, `katana`, `gau`, `uro`, `ffuf`, `dirsearch`, `arjun`, `nuclei`, `dalfox`, `sqlmap`, `wafw00f`, `gitleaks`, `trufflehog`, `semgrep`). |

---

## 7. Data Model (SQLite `andtec.db`)

High-frequency telemetry and operational indices live in SQLite (WAL mode):

- `workspaces`: `slug` (PK), `path`, `lane`, `mode`, `authorization`, `lifecycle_status`, `target_summary`, `in_scope_json`, `out_of_scope_json`, `last_synced_at`.
- `assets`: `id`, `workspace_slug`, `type` (`root_domain|subdomain|ip|url|endpoint|repo`), `value`, `source` (`manual|recon|traffic|sync`), `status_code`, `tech_json`, `first_seen_at`, `last_seen_at`.
- `tasks`: `id`, `workspace_slug`, `title`, `goal`, `status` (`queued|running|paused|completed|failed|stopped`), `mode` (`manual|autopilot|mcp`), `token_budget`, `tokens_used`, `created_at`, `updated_at`.
- `traffic_logs`: `id`, `workspace_slug`, `task_id`, `tool_run_id`, `method`, `scheme`, `host`, `path`, `url`, `status_code`, `req_headers_json`, `req_body`, `res_headers_json`, `res_body`, `res_bytes`, `duration_ms`, `paused_flag`, `in_scope_flag`, `created_at`.
- `oob_tokens`: `token` (PK), `workspace_slug`, `task_id`, `label`, `provider` (`local|interactsh`), `callback_url`, `created_at`.
- `oob_hits`: `id`, `token`, `protocol` (`http|dns`), `remote_ip`, `method`, `path`, `headers_json`, `body`, `created_at`.
- `tool_runs`: `id`, `workspace_slug`, `task_id`, `agent_id`, `tool_name`, `args_json`, `status` (`running|done|failed|killed|blocked`), `exit_code`, `stdout_path`, `started_at`, `ended_at`.
- `findings`: `id`, `workspace_slug`, `task_id`, `title`, `vuln_class`, `cwe`, `severity` (`critical|high|medium|low|info`), `cvss_vector`, `cvss_score`, `state` (`candidate|confirmed|reproduced|false_positive|duplicate`), `file_path`, `summary`, `poc_command`, `gate_status`, `created_at`, `updated_at`.
- `finding_evidence`: `id`, `finding_id`, `kind` (`traffic|oob|file|note`), `ref_id`, `excerpt`, `created_at`.
- `llm_providers`: `id`, `name`, `kind` (`openai-compatible|anthropic|gemini|ollama|9router|acp-bridge`), `base_url`, `model`, `api_key_env_or_enc`, `is_default`, `role_tier` (`fast|strong`), `enabled`.
- `llm_recordings`: `id`, `workspace_slug`, `task_id`, `agent_id`, `provider_id`, `model`, `input_tokens`, `cached_tokens`, `output_tokens`, `latency_ms`, `cost_usd`, `prompt_json`, `response_json`, `status`, `created_at`.
- `agents`: `id`, `name`, `role`, `is_builtin`, `system_prompt`, `tools_json`, `skills_json`, `model_tier`, `progress_pct`, `status` (`idle|active|paused`), `updated_at`.
- `chat_messages`: `id`, `workspace_slug`, `task_id`, `agent_id`, `sender` (`operator|agent|system`), `content`, `meta_json`, `created_at`.
- `autopilot_runs`: `id`, `workspace_slug`, `task_id`, `status`, `iteration`, `endpoints_discovered`, `findings_count`, `pause_reason`, `started_at`, `ended_at`.

---

## 8. Functional Requirements & Safety Controls

### 8.1 Scope Guard & Authorization Lock
- Deny-wins matcher: any host matching `out_of_scope` is **always blocked**, even if matched by a broader wildcard in `in_scope`.
- Active probing tools (`httpx`, `katana`, `ffuf`, `nuclei`, `dalfox`, `sqlmap`, `naabu`) and proxy forwarding check the selected workspace's scope before sending traffic.
- If a workspace's `Authorization` is `pending` (such as `example-reference`), active probing against external domains is blocked by default; only `127.0.0.1` / `localhost` targets (for local mock testing) or explicitly authorized scope entries are allowed.

### 8.2 Recording Proxy (`:9788`) & WAF Circuit Breaker
- Records full HTTP request/response (body truncated safely at 256 KiB, binary content skipped from body storage to keep SQLite small); Phase 1 logs HTTPS `CONNECT` host/byte metadata without MITM CA setup (opt-in local MITM CA decryption planned for Phase 2/3).
- Tracks consecutive `403` / `429` responses per host within a rolling 30-second window. When threshold (default: 5 hits) is exceeded, marks traffic badge `Paused`, emits an SSE alert, and automatically pauses any running Autopilot loop for that workspace.
- Supports one-click `Replay` from the `Traffic` drawer (with editable headers/body) and logs the replayed response as a linked transaction.

### 8.3 Safe Tool Execution
- Uses `child_process.spawn(binaryPath, argsArray, { shell: false })` exclusively; never passes unescaped user/LLM strings to `/bin/sh -c`.
- Injects `HTTP_PROXY=http://127.0.0.1:9788` and `HTTPS_PROXY=http://127.0.0.1:9788` when proxy recording is enabled for the run.
- Streams `stdout` / `stderr` live via SSE to the `Tool Execution` page and saves raw output under `targets/<program>/recon/` or `targets/<program>/evidence/`.

### 8.4 Security Hygiene
- Secrets from `.mcp.json` or `llm_providers` are **never returned in plaintext** to the browser API (masked as `****last4`).
- Optional API bearer token generated on first run if `--allow-lan` is ever passed; loopback `127.0.0.1` requires no external exposure.

---

## 9. Phased Roadmap & Acceptance Criteria

### Phase 1 (M1): Core Platform, Live Dashboard, Proxy, OOB & Workspace Integration
**Goal:** A complete, fast, working local platform that mirrors the reference dashboard in English and connects live to `<WORKFLOW_ROOT>`.
- **Deliverables:**
  1. `andtec-flow` Node v22 + `node:sqlite` backend (`:9787`) with SSE live event bus and `metrics.mjs` (`CPU | RAM | Disk`, uptime, ping).
  2. Workspace sync engine reading all `targets/*` (`PROJECT.md`, `scope.md`, `findings/*`) and `bugbounty/hunt-registry.jsonl`, plus `New Workspace` modal backed by `new-target.py` + `project_check.py`.
  3. Recording HTTP Proxy (`:9788`) with live traffic stream, search/filter, WAF `Paused` auto-detector, request inspector drawer, and `Replay`.
  4. Local OOB Callback Collector (`:9789`) with token generator, live hit counter, and hit inspector.
  5. Safe Tool Execution engine wired to `~/.local/bin/` binaries and `bugbounty/` Python scripts with live terminal streaming and `execution-ledger.md` logging.
  6. Full English dark-purple/cyan React + Vite + Tailwind UI: `Dashboard` (all 5 panels live), `Traffic`, `Tool Execution`, `Swarm & OOB`, `Findings`, `Assets`, `Workspace`, and functional views for Phase 2/3 pages.
- **Acceptance Criteria:**
  - `andtec` launches cleanly on `127.0.0.1:9787`, total backend RAM <= 350 MB.
  - All existing `targets/` and `hunt-registry.jsonl` entries appear in `Workspace` and `Assets`.
  - Sending a curl request through `127.0.0.1:9788` (e.g., against a local mock server) appears in `Live Activity & Traffic` within 500 ms.
  - Hitting `http://127.0.0.1:9789/t/<token>` increments OOB hits live in `Swarm & OOB`.
  - Creating a test workspace or running a tool passes `python3 bugbounty/tools/project_check.py`.

### Phase 2 (M2): LLM Gateway, Token Telemetry, Swarm Autopilot & Chat
**Goal:** Make the `LLM Token Usage`, `LLM Recordings`, `Chat`, `Tasks`, `Agents`, and `Swarm Autopilot Loop` panels fully operational.
- **Deliverables:**
  1. `LLM Providers` CRUD supporting OpenAI-compatible, `9router` (`127.0.0.1:20128`), `tools/acp-bridge`, Anthropic, Gemini, and Ollama, with `fast` vs `strong` tier routing and connection test button.
  2. Token & cache accounting (`input_tokens`, `cached_tokens`, `output_tokens`) powering the `7d / 30d / 3m / 1y` spline chart and `LLM Recordings` inspector.
  3. Swarm Autopilot engine implementing `Goal Decomposer -> Planner -> Main Agent / Specialists -> PoC Validator` with per-task token cap, Scope Guard enforcement, WAF auto-pause, and `Extract` button (mines endpoints/hosts from traffic into `assets`).
  4. Interactive `Chat` (human-in-the-loop steering per workspace/task) and `Tasks` lifecycle manager.
  5. `Agents` management page (inspect/edit prompts, toggle tools & `.omp/skills/` bindings for all 9 built-in agents, add custom agents).
- **Acceptance Criteria:**
  - Test provider call records real tokens into `llm_recordings` and updates the Dashboard spline chart live.
  - Running Autopilot on `targets/example-reference` (against its local `poc/mock_server.py`) completes a full loop without exceeding token cap and stops cleanly when `Stop Autopilot` is clicked.

### Phase 3 (M3): Antigravity MCP Server, Findings Gate Workbench & Asset Sync
**Goal:** Enable zero-API-cost Antigravity control and complete the bug-bounty validation-to-report pipeline.
- **Deliverables:**
  1. Local MCP Server (`server/mcp.mjs`, stdio + Streamable HTTP on `/mcp`) exposing typed ANDTEC tools (`andtec_list_workspaces`, `andtec_get_scope`, `andtec_query_traffic`, `andtec_replay_request`, `andtec_create_oob_token`, `andtec_poll_oob_hits`, `andtec_run_tool`, `andtec_record_finding`, `andtec_run_report_gate`) plus `.mcp.json` setup guide inside `MCP Servers` view.
  2. `Findings` workbench: create/edit findings, bind captured `Traffic` & `OOB` evidence receipts, one-click `Calculate CVSS` (`cvss_calc.py`), one-click `Run Report Gate` (`report_gate.py`), and sync cleanly back to `targets/<program>/findings/` & `report/`.
  3. `Asset Sync` page: import scopes/subdomains from `hunt-registry.jsonl`, text/JSON/HAR files, or `subfinder`/`httpx` outputs with deduplication.
  4. Optional public OOB adapter (`interactsh-client` detection & toggle when installed).
- **Acceptance Criteria:**
  - MCP tool calls from an external client/Antigravity update the Web UI in real time.
  - `Findings` workbench runs `cvss_calc.py` and `report_gate.py` against `targets/example-reference/report` and renders `READY-GATE: PASS` in UI.

---

## 10. Settled Decisions (Phase 1 Implementation)

1. **Default Ports:** `9787` (Web UI/API), `9788` (Recording Proxy), `9789` (OOB Collector) on `127.0.0.1` (shifted from `8787/8788` due to host port usage).
2. **HTTPS Proxy Mode (Phase 1):** Plain HTTP full capture + HTTPS `CONNECT` host/byte metadata logging (zero CA cert setup); opt-in local MITM CA deferred to Phase 2/3.
3. **Approval:** Approved on 2026-11-30; Phase 1 (M1) implementation started in `<WORKFLOW_ROOT>/andtec-flow/`.
