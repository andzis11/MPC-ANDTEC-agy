import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getRootCaPaths } from './ca.mjs';
import {
  BUGBOUNTY_ROOT,
  HOST,
  LOCAL_BIN,
  LOGS_DIR,
  OOB_PORT,
  PORT,
  PROXY_PORT,
  TARGETS_ROOT,
  WORKFLOW_ROOT,
} from './config.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { checkScope } from './scope.mjs';

const TOOL_SPECS = [
  { name: 'subfinder', category: 'recon', network: true, hint: '-d example.com -silent', description: 'Passive subdomain discovery' },
  { name: 'amass', category: 'recon', network: true, hint: 'enum -passive -d example.com', description: 'Attack surface mapping & passive DNS' },
  { name: 'dnsx', category: 'recon', network: true, hint: '-d example.com -silent', description: 'Fast DNS resolution & probing' },
  { name: 'naabu', category: 'active_scan', network: true, hint: '-host 127.0.0.1 -p 80,443 -silent', description: 'Fast port scanner' },
  { name: 'httpx', category: 'http_probe', network: true, hint: '-u http://127.0.0.1:9789 -status-code -title -silent', description: 'HTTP probing & tech detection' },
  { name: 'katana', category: 'active_scan', network: true, hint: '-u https://example.com -d 2 -silent', description: 'Next-gen web crawler & JS endpoint extractor' },
  { name: 'gau', category: 'recon', network: true, hint: 'example.com', description: 'Fetch archived URLs from AlienVault/Wayback/CommonCrawl' },
  { name: 'uro', category: 'recon', network: false, hint: '--help', description: 'Deduplicate URLs for focused testing' },
  { name: 'ffuf', category: 'active_scan', network: true, hint: '-u https://example.com/FUZZ -w wordlist.txt', description: 'Fast web fuzzer' },
  { name: 'dirsearch', category: 'active_scan', network: true, hint: '-u https://example.com', description: 'Web path scanner' },
  { name: 'arjun', category: 'active_scan', network: true, hint: '-u https://example.com', description: 'HTTP parameter discovery suite' },
  { name: 'nuclei', category: 'active_scan', network: true, hint: '-u https://example.com -severity medium,high,critical', description: 'Template-based vulnerability scanner' },
  { name: 'dalfox', category: 'active_scan', network: true, hint: 'url https://example.com/?q=test', description: 'XSS scanner & parameter analyzer' },
  { name: 'sqlmap', category: 'active_scan', network: true, hint: '-u https://example.com/?id=1 --batch', description: 'SQL injection detection & exploitation' },
  { name: 'wafw00f', category: 'http_probe', network: true, hint: 'https://example.com', description: 'Web Application Firewall detector' },
  { name: 'gitleaks', category: 'secret_scan', network: false, hint: 'detect --source targets/example-reference --no-git', description: 'Secret scanner for git repos & files' },
  { name: 'trufflehog', category: 'secret_scan', network: false, hint: 'filesystem targets/example-reference', description: 'Verified secret scanner' },
  { name: 'semgrep', category: 'secret_scan', network: false, hint: '--config auto targets/example-reference', description: 'Static analysis SAST rules engine' },
  { name: 'curl', category: 'http_probe', network: true, hint: '-i http://127.0.0.1:9789/t/test', description: 'Targeted HTTP request probe' },
  {
    name: 'intake_gate',
    category: 'workflow_gate',
    network: false,
    pythonScript: path.join(BUGBOUNTY_ROOT, 'bin', 'intake-gate.py'),
    hint: 'example-reference --offline',
    description: '5-source pre-execution anti-dupe intake gate (reports, targets, hunt-registry, ANDTEC, GitHub 30d saturation)',
  },
  {
    name: 'project_check',
    category: 'workflow_gate',
    network: false,
    pythonScript: path.join(BUGBOUNTY_ROOT, 'tools', 'project_check.py'),
    hint: 'targets/example-reference',
    description: 'Validate canonical target directory, ledger format, and pre-hunt dedup gate',
  },
  {
    name: 'dupe_check',
    category: 'workflow_gate',
    network: false,
    pythonScript: path.join(BUGBOUNTY_ROOT, 'bin', 'dupe-check.py'),
    hint: 'example-reference "idor"',
    description: 'Pre-hunt duplicate recon across ANDTEC, GitHub, NVD & live hacktivity',
  },
  {
    name: 'check_dupes',
    category: 'workflow_gate',
    network: false,
    pythonScript: path.join(WORKFLOW_ROOT, '.omp', 'skills', 'pre-submit-dedup', 'scripts', 'check_dupes.py'),
    hint: '--target-name example-reference --kill-map',
    description: 'Pre-hunt repo kill-map (--kill-map) and 5-layer pre-submit root-cause dedup scanner',
  },
  {
    name: 'cvss_calc',
    category: 'workflow_gate',
    network: false,
    pythonScript: path.join(BUGBOUNTY_ROOT, 'tools', 'cvss_calc.py'),
    hint: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N',
    description: 'Compute verified CVSS 3.1/4.0 vector score',
  },
  {
    name: 'report_gate',
    category: 'workflow_gate',
    network: false,
    pythonScript: path.join(BUGBOUNTY_ROOT, 'tools', 'report_gate.py'),
    hint: 'targets/example-reference/report',
    description: 'Run §7.5 pre-submit report quality gate',
  },
];

const activeChildren = new Map();
const liveOutputBuffers = new Map();
let catalogCache = null;
let catalogCacheTs = 0;
const CATALOG_TTL_MS = 60_000;

function resolveBinary(spec) {
  if (spec.pythonScript) {
    return fs.existsSync(spec.pythonScript) ? spec.pythonScript : null;
  }
  const localCandidate = path.join(LOCAL_BIN, spec.name);
  if (fs.existsSync(localCandidate)) return localCandidate;
  try {
    const resolved = execFileSync('which', [spec.name], { encoding: 'utf8' }).trim();
    return resolved || null;
  } catch {
    return null;
  }
}

export function getToolCatalog(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && catalogCache && now - catalogCacheTs < CATALOG_TTL_MS) {
    return catalogCache;
  }
  catalogCache = TOOL_SPECS.map((spec) => {
    const resolvedPath = resolveBinary(spec);
    return {
      name: spec.name,
      category: spec.category,
      network: spec.network,
      hint: spec.hint,
      description: spec.description,
      available: Boolean(resolvedPath),
      binaryPath: resolvedPath,
    };
  });
  catalogCacheTs = now;
  return catalogCache;
}

const TARGET_FLAGS = new Set(['-u', '--url', '-d', '--domain', '-host', '--host', '-target', '--target']);
const LIST_FLAGS = new Set(['-l', '-list', '--list', '-dl', '-il']);
const MAX_LIST_FILE_BYTES = 4 * 1024 * 1024;

function resolveScopedListFile(rawFile, workspaceSlug = null) {
  const candidates = [];
  if (workspaceSlug && !path.isAbsolute(rawFile)) {
    candidates.push(path.resolve(TARGETS_ROOT, workspaceSlug, rawFile));
  }
  candidates.push(path.resolve(WORKFLOW_ROOT, rawFile));
  const wfRootResolved = path.resolve(WORKFLOW_ROOT);

  for (const cand of candidates) {
    const insideWorkflow = cand === wfRootResolved || cand.startsWith(wfRootResolved + path.sep);
    if (!insideWorkflow) continue;
    try {
      const st = fs.statSync(cand);
      if (st.isFile() && st.size <= MAX_LIST_FILE_BYTES) {
        return cand;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function extractTargetArgs(args, workspaceSlug = null) {
  const targets = [];
  const invalidListFiles = [];

  const addListFileTargets = (rawFile) => {
    const resolved = resolveScopedListFile(String(rawFile || '').trim(), workspaceSlug);
    if (!resolved) {
      invalidListFiles.push(String(rawFile || ''));
      return;
    }
    const content = fs.readFileSync(resolved, 'utf8');
    let count = 0;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      targets.push(line);
      count += 1;
    }
    if (count === 0) {
      invalidListFiles.push(`${rawFile} (empty target list)`);
    }
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i]);
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0 && token.startsWith('-')) {
      const flagPart = token.slice(0, eqIdx);
      const valPart = token.slice(eqIdx + 1).trim();
      if (TARGET_FLAGS.has(flagPart) || TARGET_FLAGS.has(flagPart.toLowerCase())) {
        if (valPart) targets.push(valPart);
        continue;
      }
      if (LIST_FLAGS.has(flagPart) || LIST_FLAGS.has(flagPart.toLowerCase())) {
        addListFileTargets(valPart);
        continue;
      }
    }

    if ((TARGET_FLAGS.has(token) || TARGET_FLAGS.has(token.toLowerCase())) && args[i + 1]) {
      targets.push(String(args[i + 1]));
      i += 1;
      continue;
    }
    if ((LIST_FLAGS.has(token) || LIST_FLAGS.has(token.toLowerCase())) && args[i + 1]) {
      addListFileTargets(String(args[i + 1]));
      i += 1;
      continue;
    }
    if (/^https?:\/\//i.test(token)) {
      targets.push(token);
      continue;
    }
    if (!token.startsWith('-') && /^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/.*)?$/i.test(token)) {
      targets.push(token);
      continue;
    }
    if (!token.startsWith('-') && /^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(token)) {
      if (!/\.(txt|json|jsonl|md|py|mjs|yaml|yml|log|csv|sh|sol)$/i.test(token)) {
        targets.push(token);
      }
    }
  }
  return { targets, invalidListFiles };
}

function appendExecutionLedger(workspaceSlug, { phase = 'HUNT', toolName, args, status, artifactRel }) {
  const ledgerPath = path.join(TARGETS_ROOT, workspaceSlug, 'execution-ledger.md');
  if (!fs.existsSync(ledgerPath)) return;
  const cmdStr = `${toolName} ${args.join(' ')}`.replace(/\|/g, '/').replace(/\s+/g, ' ').trim().slice(0, 140);
  const safeArtifact = (artifactRel || 'evidence/').replace(/\|/g, '/');
  const row = `| ${phase.replace(/\|/g, '/')} | \`${toolName}\` | \`${cmdStr}\` | ${status} | \`${safeArtifact}\` | Executed via ANDTEC Tool Runner |\n`;
  const current = fs.readFileSync(ledgerPath, 'utf8');
  const prefix = current.endsWith('\n') ? '' : '\n';
  fs.appendFileSync(ledgerPath, prefix + row, 'utf8');
}

export function listToolRuns(limit = 50) {
  return dbAll('SELECT * FROM tool_runs ORDER BY started_at DESC LIMIT ?', limit);
}

export function getToolRun(id) {
  const row = dbGet('SELECT * FROM tool_runs WHERE id = ?', id);
  if (!row) return null;
  let output = liveOutputBuffers.get(id) || '';
  if (!output && row.stdout_path) {
    const abs = path.isAbsolute(row.stdout_path) ? row.stdout_path : path.join(WORKFLOW_ROOT, row.stdout_path);
    if (fs.existsSync(abs)) {
      output = fs.readFileSync(abs, 'utf8');
    }
  }
  return { ...row, output };
}

export function runTool({
  toolName,
  args = [],
  workspaceSlug = null,
  taskId = null,
  agentId = 'main-agent',
  useProxy = true,
  appendLedger = false,
  phase = 'HUNT',
}) {
  const spec = TOOL_SPECS.find((t) => t.name === toolName);
  if (!spec) {
    const err = new Error(`Tool "${toolName}" is not in the ANDTEC allowlisted catalog.`);
    err.statusCode = 400;
    throw err;
  }
  if (!Array.isArray(args)) {
    const err = new Error('Tool args must be an array of strings.');
    err.statusCode = 400;
    throw err;
  }
  const cleanArgs = args.map((a) => String(a));
  const resolved = resolveBinary(spec);
  if (!resolved) {
    const err = new Error(`Binary or script for "${toolName}" was not found on this host.`);
    err.statusCode = 404;
    throw err;
  }

  const wsRow = workspaceSlug ? dbGet('SELECT * FROM workspaces WHERE slug = ?', workspaceSlug) : null;
  const runId = `run_${crypto.randomBytes(5).toString('hex')}`;
  const now = new Date().toISOString();

  // Always check tool policy & target scope before spawning
  const { targets, invalidListFiles } = extractTargetArgs(cleanArgs, workspaceSlug);
  const recordBlockedRun = (reason) => {
    dbRun(
      `INSERT INTO tool_runs (id, workspace_slug, task_id, agent_id, tool_name, args_json, status, exit_code, stdout_path, error_message, started_at, ended_at)
       VALUES (?, ?, ?, ?, ?, ?, 'blocked', 403, '', ?, ?, ?)`,
      runId,
      workspaceSlug,
      taskId,
      agentId,
      toolName,
      JSON.stringify(cleanArgs),
      reason,
      now,
      now,
    );
    broadcast('tool_status', dbGet('SELECT * FROM tool_runs WHERE id = ?', runId));
    const err = new Error(reason);
    err.statusCode = 403;
    throw err;
  };

  if (invalidListFiles.length > 0) {
    recordBlockedRun(
      `Scope Guard blocked unreadable, empty, or out-of-workspace target list file(s): ${invalidListFiles.join(', ')}`,
    );
  }

  if (spec.network) {
    if (targets.length === 0) {
      recordBlockedRun(
        `Network tool "${toolName}" requires an explicit target host/URL or readable target list file (-l/-dL) for Scope Guard validation.`,
      );
    }
    for (const target of targets) {
      const check = checkScope(wsRow, target, toolName);
      if (!check.allowed) {
        recordBlockedRun(check.reason);
      }
    }
  } else {
    const policyCheck = checkScope(wsRow, '127.0.0.1', toolName);
    if (!policyCheck.allowed) {
      recordBlockedRun(policyCheck.reason);
    }
  }

  const logDir = workspaceSlug && fs.existsSync(path.join(TARGETS_ROOT, workspaceSlug))
    ? path.join(TARGETS_ROOT, workspaceSlug, 'evidence')
    : LOGS_DIR;
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, `tool-${runId}.log`);
  const relLogFile = path.relative(WORKFLOW_ROOT, logFile);

  const spawnCmd = spec.pythonScript ? 'python3' : resolved;
  const spawnArgs = spec.pythonScript ? [resolved, ...cleanArgs] : cleanArgs;

  const env = {
    ...process.env,
    PATH: `${LOCAL_BIN}:${process.env.PATH || ''}`,
  };
  if (useProxy && spec.network) {
    const proxyUrl = `http://${HOST}:${PROXY_PORT}`;
    const { certPath } = getRootCaPaths();
    env.HTTP_PROXY = proxyUrl;
    env.HTTPS_PROXY = proxyUrl;
    env.http_proxy = proxyUrl;
    env.https_proxy = proxyUrl;
    env.NO_PROXY = `${HOST}:${PORT},${HOST}:${OOB_PORT}`;
    if (fs.existsSync(certPath)) {
      env.NODE_EXTRA_CA_CERTS = certPath;
      env.ANDTEC_CA_CERT = certPath;
    }
  }

  dbRun(
    `INSERT INTO tool_runs (id, workspace_slug, task_id, agent_id, tool_name, args_json, status, exit_code, stdout_path, error_message, started_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, 'running', NULL, ?, '', ?, NULL)`,
    runId,
    workspaceSlug,
    taskId,
    agentId,
    toolName,
    JSON.stringify(cleanArgs),
    relLogFile,
    now,
  );
  liveOutputBuffers.set(runId, '');
  broadcast('tool_status', dbGet('SELECT * FROM tool_runs WHERE id = ?', runId));

  const child = spawn(spawnCmd, spawnArgs, {
    cwd: WORKFLOW_ROOT,
    env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeChildren.set(runId, child);

  const writeStream = fs.createWriteStream(logFile, { flags: 'a' });
  const appendChunk = (chunk, streamName) => {
    const text = chunk.toString();
    writeStream.write(text);
    const prev = liveOutputBuffers.get(runId) || '';
    const next = (prev + text).slice(-128 * 1024);
    liveOutputBuffers.set(runId, next);
    broadcast('tool_output', { runId, stream: streamName, chunk: text });
  };

  child.stdout.on('data', (c) => appendChunk(c, 'stdout'));
  child.stderr.on('data', (c) => appendChunk(c, 'stderr'));

  child.on('close', (code, signal) => {
    activeChildren.delete(runId);
    writeStream.end();
    const endedAt = new Date().toISOString();
    const existing = dbGet('SELECT status FROM tool_runs WHERE id = ?', runId);
    const status = existing?.status === 'killed' || signal === 'SIGTERM' || signal === 'SIGKILL'
      ? 'killed'
      : code === 0 ? 'done' : 'failed';

    dbRun(
      'UPDATE tool_runs SET status = ?, exit_code = ?, ended_at = ? WHERE id = ?',
      status,
      code ?? (status === 'killed' ? 143 : 1),
      endedAt,
      runId,
    );

    if (appendLedger && workspaceSlug && status === 'done') {
      try {
        appendExecutionLedger(workspaceSlug, {
          phase,
          toolName,
          args: cleanArgs,
          status: 'RUN',
          artifactRel: relLogFile,
        });
      } catch {
        // do not fail run status on ledger append issue
      }
    }

    broadcast('tool_status', dbGet('SELECT * FROM tool_runs WHERE id = ?', runId));
  });

  child.on('error', (err) => {
    activeChildren.delete(runId);
    writeStream.end();
    dbRun(
      "UPDATE tool_runs SET status = 'failed', exit_code = 1, error_message = ?, ended_at = ? WHERE id = ?",
      err.message,
      new Date().toISOString(),
      runId,
    );
    broadcast('tool_status', dbGet('SELECT * FROM tool_runs WHERE id = ?', runId));
  });

  return dbGet('SELECT * FROM tool_runs WHERE id = ?', runId);
}

export function killToolRun(runId) {
  const child = activeChildren.get(runId);
  if (!child) return false;
  dbRun("UPDATE tool_runs SET status = 'killed' WHERE id = ?", runId);
  child.kill('SIGTERM');
  setTimeout(() => {
    if (activeChildren.has(runId)) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 2000);
  return true;
}
