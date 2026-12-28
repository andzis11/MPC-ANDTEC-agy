import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, ensureRuntimeDirs } from './config.mjs';

let dbInstance = null;
let activeJournalMode = 'unknown';

const BUILTIN_AGENTS = [
  {
    id: 'goal-decomposer',
    name: 'Goal Decomposer',
    role: 'decomposer',
    is_builtin: 1,
    system_prompt:
      'Break target scope and engagement rules into concrete, testable security hypotheses within strict allowlist boundaries.',
    tools_json: JSON.stringify(['scope_check', 'workspace_read']),
    skills_json: JSON.stringify(['audit-pipeline', 'recon-scope-triage']),
    model_tier: 'strong',
    progress_pct: 12,
    status: 'idle',
  },
  {
    id: 'planner',
    name: 'Planner',
    role: 'planner',
    is_builtin: 1,
    system_prompt:
      'Prioritize high-value attack surfaces, sequence multi-step exploit chains, and avoid duplicate or out-of-scope probing.',
    tools_json: JSON.stringify([
      'scope_check', 'workspace_read', 'assets_list', 'traffic_query', 'findings_list',
      'oob_create', 'oob_poll', 'dupe_check', 'hunt_registry', 'subfinder',
      'httpx', 'katana', 'gau', 'arjun', 'nuclei', 'ffuf', 'dalfox', 'sqlmap',
      'cvss_calc', 'report_gate',
    ]),
    skills_json: JSON.stringify(['creative-exploit-chains', 'web-hunt', 'bugbounty-web']),
    model_tier: 'strong',
    progress_pct: 95,
    status: 'idle',
  },
  {
    id: 'main-agent',
    name: 'Main Agent',
    role: 'executor',
    is_builtin: 1,
    system_prompt:
      'Execute scoped CLI probes, proxy replays, and PoC verification scripts, keeping every action recorded in execution-ledger.md.',
    tools_json: JSON.stringify([
      'scope_check', 'curl', 'replay_request', 'traffic_extract', 'oob_create', 'oob_poll',
      'subfinder', 'amass', 'dnsx', 'naabu', 'httpx', 'katana', 'gau', 'uro',
      'ffuf', 'dirsearch', 'arjun', 'nuclei', 'dalfox', 'sqlmap', 'wafw00f',
    ]),
    skills_json: JSON.stringify(['vuln-api-testing', 'web-recon-spa', 'waf-discipline']),
    model_tier: 'fast',
    progress_pct: 95,
    status: 'idle',
  },
  {
    id: 'recon-scout',
    name: 'Recon Scout',
    role: 'recon',
    is_builtin: 1,
    system_prompt:
      'Discover live hosts, JS routes, parameters, and passive intelligence without breaching rate limits or scope boundaries.',
    tools_json: JSON.stringify(['subfinder', 'amass', 'dnsx', 'naabu', 'httpx', 'katana', 'gau', 'uro']),
    skills_json: JSON.stringify(['recon-full', 'web-recon-spa', 'recon-scope-triage']),
    model_tier: 'fast',
    progress_pct: 60,
    status: 'idle',
  },
  {
    id: 'vuln-hunter',
    name: 'Vuln Hunter',
    role: 'hunter',
    is_builtin: 1,
    system_prompt:
      'Investigate authorization boundaries, injection points, SSRF, and business logic flaws using low-noise targeted requests.',
    tools_json: JSON.stringify(['nuclei', 'ffuf', 'dirsearch', 'arjun', 'dalfox', 'sqlmap', 'wafw00f', 'curl']),
    skills_json: JSON.stringify(['web-hunt', 'vuln-api-testing', 'fix-bypass-hunting']),
    model_tier: 'strong',
    progress_pct: 45,
    status: 'idle',
  },
  {
    id: 'poc-validator',
    name: 'PoC Validator',
    role: 'validator',
    is_builtin: 1,
    system_prompt:
      'Reproduce candidate bugs deterministically with positive and negative controls before promoting any finding to CONFIRMED.',
    tools_json: JSON.stringify(['curl', 'replay_request', 'oob_poll', 'python3']),
    skills_json: JSON.stringify(['fp-check', 'triage-validation', 'standalone-poc-packaging']),
    model_tier: 'strong',
    progress_pct: 30,
    status: 'idle',
  },
  {
    id: 'gate-auditor',
    name: 'Gate Auditor',
    role: 'auditor',
    is_builtin: 1,
    system_prompt:
      'Run project_check.py, cvss_calc.py, and report_gate.py to verify evidence hygiene and submission readiness.',
    tools_json: JSON.stringify(['project_check', 'cvss_calc', 'report_gate', 'semgrep']),
    skills_json: JSON.stringify(['severity-classification', 'evidence-hygiene', 'submit-gate-production-impact']),
    model_tier: 'strong',
    progress_pct: 50,
    status: 'idle',
  },
  {
    id: 'oob-watcher',
    name: 'OOB Watcher',
    role: 'oob',
    is_builtin: 1,
    system_prompt:
      'Generate unique OOB callback tokens, monitor live hits on the collector, and correlate callbacks back to requests.',
    tools_json: JSON.stringify(['oob_create', 'oob_poll', 'interactsh']),
    skills_json: JSON.stringify(['web-hunt', 'evidence-hygiene']),
    model_tier: 'fast',
    progress_pct: 80,
    status: 'idle',
  },
  {
    id: 'dupe-checker',
    name: 'Dupe Checker',
    role: 'dedup',
    is_builtin: 1,
    system_prompt:
      'Screen candidate bugs against prior hacktivity, GitHub disclosures, hunt-registry.jsonl, and known advisories.',
    tools_json: JSON.stringify(['dupe_check', 'hunt_registry', 'gitleaks']),
    skills_json: JSON.stringify(['pre-submit-dedup', 'trufflehog']),
    model_tier: 'fast',
    progress_pct: 25,
    status: 'idle',
  },
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspaces (
  slug TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  lane TEXT NOT NULL DEFAULT 'WEB',
  mode TEXT NOT NULL DEFAULT 'bug-bounty/VDP',
  authorization TEXT NOT NULL DEFAULT 'pending',
  lifecycle_status TEXT NOT NULL DEFAULT 'ACTIVE',
  target_summary TEXT NOT NULL DEFAULT '',
  in_scope_json TEXT NOT NULL DEFAULT '[]',
  out_of_scope_json TEXT NOT NULL DEFAULT '[]',
  forbidden_tools_json TEXT NOT NULL DEFAULT '[]',
  no_automated_scans INTEGER NOT NULL DEFAULT 0,
  custom_headers_json TEXT NOT NULL DEFAULT '{}',
  max_rps REAL NOT NULL DEFAULT 0,
  mitm_enabled INTEGER NOT NULL DEFAULT 1,
  ledger_rows INTEGER NOT NULL DEFAULT 0,
  recon_files INTEGER NOT NULL DEFAULT 0,
  poc_files INTEGER NOT NULL DEFAULT 0,
  report_files INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_slug TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'endpoint',
  value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  status_code INTEGER,
  tech_json TEXT NOT NULL DEFAULT '[]',
  classification TEXT NOT NULL DEFAULT '',
  cname TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(workspace_slug, type, value)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  title TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  mode TEXT NOT NULL DEFAULT 'manual',
  token_budget INTEGER NOT NULL DEFAULT 250000,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS traffic_logs (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT,
  task_id TEXT,
  tool_run_id TEXT,
  method TEXT NOT NULL,
  scheme TEXT NOT NULL DEFAULT 'http',
  host TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '/',
  url TEXT NOT NULL,
  status_code INTEGER,
  req_headers_json TEXT NOT NULL DEFAULT '{}',
  req_body TEXT NOT NULL DEFAULT '',
  res_headers_json TEXT NOT NULL DEFAULT '{}',
  res_body TEXT NOT NULL DEFAULT '',
  res_bytes INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  paused_flag INTEGER NOT NULL DEFAULT 0,
  in_scope_flag INTEGER NOT NULL DEFAULT 1,
  mitm_flag INTEGER NOT NULL DEFAULT 0,
  replayed_from TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oob_tokens (
  token TEXT PRIMARY KEY,
  workspace_slug TEXT,
  task_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'local',
  callback_url TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oob_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'http',
  remote_ip TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT 'GET',
  path TEXT NOT NULL DEFAULT '/',
  headers_json TEXT NOT NULL DEFAULT '{}',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_runs (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT,
  task_id TEXT,
  agent_id TEXT,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'running',
  exit_code INTEGER,
  stdout_path TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  task_id TEXT,
  title TEXT NOT NULL,
  vuln_class TEXT NOT NULL DEFAULT '',
  cwe TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'medium',
  cvss_vector TEXT NOT NULL DEFAULT '',
  cvss_score REAL,
  state TEXT NOT NULL DEFAULT 'candidate',
  file_path TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  poc_command TEXT NOT NULL DEFAULT '',
  gate_status TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finding_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  finding_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'traffic',
  ref_id TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'openai-compatible',
  base_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  api_key_masked TEXT NOT NULL DEFAULT '',
  api_key_secret TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  role_tier TEXT NOT NULL DEFAULT 'fast',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_recordings (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT,
  task_id TEXT,
  agent_id TEXT,
  provider_id TEXT,
  model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  prompt_json TEXT NOT NULL DEFAULT '[]',
  response_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ok',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'custom',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  system_prompt TEXT NOT NULL DEFAULT '',
  tools_json TEXT NOT NULL DEFAULT '[]',
  skills_json TEXT NOT NULL DEFAULT '[]',
  model_tier TEXT NOT NULL DEFAULT 'fast',
  progress_pct INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'idle',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_slug TEXT,
  task_id TEXT,
  agent_id TEXT,
  sender TEXT NOT NULL DEFAULT 'operator',
  content TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS autopilot_runs (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT,
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  iteration INTEGER NOT NULL DEFAULT 0,
  endpoints_discovered INTEGER NOT NULL DEFAULT 0,
  findings_count INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_traffic_created ON traffic_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_workspace ON traffic_logs(workspace_slug);
CREATE INDEX IF NOT EXISTS idx_traffic_ws_created ON traffic_logs(workspace_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_host ON traffic_logs(host);
CREATE INDEX IF NOT EXISTS idx_oob_hits_created ON oob_hits(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_oob_hits_token ON oob_hits(token);
CREATE INDEX IF NOT EXISTS idx_findings_ws_sev ON findings(workspace_slug, severity);
CREATE INDEX IF NOT EXISTS idx_assets_ws_val ON assets(workspace_slug, value);
CREATE INDEX IF NOT EXISTS idx_llm_rec_created ON llm_recordings(created_at DESC);
`;

function ensureColumns(db) {
  const agentCols = new Set(db.prepare('PRAGMA table_info(agents)').all().map((r) => r.name));
  if (!agentCols.has('provider_id')) {
    db.exec('ALTER TABLE agents ADD COLUMN provider_id TEXT;');
  }
  if (!agentCols.has('model_override')) {
    db.exec("ALTER TABLE agents ADD COLUMN model_override TEXT NOT NULL DEFAULT '';");
  }

  const providerCols = new Set(db.prepare('PRAGMA table_info(llm_providers)').all().map((r) => r.name));
  if (!providerCols.has('models_cache_json')) {
    db.exec("ALTER TABLE llm_providers ADD COLUMN models_cache_json TEXT NOT NULL DEFAULT '[]';");
  }

  const apCols = new Set(db.prepare('PRAGMA table_info(autopilot_runs)').all().map((r) => r.name));
  if (!apCols.has('goal')) {
    db.exec("ALTER TABLE autopilot_runs ADD COLUMN goal TEXT NOT NULL DEFAULT '';");
  }
  if (!apCols.has('token_budget')) {
    db.exec('ALTER TABLE autopilot_runs ADD COLUMN token_budget INTEGER NOT NULL DEFAULT 150000;');
  }
  if (!apCols.has('tokens_used')) {
    db.exec('ALTER TABLE autopilot_runs ADD COLUMN tokens_used INTEGER NOT NULL DEFAULT 0;');
  }
  if (!apCols.has('current_stage')) {
    db.exec("ALTER TABLE autopilot_runs ADD COLUMN current_stage TEXT NOT NULL DEFAULT 'idle';");
  }
  if (!apCols.has('trace_json')) {
    db.exec("ALTER TABLE autopilot_runs ADD COLUMN trace_json TEXT NOT NULL DEFAULT '[]';");
  }

  const wsCols = new Set(db.prepare('PRAGMA table_info(workspaces)').all().map((r) => r.name));
  if (!wsCols.has('custom_headers_json')) {
    db.exec("ALTER TABLE workspaces ADD COLUMN custom_headers_json TEXT NOT NULL DEFAULT '{}';");
  }
  if (!wsCols.has('max_rps')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN max_rps REAL NOT NULL DEFAULT 0;');
  }
  if (!wsCols.has('mitm_enabled')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN mitm_enabled INTEGER NOT NULL DEFAULT 1;');
  }

  const assetCols = new Set(db.prepare('PRAGMA table_info(assets)').all().map((r) => r.name));
  if (!assetCols.has('classification')) {
    db.exec("ALTER TABLE assets ADD COLUMN classification TEXT NOT NULL DEFAULT '';");
  }
  if (!assetCols.has('cname')) {
    db.exec("ALTER TABLE assets ADD COLUMN cname TEXT NOT NULL DEFAULT '';");
  }
  if (!assetCols.has('tags_json')) {
    db.exec("ALTER TABLE assets ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
  }
  if (!assetCols.has('notes')) {
    db.exec("ALTER TABLE assets ADD COLUMN notes TEXT NOT NULL DEFAULT '';");
  }

  const trafficCols = new Set(db.prepare('PRAGMA table_info(traffic_logs)').all().map((r) => r.name));
  if (!trafficCols.has('mitm_flag')) {
    db.exec('ALTER TABLE traffic_logs ADD COLUMN mitm_flag INTEGER NOT NULL DEFAULT 0;');
  }
}

export function initDb(dbPath = process.env.ANDTEC_DB_PATH || path.join(DATA_DIR, 'andtec.db')) {
  if (dbInstance) return dbInstance;
  ensureRuntimeDirs();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 15000;');
  db.exec('PRAGMA foreign_keys = ON;');

  try {
    const row = db.prepare('PRAGMA journal_mode = WAL;').get();
    activeJournalMode = row?.journal_mode || 'wal';
    // Verify write transaction works under WAL on current filesystem (important on fuseblk/NTFS).
    db.exec('CREATE TABLE IF NOT EXISTS _boot_check (id INTEGER PRIMARY KEY); DROP TABLE _boot_check;');
  } catch {
    const row = db.prepare('PRAGMA journal_mode = DELETE;').get();
    activeJournalMode = row?.journal_mode || 'delete';
    db.exec('CREATE TABLE IF NOT EXISTS _boot_check (id INTEGER PRIMARY KEY); DROP TABLE _boot_check;');
  }

  db.exec(SCHEMA_SQL);
  ensureColumns(db);

  const now = new Date().toISOString();
  const seedStmt = db.prepare(`
    INSERT OR IGNORE INTO agents
      (id, name, role, is_builtin, system_prompt, tools_json, skills_json, model_tier, progress_pct, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const agent of BUILTIN_AGENTS) {
    seedStmt.run(
      agent.id,
      agent.name,
      agent.role,
      agent.is_builtin,
      agent.system_prompt,
      agent.tools_json,
      agent.skills_json,
      agent.model_tier,
      agent.progress_pct,
      agent.status,
      now,
    );
  }

  dbInstance = db;
  return dbInstance;
}

export function getDb() {
  return dbInstance || initDb();
}

export function getJournalMode() {
  return activeJournalMode;
}

export function dbAll(sql, ...params) {
  return getDb().prepare(sql).all(...params);
}

export function dbGet(sql, ...params) {
  return getDb().prepare(sql).get(...params);
}

export function dbRun(sql, ...params) {
  return getDb().prepare(sql).run(...params);
}

let txDepth = 0;

export function withTransaction(fn) {
  const db = getDb();
  if (txDepth > 0) {
    return fn();
  }
  txDepth += 1;
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback error if SQLite already rolled back
    }
    throw err;
  } finally {
    txDepth -= 1;
  }
}

export function closeDb() {
  txDepth = 0;
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
