import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  BUGBOUNTY_ROOT,
  HUNT_REGISTRY_PATH,
  MCP_JSON_PATH,
  SKILLS_ROOT,
  TARGETS_ROOT,
  WORKFLOW_ROOT,
} from './config.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { syncWorkspaceFindings } from './findings.mjs';
import { parseScopeMarkdown } from './scope.mjs';

let cachedSkills = null;

function readIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function countDirFiles(dirPath) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name !== '.gitkeep')
      .length;
  } catch {
    return 0;
  }
}

function parseProjectMeta(projectText) {
  const pick = (label, fallback = '') => {
    const m = projectText.match(new RegExp(`^-\\s*${label}\\s*:\\s*(.+)$`, 'im'));
    return m ? m[1].replace(/`/g, '').trim() : fallback;
  };
  return {
    mode: pick('Engagement mode', 'bug-bounty/VDP'),
    authorization: pick('Authorization', 'pending'),
    targetSummary: pick('Target', ''),
    lane: pick('Lane', 'WEB'),
    lifecycleStatus: pick('Lifecycle status', 'ACTIVE'),
  };
}

function countLedgerRows(ledgerText) {
  if (!ledgerText) return 0;
  let rows = 0;
  for (const raw of ledgerText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    if (line.startsWith('| Phase') || line.startsWith('|---')) continue;
    rows += 1;
  }
  return rows;
}

export function syncWorkspace(slug) {
  const dir = path.join(TARGETS_ROOT, slug);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;

  const projectText = readIfExists(path.join(dir, 'PROJECT.md'));
  const scopeText = readIfExists(path.join(dir, 'scope.md'));
  const ledgerText = readIfExists(path.join(dir, 'execution-ledger.md'));
  const meta = parseProjectMeta(projectText);
  const scope = parseScopeMarkdown(scopeText, projectText);
  const ledgerRows = countLedgerRows(ledgerText);
  const reconFiles = countDirFiles(path.join(dir, 'recon'));
  const pocFiles = countDirFiles(path.join(dir, 'poc'));
  const reportFiles = countDirFiles(path.join(dir, 'report'));
  const now = new Date().toISOString();

  dbRun(
    `INSERT INTO workspaces
      (slug, path, lane, mode, authorization, lifecycle_status, target_summary,
       in_scope_json, out_of_scope_json, forbidden_tools_json, no_automated_scans,
       ledger_rows, recon_files, poc_files, report_files, last_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       path = excluded.path,
       lane = excluded.lane,
       mode = excluded.mode,
       authorization = excluded.authorization,
       lifecycle_status = excluded.lifecycle_status,
       target_summary = excluded.target_summary,
       in_scope_json = excluded.in_scope_json,
       out_of_scope_json = excluded.out_of_scope_json,
       forbidden_tools_json = excluded.forbidden_tools_json,
       no_automated_scans = excluded.no_automated_scans,
       ledger_rows = excluded.ledger_rows,
       recon_files = excluded.recon_files,
       poc_files = excluded.poc_files,
       report_files = excluded.report_files,
       last_synced_at = excluded.last_synced_at`,
    slug,
    path.relative(WORKFLOW_ROOT, dir),
    meta.lane,
    meta.mode,
    meta.authorization,
    meta.lifecycleStatus,
    meta.targetSummary,
    JSON.stringify(scope.inScope),
    JSON.stringify(scope.outOfScope),
    JSON.stringify(scope.forbiddenTools),
    scope.noAutomatedScanners ? 1 : 0,
    ledgerRows,
    reconFiles,
    pocFiles,
    reportFiles,
    now,
  );

  for (const pat of scope.inScope) {
    const assetType = pat.startsWith('*.') ? 'wildcard' : 'root_domain';
    dbRun(
      `INSERT INTO assets (workspace_slug, type, value, source, status_code, tech_json, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, 'scope', NULL, '[]', ?, ?)
       ON CONFLICT(workspace_slug, type, value) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      slug,
      assetType,
      pat,
      now,
      now,
    );
  }

  syncWorkspaceFindings(slug);
  return dbGet('SELECT * FROM workspaces WHERE slug = ?', slug);
}

export function syncAllWorkspaces() {
  if (!fs.existsSync(TARGETS_ROOT)) return [];
  const entries = fs.readdirSync(TARGETS_ROOT, { withFileTypes: true });
  const synced = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const row = syncWorkspace(entry.name);
    if (row) synced.push(row);
  }
  broadcast('workspaces_synced', { count: synced.length });
  return synced;
}

export function listWorkspaces() {
  return dbAll('SELECT * FROM workspaces ORDER BY slug ASC').map((w) => ({
    ...w,
    in_scope: safeJson(w.in_scope_json, []),
    out_of_scope: safeJson(w.out_of_scope_json, []),
    forbidden_tools: safeJson(w.forbidden_tools_json, []),
  }));
}

export function getWorkspace(slug) {
  const row = dbGet('SELECT * FROM workspaces WHERE slug = ?', slug);
  if (!row) return null;
  const dir = path.join(TARGETS_ROOT, slug);
  return {
    ...row,
    in_scope: safeJson(row.in_scope_json, []),
    out_of_scope: safeJson(row.out_of_scope_json, []),
    forbidden_tools: safeJson(row.forbidden_tools_json, []),
    project_md: readIfExists(path.join(dir, 'PROJECT.md')),
    scope_md: readIfExists(path.join(dir, 'scope.md')),
    execution_ledger_md: readIfExists(path.join(dir, 'execution-ledger.md')),
  };
}

function safeJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function readHuntRegistry() {
  if (!fs.existsSync(HUNT_REGISTRY_PATH)) return [];
  const raw = fs.readFileSync(HUNT_REGISTRY_PATH, 'utf8');
  const items = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed));
    } catch {
      // skip invalid jsonl line
    }
  }
  return items.reverse();
}

export function listSkills(forceRefresh = false) {
  if (cachedSkills && !forceRefresh) return cachedSkills;
  if (!fs.existsSync(SKILLS_ROOT)) {
    cachedSkills = [];
    return cachedSkills;
  }
  const dirs = fs.readdirSync(SKILLS_ROOT, { withFileTypes: true });
  const skills = [];
  for (const d of dirs) {
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    const skillMd = path.join(SKILLS_ROOT, d.name, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    const text = readIfExists(skillMd);
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/);
    let name = d.name;
    let description = '';
    if (fm) {
      const n = fm[1].match(/^name\s*:\s*(.+)$/m);
      const desc = fm[1].match(/^description\s*:\s*(.+)$/m);
      if (n) name = n[1].replace(/^["']|["']$/g, '').trim();
      if (desc) description = desc[1].replace(/^["']|["']$/g, '').trim();
    }
    skills.push({
      id: d.name,
      name,
      description,
      path: path.relative(WORKFLOW_ROOT, skillMd),
    });
  }
  skills.sort((a, b) => a.id.localeCompare(b.id));
  cachedSkills = skills;
  return cachedSkills;
}

function maskSecret(val) {
  const s = String(val || '');
  if (!s) return '';
  if (s.length <= 6) return '****';
  const spaceIdx = s.indexOf(' ');
  if (spaceIdx > 0 && spaceIdx < 16) {
    const prefix = s.slice(0, spaceIdx + 1);
    const token = s.slice(spaceIdx + 1);
    return token.length <= 4 ? `${prefix}****` : `${prefix}****${token.slice(-4)}`;
  }
  return `****${s.slice(-4)}`;
}

export function readMcpConfigMasked() {
  if (!fs.existsSync(MCP_JSON_PATH)) return { path: '.mcp.json', servers: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(MCP_JSON_PATH, 'utf8'));
    const mcpServers = raw.mcpServers || {};
    const servers = Object.entries(mcpServers).map(([name, cfg]) => {
      const maskedHeaders = {};
      if (cfg.headers && typeof cfg.headers === 'object') {
        for (const [k, v] of Object.entries(cfg.headers)) {
          maskedHeaders[k] = /auth|key|token|secret|bearer/i.test(k) ? maskSecret(v) : String(v);
        }
      }
      return {
        name,
        type: cfg.type || (cfg.command ? 'stdio' : 'http'),
        url: cfg.url || null,
        command: cfg.command || null,
        args: Array.isArray(cfg.args) ? cfg.args : [],
        headers: maskedHeaders,
      };
    });
    return { path: path.relative(WORKFLOW_ROOT, MCP_JSON_PATH), servers };
  } catch (err) {
    return { path: '.mcp.json', servers: [], error: err.message };
  }
}

function execPython(scriptPath, args) {
  return new Promise((resolve) => {
    const child = spawn('python3', [scriptPath, ...args], {
      cwd: WORKFLOW_ROOT,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.on('error', (err) => {
      resolve({ exitCode: 1, stdout: '', stderr: err.message });
    });
  });
}

export async function createWorkspace({ name, lane = 'WEB', mode = 'bug-bounty/VDP' }) {
  const cleanName = String(name || '').trim();
  if (!/^[A-Za-z0-9._-]{2,64}$/.test(cleanName)) {
    throw new Error('Workspace name must match ^[A-Za-z0-9._-]{2,64}$.');
  }
  const script = path.join(BUGBOUNTY_ROOT, 'bin', 'new-target.py');
  const res = await execPython(script, [cleanName, lane, mode]);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr || res.stdout || 'Failed to create target workspace.');
  }
  const ws = syncWorkspace(cleanName);
  const validation = await validateWorkspace(cleanName);
  broadcast('workspaces_synced', { count: dbAll('SELECT slug FROM workspaces').length });
  return { workspace: ws, validation, output: res.stdout };
}

export async function validateWorkspace(slug) {
  if (!/^[A-Za-z0-9._-]+$/.test(slug)) {
    throw new Error('Invalid workspace slug.');
  }
  const targetDir = path.join(TARGETS_ROOT, slug);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`Workspace "${slug}" does not exist.`);
  }
  const script = path.join(BUGBOUNTY_ROOT, 'tools', 'project_check.py');
  const relDir = path.relative(WORKFLOW_ROOT, targetDir);
  const res = await execPython(script, [relDir]);
  const output = [res.stdout, res.stderr].filter(Boolean).join('\n');
  return {
    slug,
    passed: res.exitCode === 0,
    exitCode: res.exitCode,
    output,
  };
}
