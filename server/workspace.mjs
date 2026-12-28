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
import { dbAll, dbGet, dbRun, withTransaction } from './db.mjs';
import { broadcast } from './events.mjs';
import { syncWorkspaceFindings } from './findings.mjs';
import { parseScopeMarkdown } from './scope.mjs';

let cachedSkills = null;
const lastSyncSignature = new Map();
let activeWatchSlug = null;
let activeWatchers = [];
let watchDebounceTimer = null;

function readIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function statMtime(p) {
  try {
    return Math.floor(fs.statSync(p).mtimeMs);
  } catch {
    return 0;
  }
}

function computeWorkspaceSignature(dir) {
  return [
    statMtime(dir),
    statMtime(path.join(dir, 'PROJECT.md')),
    statMtime(path.join(dir, 'scope.md')),
    statMtime(path.join(dir, 'ATTACKER-LEDGER.md')),
    statMtime(path.join(dir, 'dupe-ledger.md')),
    statMtime(path.join(dir, 'execution-ledger.md')),
    statMtime(path.join(dir, 'recon')),
    statMtime(path.join(dir, 'poc')),
    statMtime(path.join(dir, 'report')),
    statMtime(path.join(dir, 'findings')),
  ].join(':');
}

function countDirFiles(dirPath, depth = 0) {
  if (depth > 3) return 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let count = 0;
    for (const d of entries) {
      if (d.name === '.gitkeep' || d.name === '.git' || d.name === 'node_modules') continue;
      if (d.isFile()) {
        count += 1;
      } else if (d.isDirectory() && depth < 3) {
        count += countDirFiles(path.join(dirPath, d.name), depth + 1);
      }
    }
    return count;
  } catch {
    return 0;
  }
}

function parseProjectMeta(projectText) {
  const pick = (label, fallback = '') => {
    const m = projectText.match(new RegExp(`^-\\s*${label}\\s*:\\s*(.+)$`, 'im'));
    return m ? m[1].replace(/`/g, '').trim() : fallback;
  };
  const rawLifecycle = pick('Lifecycle status', 'ACTIVE');
  const canonicalToken = rawLifecycle.match(/^([A-Z][A-Z0-9_-]{1,31})\b/i);
  return {
    mode: pick('Engagement mode', 'bug-bounty/VDP'),
    authorization: pick('Authorization', 'pending'),
    targetSummary: pick('Target', ''),
    lane: pick('Lane', 'WEB'),
    lifecycleStatus: canonicalToken ? canonicalToken[1].toUpperCase() : rawLifecycle.slice(0, 32),
  };
}

function countLedgerRows(ledgerText) {
  if (!ledgerText) return 0;
  let rows = 0;
  for (const raw of ledgerText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    if (/^\|\s*(Phase|Step|Date|---)/i.test(line)) continue;
    rows += 1;
  }
  return rows;
}

function safeJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function formatWorkspaceRow(w) {
  if (!w) return null;
  return {
    ...w,
    in_scope: safeJson(w.in_scope_json, []),
    out_of_scope: safeJson(w.out_of_scope_json, []),
    forbidden_tools: safeJson(w.forbidden_tools_json, []),
    custom_headers: safeJson(w.custom_headers_json, {}),
    max_rps: Number(w.max_rps || 0),
    mitm_enabled: Number(w.mitm_enabled ?? 1) !== 0,
  };
}

export function syncWorkspace(slug) {
  const dir = path.join(TARGETS_ROOT, slug);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;

  const existing = dbGet('SELECT custom_headers_json, max_rps, mitm_enabled FROM workspaces WHERE slug = ?', slug);
  const existingHeaders = safeJson(existing?.custom_headers_json, {});
  const projectText = readIfExists(path.join(dir, 'PROJECT.md'));
  const scopeText = readIfExists(path.join(dir, 'scope.md'));
  const attackerLedgerText = readIfExists(path.join(dir, 'ATTACKER-LEDGER.md'));
  const ledgerText = readIfExists(path.join(dir, 'execution-ledger.md'));
  const meta = parseProjectMeta(projectText);
  const scope = parseScopeMarkdown(scopeText, projectText, attackerLedgerText);
  const ledgerRows = countLedgerRows(ledgerText);
  const reconFiles = countDirFiles(path.join(dir, 'recon'));
  const pocFiles = countDirFiles(path.join(dir, 'poc'));
  const reportFiles = countDirFiles(path.join(dir, 'report'));
  const now = new Date().toISOString();

  const mergedHeaders = { ...(scope.customHeaders || {}), ...existingHeaders };
  const resolvedMaxRps = existing && Number(existing.max_rps) > 0
    ? Number(existing.max_rps)
    : Number(scope.maxRps || 0);
  const resolvedMitm = existing ? (Number(existing.mitm_enabled ?? 1) !== 0 ? 1 : 0) : 1;

  dbRun(
    `INSERT INTO workspaces
      (slug, path, lane, mode, authorization, lifecycle_status, target_summary,
       in_scope_json, out_of_scope_json, forbidden_tools_json, no_automated_scans,
       custom_headers_json, max_rps, mitm_enabled,
       ledger_rows, recon_files, poc_files, report_files, last_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
       custom_headers_json = excluded.custom_headers_json,
       max_rps = excluded.max_rps,
       mitm_enabled = excluded.mitm_enabled,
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
    JSON.stringify(mergedHeaders),
    resolvedMaxRps,
    resolvedMitm,
    ledgerRows,
    reconFiles,
    pocFiles,
    reportFiles,
    now,
  );

  for (const pat of scope.inScope) {
    let assetType = pat.startsWith('*.') ? 'wildcard' : 'root_domain';
    let assetVal = pat;
    let classification = '';
    if (pat.includes('/')) {
      assetVal = `https://${pat}`;
      if (pat.startsWith('github.com/') || pat.startsWith('gitlab.com/')) {
        assetType = 'repo';
        classification = 'repo';
      } else {
        assetType = 'endpoint';
      }
    }
    dbRun(
      `INSERT INTO assets (workspace_slug, type, value, source, status_code, tech_json, classification, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, 'scope', NULL, '[]', ?, ?, ?)
       ON CONFLICT(workspace_slug, type, value) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      slug,
      assetType,
      assetVal,
      classification,
      now,
      now,
    );
  }

  syncWorkspaceFindings(slug);
  lastSyncSignature.set(slug, computeWorkspaceSignature(dir));
  return dbGet('SELECT * FROM workspaces WHERE slug = ?', slug);
}

export function syncAllWorkspaces({ force = false } = {}) {
  if (!fs.existsSync(TARGETS_ROOT)) return [];
  const entries = fs.readdirSync(TARGETS_ROOT, { withFileTypes: true });
  const diskSlugs = new Set();

  const synced = withTransaction(() => {
    const existingSlugs = new Set(dbAll('SELECT slug FROM workspaces').map((r) => r.slug));
    const rows = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name.startsWith('-')) continue;
      if (entry.name.startsWith('_') && !entry.name.startsWith('__andtec_')) continue;
      diskSlugs.add(entry.name);
      const dir = path.join(TARGETS_ROOT, entry.name);
      const sig = computeWorkspaceSignature(dir);
      if (!force && existingSlugs.has(entry.name) && lastSyncSignature.get(entry.name) === sig) {
        const cachedRow = dbGet('SELECT * FROM workspaces WHERE slug = ?', entry.name);
        if (cachedRow) {
          rows.push(cachedRow);
          continue;
        }
      }
      const row = syncWorkspace(entry.name);
      if (row) rows.push(row);
    }

    // Prune invalid flag-named or deleted empty orphan workspaces from DB
    for (const oldSlug of existingSlugs) {
      if (diskSlugs.has(oldSlug) || oldSlug.startsWith('demo-')) continue;
      const fCount = Number(dbGet('SELECT COUNT(*) AS c FROM findings WHERE workspace_slug = ?', oldSlug)?.c || 0);
      if (oldSlug.startsWith('-') || fCount === 0) {
        dbRun('DELETE FROM workspaces WHERE slug = ?', oldSlug);
      }
    }
    return rows;
  });

  broadcast('workspaces_synced', { count: synced.length });
  return synced;
}

export function updateWorkspaceProxyConfig(slug, { custom_headers, max_rps, mitm_enabled } = {}) {
  const existing = dbGet('SELECT * FROM workspaces WHERE slug = ?', slug);
  if (!existing) return null;

  let nextHeadersJson = existing.custom_headers_json || '{}';
  if (custom_headers !== undefined) {
    if (typeof custom_headers !== 'object' || custom_headers === null || Array.isArray(custom_headers)) {
      throw Object.assign(new Error('custom_headers must be a JSON object of key/value strings.'), { statusCode: 400 });
    }
    const clean = {};
    for (const [k, v] of Object.entries(custom_headers)) {
      const key = String(k || '').trim();
      const val = String(v ?? '').trim();
      if (!key) continue;
      if (!/^[A-Za-z0-9-]+$/.test(key)) {
        throw Object.assign(new Error(`Invalid HTTP header name: "${key}"`), { statusCode: 400 });
      }
      clean[key] = val;
    }
    nextHeadersJson = JSON.stringify(clean);
  }

  let nextMaxRps = Number(existing.max_rps || 0);
  if (max_rps !== undefined) {
    const n = Number(max_rps);
    if (!Number.isFinite(n) || n < 0 || n > 1000) {
      throw Object.assign(new Error('max_rps must be a number between 0 and 1000.'), { statusCode: 400 });
    }
    nextMaxRps = n;
  }

  let nextMitm = Number(existing.mitm_enabled ?? 1);
  if (mitm_enabled !== undefined) {
    nextMitm = mitm_enabled ? 1 : 0;
  }

  dbRun(
    'UPDATE workspaces SET custom_headers_json = ?, max_rps = ?, mitm_enabled = ?, last_synced_at = ? WHERE slug = ?',
    nextHeadersJson,
    nextMaxRps,
    nextMitm,
    new Date().toISOString(),
    slug,
  );
  broadcast('workspaces_synced', { slug });
  return getWorkspace(slug);
}

export function stopWatchingWorkspace() {
  if (watchDebounceTimer) {
    clearTimeout(watchDebounceTimer);
    watchDebounceTimer = null;
  }
  for (const w of activeWatchers) {
    try {
      w.close();
    } catch {
      // ignore close errors
    }
  }
  activeWatchers = [];
  activeWatchSlug = null;
}

export function watchWorkspace(slug) {
  if (!slug) {
    stopWatchingWorkspace();
    return;
  }
  if (activeWatchSlug === slug && activeWatchers.length > 0) return;
  stopWatchingWorkspace();

  const dir = path.join(TARGETS_ROOT, slug);
  if (!fs.existsSync(dir)) return;

  activeWatchSlug = slug;
  const triggerSync = () => {
    if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
    watchDebounceTimer = setTimeout(() => {
      watchDebounceTimer = null;
      try {
        if (activeWatchSlug === slug && fs.existsSync(dir)) {
          syncWorkspace(slug);
          broadcast('workspaces_synced', { slug });
        }
      } catch {
        // ignore transient filesystem race during edits
      }
    }, 400);
    watchDebounceTimer.unref?.();
  };

  const watchDirs = [
    dir,
    path.join(dir, 'recon'),
    path.join(dir, 'poc'),
    path.join(dir, 'report'),
    path.join(dir, 'findings'),
  ];
  for (const d of watchDirs) {
    if (!fs.existsSync(d)) continue;
    try {
      const watcher = fs.watch(d, { persistent: false }, triggerSync);
      watcher.on('error', () => {});
      activeWatchers.push(watcher);
    } catch {
      // fs.watch may be unsupported on some mount paths; degrade gracefully
    }
  }
}

export function listWorkspaces() {
  return dbAll('SELECT * FROM workspaces ORDER BY slug ASC').map(formatWorkspaceRow);
}

export function getWorkspace(slug) {
  const row = dbGet('SELECT * FROM workspaces WHERE slug = ?', slug);
  if (!row) return null;
  const dir = path.join(TARGETS_ROOT, slug);
  return {
    ...formatWorkspaceRow(row),
    project_md: readIfExists(path.join(dir, 'PROJECT.md')),
    scope_md: readIfExists(path.join(dir, 'scope.md')),
    dupe_ledger_md: readIfExists(path.join(dir, 'dupe-ledger.md')),
    execution_ledger_md: readIfExists(path.join(dir, 'execution-ledger.md')),
  };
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

const NESTED_SKILL_LIBRARIES = new Set(['hunt-packs', 'specialists', 'security', 'trailofbits', 'omop']);

function collectSkillFiles(rootDir) {
  const results = [];
  const topEntries = fs.readdirSync(rootDir, { withFileTypes: true });

  const walkNested = (dirPath, depth = 0) => {
    if (depth > 4) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dirPath, ent.name);
      if (ent.isFile() && ent.name === 'SKILL.md') {
        results.push({ id: path.basename(dirPath), skillMd: full });
      } else if (ent.isDirectory() || ent.isSymbolicLink()) {
        walkNested(full, depth + 1);
      }
    }
  };

  for (const d of topEntries) {
    if (d.name.startsWith('.')) continue;
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    if (NESTED_SKILL_LIBRARIES.has(d.name)) {
      walkNested(path.join(rootDir, d.name), 1);
      continue;
    }
    const skillMd = path.join(rootDir, d.name, 'SKILL.md');
    if (fs.existsSync(skillMd)) {
      results.push({ id: d.name, skillMd });
    }
  }
  return results;
}

export function listSkills(forceRefresh = false) {
  if (cachedSkills && !forceRefresh) return cachedSkills;
  if (!fs.existsSync(SKILLS_ROOT)) {
    cachedSkills = [];
    return cachedSkills;
  }
  const found = collectSkillFiles(SKILLS_ROOT);
  const skills = [];
  const seenIds = new Set();
  for (const { id, skillMd } of found) {
    const text = readIfExists(skillMd);
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/);
    let name = id;
    let description = '';
    if (fm) {
      const n = fm[1].match(/^name\s*:\s*(.+)$/m);
      const desc = fm[1].match(/^description\s*:\s*(.+)$/m);
      if (n) name = n[1].replace(/^["']|["']$/g, '').trim();
      if (desc) description = desc[1].replace(/^["']|["']$/g, '').trim();
    }
    const uniqueId = seenIds.has(id) ? path.relative(SKILLS_ROOT, path.dirname(skillMd)) : id;
    seenIds.add(uniqueId);
    skills.push({
      id: uniqueId,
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
  return { workspace: formatWorkspaceRow(ws), validation, output: res.stdout };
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
