import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runAgentTurn } from './agent-loop.mjs';
import { importAssets, importFromHuntRegistry } from './assets.mjs';
import {
  getAutopilotStatus,
  pauseAutopilot,
  startAutopilot,
  stopAutopilot,
} from './autopilot.mjs';
import { getRootCaDer, getRootCaPem } from './ca.mjs';
import {
  AUTH_TOKEN,
  HOST,
  OOB_PORT,
  PORT,
  PROXY_PORT,
  VERSION,
  WEB_DIST_DIR,
  WEB_PUBLIC_DIR,
} from './config.mjs';
import { closeDb, dbAll, dbGet, dbRun, getJournalMode, initDb } from './db.mjs';
import { addSseClient, broadcast, getClientCount } from './events.mjs';
import {
  addFindingEvidence,
  calculateCvss,
  createFinding,
  deleteFindingEvidence,
  exportFindingToMarkdown,
  getConfirmedFindingsStats,
  listFindings,
  runReportGate,
  updateFinding,
} from './findings.mjs';
import {
  createProvider,
  deleteProvider,
  fetchProviderModels,
  getLlmUsageSummary,
  listProviders,
  testProviderConnection,
  updateProvider,
} from './llm.mjs';
import { getMcpServerInfo, handleMcpJsonRpc } from './mcp.mjs';
import { collectMetrics, getMetrics, startMetricsSampler, stopMetricsSampler } from './metrics.mjs';
import {
  createOobToken,
  getOobStatus,
  listOobHits,
  listOobTokens,
  startInteractsh,
  startOobServer,
  stopInteractsh,
  stopOobServer,
} from './oob.mjs';
import {
  extractAssetsFromTraffic,
  getProxyStatus,
  replayTraffic,
  resumeProxy,
  setOnWafBurst,
  setProxyMitm,
  setProxyStrictScope,
  setProxyWorkspace,
  startProxyServer,
  stopProxyServer,
} from './proxy.mjs';
import { getToolCatalog, getToolRun, killToolRun, listToolRuns, runTool } from './runner.mjs';
import {
  createWorkspace,
  getWorkspace,
  listSkills,
  listWorkspaces,
  readHuntRegistry,
  readMcpConfigMasked,
  stopWatchingWorkspace,
  syncAllWorkspaces,
  syncWorkspace,
  updateWorkspaceProxyConfig,
  validateWorkspace,
  watchWorkspace,
} from './workspace.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

let mainServer = null;

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SIMPLE_FORM_CONTENT_TYPES = /^(?:text\/plain|application\/x-www-form-urlencoded|multipart\/form-data)\b/i;

function validateRequestSecurityBoundary(req) {
  // 1. DNS Rebinding protection when running unauthenticated on loopback
  if (!AUTH_TOKEN) {
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    if (rawHost) {
      let parsedHostname = rawHost;
      if (rawHost.startsWith('[')) {
        const closeIdx = rawHost.indexOf(']');
        parsedHostname = closeIdx !== -1 ? rawHost.slice(0, closeIdx + 1) : rawHost;
      } else {
        parsedHostname = rawHost.split(':')[0];
      }
      if (!LOOPBACK_HOSTS.has(parsedHostname)) {
        return {
          allowed: false,
          statusCode: 403,
          reason: `Blocked non-loopback Host header "${rawHost}" (DNS rebinding guard).`,
        };
      }
    }
  }

  // 2. Cross-Site Fetch Metadata & Origin check (blocks drive-by browser CSRF/RCE to 127.0.0.1)
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      allowed: false,
      statusCode: 403,
      reason: 'Blocked cross-site browser request (Sec-Fetch-Site: cross-site).',
    };
  }

  const origin = req.headers.origin ? String(req.headers.origin).trim() : '';
  if (origin && !AUTH_TOKEN) {
    if (origin.toLowerCase() === 'null') {
      return {
        allowed: false,
        statusCode: 403,
        reason: 'Blocked opaque/sandboxed Origin: null request.',
      };
    }
    try {
      const u = new URL(origin);
      const hostOk = LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
      const effectivePort = u.port || (u.protocol === 'https:' ? '443' : '80');
      const allowViteDev = process.env.NODE_ENV !== 'production' && effectivePort === '5173';
      const portOk = effectivePort === String(PORT) || allowViteDev;
      if (!hostOk || !portOk) {
        return {
          allowed: false,
          statusCode: 403,
          reason: `Blocked cross-origin request from "${origin}".`,
        };
      }
    } catch {
      return {
        allowed: false,
        statusCode: 403,
        reason: 'Blocked malformed Origin header.',
      };
    }
  }

  // 3. Reject CORS-preflightless browser form Content-Types on state-changing methods
  const method = String(req.method || 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const ct = String(req.headers['content-type'] || '').trim();
    if (ct && SIMPLE_FORM_CONTENT_TYPES.test(ct)) {
      return {
        allowed: false,
        statusCode: 415,
        reason: `Unsupported Content-Type "${ct}"; JSON mutations require application/json.`,
      };
    }
  }

  return { allowed: true };
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.includes('application/json')) {
        reject(Object.assign(new Error('Content-Type must be application/json'), { statusCode: 415 }));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function listAgentsFormatted() {
  return dbAll('SELECT * FROM agents ORDER BY is_builtin DESC, name ASC').map((a) => ({
    ...a,
    tools: JSON.parse(a.tools_json || '[]'),
    skills: JSON.parse(a.skills_json || '[]'),
  }));
}

function getOverviewPayload() {
  const agents = listAgentsFormatted();
  const traffic = dbAll(
    `SELECT id, workspace_slug, method, scheme, host, path, url, status_code, res_bytes,
            duration_ms, paused_flag, in_scope_flag, mitm_flag, replayed_from, created_at
     FROM traffic_logs
     ORDER BY created_at DESC
     LIMIT 25`,
  );
  const findingsStats = getConfirmedFindingsStats();
  const chatCount = Number(dbGet('SELECT COUNT(*) AS count FROM chat_messages')?.count || 0);
  const activeTaskCount = Number(
    dbGet("SELECT COUNT(*) AS count FROM tasks WHERE status IN ('queued','running','paused')")?.count || 0,
  );
  const workspacesCount = Number(dbGet('SELECT COUNT(*) AS count FROM workspaces')?.count || 0);
  const assetsCount = Number(dbGet('SELECT COUNT(*) AS count FROM assets')?.count || 0);

  return {
    version: VERSION,
    ports: { ui: PORT, proxy: PROXY_PORT, oob: OOB_PORT },
    proxy: getProxyStatus(),
    oob: getOobStatus(),
    autopilot: getAutopilotStatus(),
    llmUsage: getLlmUsageSummary('30d'),
    findingsStats,
    traffic,
    agents,
    metrics: getMetrics(),
    counts: {
      workspacesCount,
      assetsCount,
      chatCount,
      activeTaskCount,
      confirmedFindings: findingsStats.total,
      skillsCount: listSkills().length,
    },
  };
}

function serveStaticFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(filePath).pipe(res);
}

function handleStaticRequest(req, res, pathname) {
  const safePath = path.posix.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  const rel = safePath === '/' ? 'index.html' : safePath.replace(/^\/+/, '');

  const distCandidate = path.join(WEB_DIST_DIR, rel);
  if (distCandidate.startsWith(WEB_DIST_DIR) && fs.existsSync(distCandidate) && fs.statSync(distCandidate).isFile()) {
    serveStaticFile(res, distCandidate);
    return true;
  }

  const publicCandidate = path.join(WEB_PUBLIC_DIR, rel);
  if (publicCandidate.startsWith(WEB_PUBLIC_DIR) && fs.existsSync(publicCandidate) && fs.statSync(publicCandidate).isFile()) {
    serveStaticFile(res, publicCandidate);
    return true;
  }

  const distIndex = path.join(WEB_DIST_DIR, 'index.html');
  if (!rel.startsWith('api/') && fs.existsSync(distIndex)) {
    serveStaticFile(res, distIndex);
    return true;
  }

  return false;
}

async function handleApi(req, res, urlObj) {
  if (AUTH_TOKEN) {
    const authHeader = req.headers.authorization || '';
    if (authHeader !== `Bearer ${AUTH_TOKEN}`) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
  }

  const method = req.method || 'GET';
  const pathname = urlObj.pathname;

  if (method === 'GET' && pathname === '/api/health') {
    const metrics = collectMetrics();
    sendJson(res, 200, {
      status: 'ok',
      version: VERSION,
      journalMode: getJournalMode(),
      host: HOST,
      ports: { ui: PORT, proxy: PROXY_PORT, oob: OOB_PORT },
      sseClients: getClientCount(),
      metrics,
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/events') {
    addSseClient(req, res);
    return;
  }

  if (method === 'GET' && pathname === '/api/overview') {
    sendJson(res, 200, getOverviewPayload());
    return;
  }

  // Workspaces & Registry
  if (method === 'GET' && pathname === '/api/workspaces') {
    sendJson(res, 200, { workspaces: listWorkspaces(), active: getProxyStatus().activeWorkspaceSlug });
    return;
  }

  if (method === 'POST' && pathname === '/api/workspaces') {
    const body = await readJsonBody(req);
    const result = await createWorkspace(body);
    sendJson(res, 201, result);
    return;
  }

  if (method === 'POST' && pathname === '/api/workspaces/sync') {
    const force = urlObj.searchParams.get('force') !== '0';
    const synced = syncAllWorkspaces({ force });
    sendJson(res, 200, { count: synced.length, workspaces: listWorkspaces() });
    return;
  }

  if (method === 'POST' && pathname === '/api/workspaces/active') {
    const body = await readJsonBody(req);
    setProxyWorkspace(body.slug || null);
    watchWorkspace(body.slug || null);
    if (body.strictScope !== undefined) {
      setProxyStrictScope(Boolean(body.strictScope));
    }
    if (body.mitmEnabled !== undefined) {
      setProxyMitm(Boolean(body.mitmEnabled));
    }
    sendJson(res, 200, { proxy: getProxyStatus() });
    return;
  }

  const wsSyncMatch = pathname.match(/^\/api\/workspaces\/([A-Za-z0-9._-]+)\/sync$/);
  if (method === 'POST' && wsSyncMatch) {
    const synced = syncWorkspace(wsSyncMatch[1]);
    if (!synced) return sendJson(res, 404, { error: 'Workspace not found' });
    broadcast('workspaces_synced', { slug: wsSyncMatch[1] });
    sendJson(res, 200, { workspace: getWorkspace(wsSyncMatch[1]) });
    return;
  }

  const wsValidateMatch = pathname.match(/^\/api\/workspaces\/([A-Za-z0-9._-]+)\/validate$/);
  if (method === 'POST' && wsValidateMatch) {
    const result = await validateWorkspace(wsValidateMatch[1]);
    sendJson(res, 200, result);
    return;
  }

  const wsDetailMatch = pathname.match(/^\/api\/workspaces\/([A-Za-z0-9._-]+)$/);
  if (method === 'GET' && wsDetailMatch) {
    const ws = getWorkspace(wsDetailMatch[1]);
    if (!ws) return sendJson(res, 404, { error: 'Workspace not found' });
    sendJson(res, 200, { workspace: ws });
    return;
  }

  if (method === 'PATCH' && wsDetailMatch) {
    const body = await readJsonBody(req);
    const updated = updateWorkspaceProxyConfig(wsDetailMatch[1], body);
    if (!updated) return sendJson(res, 404, { error: 'Workspace not found' });
    broadcast('proxy_state', getProxyStatus());
    sendJson(res, 200, { workspace: updated, proxy: getProxyStatus() });
    return;
  }

  if (method === 'GET' && pathname === '/api/registry') {
    sendJson(res, 200, { entries: readHuntRegistry() });
    return;
  }

  // Traffic & Proxy
  if (method === 'GET' && pathname === '/api/traffic') {
    const limit = Math.min(Number(urlObj.searchParams.get('limit') || 100), 500);
    const search = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
    const ws = urlObj.searchParams.get('workspace') || '';
    const httpMethod = (urlObj.searchParams.get('method') || '').toUpperCase();
    const statusClass = urlObj.searchParams.get('statusClass') || '';

    const clauses = [];
    const params = [];
    if (ws) {
      clauses.push('workspace_slug = ?');
      params.push(ws);
    }
    if (httpMethod) {
      clauses.push('method = ?');
      params.push(httpMethod);
    }
    if (statusClass === '2xx') clauses.push('status_code BETWEEN 200 AND 299');
    else if (statusClass === '3xx') clauses.push('status_code BETWEEN 300 AND 399');
    else if (statusClass === '4xx') clauses.push('status_code BETWEEN 400 AND 499');
    else if (statusClass === '5xx') clauses.push('status_code >= 500');
    if (search) {
      clauses.push('(LOWER(host) LIKE ? OR LOWER(path) LIKE ? OR LOWER(id) LIKE ? OR LOWER(url) LIKE ?)');
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = dbAll(
      `SELECT id, workspace_slug, method, scheme, host, path, url, status_code, res_bytes,
              duration_ms, paused_flag, in_scope_flag, mitm_flag, replayed_from, created_at
       FROM traffic_logs ${where}
       ORDER BY created_at DESC
       LIMIT ?`,
      ...params,
      limit,
    );
    sendJson(res, 200, { traffic: rows, proxy: getProxyStatus() });
    return;
  }

  if (method === 'GET' && (pathname === '/api/proxy/ca' || pathname === '/api/proxy/ca.pem' || pathname === '/api/proxy/ca.crt')) {
    const wantDer = urlObj.searchParams.get('format') === 'der' || pathname.endsWith('.crt');
    if (wantDer) {
      const der = getRootCaDer();
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="andtec-root-ca.crt"',
        'Cache-Control': 'no-store',
      });
      res.end(der);
    } else {
      const pem = getRootCaPem();
      res.writeHead(200, {
        'Content-Type': 'application/x-pem-file; charset=utf-8',
        'Content-Disposition': 'attachment; filename="andtec-root-ca.pem"',
        'Cache-Control': 'no-store',
      });
      res.end(pem);
    }
    return;
  }

  if (method === 'GET' && pathname === '/api/proxy/status') {
    sendJson(res, 200, { proxy: getProxyStatus() });
    return;
  }

  if (method === 'POST' && pathname === '/api/proxy/config') {
    const body = await readJsonBody(req);
    if (body.mitmEnabled !== undefined) setProxyMitm(Boolean(body.mitmEnabled));
    if (body.strictScope !== undefined) setProxyStrictScope(Boolean(body.strictScope));
    sendJson(res, 200, { proxy: getProxyStatus() });
    return;
  }

  if (method === 'POST' && pathname === '/api/traffic/extract') {
    const body = await readJsonBody(req);
    const result = extractAssetsFromTraffic(body.workspaceSlug || null);
    sendJson(res, 200, result);
    return;
  }

  if (method === 'DELETE' && pathname === '/api/traffic') {
    dbRun('DELETE FROM traffic_logs');
    broadcast('traffic_cleared', {});
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'POST' && pathname === '/api/proxy/resume') {
    const body = await readJsonBody(req);
    resumeProxy(body.host || null);
    sendJson(res, 200, { proxy: getProxyStatus() });
    return;
  }

  const trafficReplayMatch = pathname.match(/^\/api\/traffic\/([^/]+)\/replay$/);
  if (method === 'POST' && trafficReplayMatch) {
    const body = await readJsonBody(req);
    const replayed = await replayTraffic(decodeURIComponent(trafficReplayMatch[1]), body);
    sendJson(res, 201, { traffic: replayed });
    return;
  }

  const trafficDetailMatch = pathname.match(/^\/api\/traffic\/([^/]+)$/);
  if (method === 'GET' && trafficDetailMatch) {
    const row = dbGet('SELECT * FROM traffic_logs WHERE id = ?', decodeURIComponent(trafficDetailMatch[1]));
    if (!row) return sendJson(res, 404, { error: 'Traffic entry not found' });
    sendJson(res, 200, { traffic: row });
    return;
  }

  // OOB Collector
  if (method === 'GET' && pathname === '/api/oob/status') {
    sendJson(res, 200, getOobStatus());
    return;
  }

  if (method === 'GET' && pathname === '/api/oob/tokens') {
    sendJson(res, 200, { tokens: listOobTokens(), status: getOobStatus() });
    return;
  }

  if (method === 'POST' && pathname === '/api/oob/tokens') {
    const body = await readJsonBody(req);
    const token = createOobToken(body);
    sendJson(res, 201, { token, status: getOobStatus() });
    return;
  }

  if (method === 'GET' && pathname === '/api/oob/hits') {
    const token = urlObj.searchParams.get('token') || null;
    sendJson(res, 200, { hits: listOobHits(token), status: getOobStatus() });
    return;
  }

  if (method === 'POST' && pathname === '/api/oob/interactsh/start') {
    const body = await readJsonBody(req);
    const status = startInteractsh({ workspaceSlug: body.workspaceSlug || getProxyStatus().activeWorkspaceSlug });
    sendJson(res, 200, { status });
    return;
  }

  if (method === 'POST' && pathname === '/api/oob/interactsh/stop') {
    sendJson(res, 200, { status: stopInteractsh() });
    return;
  }

  // Tools Runner
  if (method === 'GET' && pathname === '/api/tools/catalog') {
    sendJson(res, 200, { tools: getToolCatalog() });
    return;
  }

  if (method === 'GET' && pathname === '/api/tools/runs') {
    sendJson(res, 200, { runs: listToolRuns() });
    return;
  }

  if (method === 'POST' && pathname === '/api/tools/run') {
    const body = await readJsonBody(req);
    const run = runTool(body);
    sendJson(res, 201, { run });
    return;
  }

  const runKillMatch = pathname.match(/^\/api\/tools\/runs\/([^/]+)\/kill$/);
  if (method === 'POST' && runKillMatch) {
    const killed = killToolRun(runKillMatch[1]);
    sendJson(res, 200, { killed });
    return;
  }

  const runDetailMatch = pathname.match(/^\/api\/tools\/runs\/([^/]+)$/);
  if (method === 'GET' && runDetailMatch) {
    const run = getToolRun(runDetailMatch[1]);
    if (!run) return sendJson(res, 404, { error: 'Tool run not found' });
    sendJson(res, 200, { run });
    return;
  }

  // Findings & Gates
  if (method === 'GET' && pathname === '/api/findings') {
    const findings = listFindings({
      workspaceSlug: urlObj.searchParams.get('workspace') || null,
      severity: urlObj.searchParams.get('severity') || null,
      state: urlObj.searchParams.get('state') || null,
    });
    sendJson(res, 200, { findings, stats: getConfirmedFindingsStats() });
    return;
  }

  if (method === 'POST' && pathname === '/api/findings') {
    const body = await readJsonBody(req);
    const finding = createFinding(body);
    sendJson(res, 201, { finding, stats: getConfirmedFindingsStats() });
    return;
  }

  if (method === 'POST' && pathname === '/api/findings/cvss') {
    const body = await readJsonBody(req);
    const result = await calculateCvss(body.vector);
    sendJson(res, 200, result);
    return;
  }

  if (method === 'POST' && pathname === '/api/findings/report-gate') {
    const body = await readJsonBody(req);
    const result = await runReportGate(body.workspaceSlug);
    sendJson(res, 200, result);
    return;
  }

  const findingEvDeleteMatch = pathname.match(/^\/api\/findings\/([^/]+)\/evidence\/(\d+)$/);
  if (method === 'DELETE' && findingEvDeleteMatch) {
    const resDel = deleteFindingEvidence(findingEvDeleteMatch[1], findingEvDeleteMatch[2]);
    if (!resDel) return sendJson(res, 404, { error: 'Evidence receipt not found' });
    sendJson(res, 200, resDel);
    return;
  }

  const findingEvAddMatch = pathname.match(/^\/api\/findings\/([^/]+)\/evidence$/);
  if (method === 'POST' && findingEvAddMatch) {
    const body = await readJsonBody(req);
    const resAdd = addFindingEvidence(findingEvAddMatch[1], body);
    if (!resAdd) return sendJson(res, 404, { error: 'Finding not found' });
    sendJson(res, 201, resAdd);
    return;
  }

  const findingExportMatch = pathname.match(/^\/api\/findings\/([^/]+)\/export$/);
  if (method === 'POST' && findingExportMatch) {
    const exported = exportFindingToMarkdown(findingExportMatch[1]);
    if (!exported) return sendJson(res, 404, { error: 'Finding not found' });
    sendJson(res, 200, exported);
    return;
  }

  const findingPatchMatch = pathname.match(/^\/api\/findings\/([^/]+)$/);
  if (method === 'PATCH' && findingPatchMatch) {
    const body = await readJsonBody(req);
    const updated = updateFinding(findingPatchMatch[1], body);
    if (!updated) return sendJson(res, 404, { error: 'Finding not found' });
    sendJson(res, 200, { finding: updated, stats: getConfirmedFindingsStats() });
    return;
  }

  // Assets & Bulk Importer
  if (method === 'POST' && pathname === '/api/assets/import') {
    const body = await readJsonBody(req);
    const result = importAssets({
      workspaceSlug: body.workspaceSlug || getProxyStatus().activeWorkspaceSlug || 'example-reference',
      content: body.content || '',
      format: body.format || 'auto',
      baseUrl: body.baseUrl || '',
      source: body.source || 'import',
    });
    sendJson(res, 200, result);
    return;
  }

  if (method === 'POST' && pathname === '/api/assets/import-registry') {
    sendJson(res, 200, importFromHuntRegistry());
    return;
  }
  if (method === 'GET' && pathname === '/api/assets') {
    const ws = urlObj.searchParams.get('workspace') || '';
    const type = urlObj.searchParams.get('type') || '';
    const source = urlObj.searchParams.get('source') || '';
    const classification = urlObj.searchParams.get('classification') || '';
    const status = urlObj.searchParams.get('status') || '';
    const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
    const limit = Math.min(Math.max(1, Number(urlObj.searchParams.get('limit') || 100)), 500);
    const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

    const clauses = [];
    const params = [];
    if (ws) { clauses.push('workspace_slug = ?'); params.push(ws); }
    if (type) { clauses.push('type = ?'); params.push(type); }
    if (source) { clauses.push('source = ?'); params.push(source); }
    if (classification) { clauses.push('classification = ?'); params.push(classification); }
    if (status === '2xx') clauses.push('status_code BETWEEN 200 AND 299');
    else if (status === '3xx') clauses.push('status_code BETWEEN 300 AND 399');
    else if (status === '4xx') clauses.push('status_code BETWEEN 400 AND 499');
    else if (status === '5xx') clauses.push('status_code >= 500');
    else if (/^\d{3}$/.test(status)) { clauses.push('status_code = ?'); params.push(Number(status)); }
    if (q) {
      const pat = `%${q}%`;
      clauses.push('(LOWER(value) LIKE ? OR LOWER(cname) LIKE ? OR LOWER(tech_json) LIKE ? OR LOWER(tags_json) LIKE ? OR LOWER(notes) LIKE ?)');
      params.push(pat, pat, pat, pat, pat);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = Number(dbGet(`SELECT COUNT(*) AS count FROM assets ${where}`, ...params)?.count || 0);
    const assets = dbAll(
      `SELECT * FROM assets ${where} ORDER BY last_seen_at DESC, id DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    sendJson(res, 200, { assets, total, limit, offset });
    return;
  }

  const assetPatchMatch = pathname.match(/^\/api\/assets\/(\d+)$/);
  if (method === 'PATCH' && assetPatchMatch) {
    const id = Number(assetPatchMatch[1]);
    const existing = dbGet('SELECT * FROM assets WHERE id = ?', id);
    if (!existing) return sendJson(res, 404, { error: 'Asset not found' });
    const body = await readJsonBody(req);
    const nextTags = body.tags !== undefined
      ? JSON.stringify(Array.isArray(body.tags) ? body.tags : [])
      : (body.tags_json ?? existing.tags_json);
    const nextTech = body.tech !== undefined
      ? JSON.stringify(Array.isArray(body.tech) ? body.tech : [])
      : (body.tech_json ?? existing.tech_json);
    dbRun(
      `UPDATE assets
       SET classification = ?, cname = ?, status_code = ?, tech_json = ?, tags_json = ?, notes = ?, last_seen_at = ?
       WHERE id = ?`,
      body.classification !== undefined ? String(body.classification).trim() : existing.classification,
      body.cname !== undefined ? String(body.cname).trim() : existing.cname,
      body.status_code !== undefined ? body.status_code : existing.status_code,
      nextTech,
      nextTags,
      body.notes !== undefined ? String(body.notes).trim() : existing.notes,
      new Date().toISOString(),
      id,
    );
    const updated = dbGet('SELECT * FROM assets WHERE id = ?', id);
    sendJson(res, 200, { asset: updated });
    return;
  }

  if (method === 'POST' && pathname === '/api/assets') {
    const body = await readJsonBody(req);
    const now = new Date().toISOString();
    const ws = body.workspace_slug || 'example-reference';
    const type = body.type || 'endpoint';
    const value = String(body.value || '').trim();
    if (!value) return sendJson(res, 400, { error: 'Asset value is required' });
    const techJson = JSON.stringify(Array.isArray(body.tech) ? body.tech : []);
    const tagsJson = JSON.stringify(Array.isArray(body.tags) ? body.tags : []);
    dbRun(
      `INSERT INTO assets (workspace_slug, type, value, source, status_code, tech_json, classification, cname, tags_json, notes, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_slug, type, value) DO UPDATE SET
         status_code = COALESCE(excluded.status_code, assets.status_code),
         classification = CASE WHEN excluded.classification != '' THEN excluded.classification ELSE assets.classification END,
         cname = CASE WHEN excluded.cname != '' THEN excluded.cname ELSE assets.cname END,
         notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE assets.notes END,
         last_seen_at = excluded.last_seen_at`,
      ws,
      type,
      value,
      body.source || 'manual',
      body.status_code ?? null,
      techJson,
      String(body.classification || '').trim(),
      String(body.cname || '').trim(),
      tagsJson,
      String(body.notes || '').trim(),
      now,
      now,
    );
    sendJson(res, 201, { ok: true });
    return;
  }

  // Agents, Skills & MCP
  if (method === 'GET' && pathname === '/api/agents') {
    sendJson(res, 200, { agents: listAgentsFormatted() });
    return;
  }

  if (method === 'POST' && pathname === '/api/agents') {
    const body = await readJsonBody(req);
    const id = `agt_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    dbRun(
      `INSERT INTO agents (id, name, role, is_builtin, system_prompt, tools_json, skills_json, model_tier, provider_id, model_override, progress_pct, status, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0, 'idle', ?)`,
      id,
      body.name || 'Custom Agent',
      body.role || 'custom',
      body.system_prompt || '',
      JSON.stringify(Array.isArray(body.tools) ? body.tools : []),
      JSON.stringify(Array.isArray(body.skills) ? body.skills : []),
      body.model_tier || 'fast',
      body.provider_id || null,
      body.model_override || '',
      now,
    );
    const created = listAgentsFormatted().find((a) => a.id === id);
    broadcast('agents_updated', listAgentsFormatted());
    sendJson(res, 201, { agent: created });
    return;
  }

  const agentPatchMatch = pathname.match(/^\/api\/agents\/([^/]+)$/);
  if (method === 'PATCH' && agentPatchMatch) {
    const existing = dbGet('SELECT * FROM agents WHERE id = ?', agentPatchMatch[1]);
    if (!existing) return sendJson(res, 404, { error: 'Agent not found' });
    const body = await readJsonBody(req);
    const nextProviderId = body.provider_id === undefined
      ? existing.provider_id
      : (body.provider_id || null);
    const nextModelOverride = body.model_override === undefined
      ? existing.model_override
      : String(body.model_override || '').trim();
    dbRun(
      `UPDATE agents
       SET name = ?, system_prompt = ?, tools_json = ?, skills_json = ?, model_tier = ?,
           provider_id = ?, model_override = ?, updated_at = ?
       WHERE id = ?`,
      body.name ?? existing.name,
      body.system_prompt ?? existing.system_prompt,
      body.tools ? JSON.stringify(body.tools) : existing.tools_json,
      body.skills ? JSON.stringify(body.skills) : existing.skills_json,
      body.model_tier ?? existing.model_tier,
      nextProviderId,
      nextModelOverride,
      new Date().toISOString(),
      existing.id,
    );
    const updated = listAgentsFormatted().find((a) => a.id === existing.id);
    broadcast('agents_updated', listAgentsFormatted());
    sendJson(res, 200, { agent: updated });
    return;
  }

  if (method === 'GET' && pathname === '/api/skills') {
    const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
    const all = listSkills();
    const filtered = q
      ? all.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      : all;
    sendJson(res, 200, { total: all.length, skills: filtered });
    return;
  }

  if (method === 'GET' && pathname === '/api/mcp/config') {
    sendJson(res, 200, {
      ...readMcpConfigMasked(),
      andtecMcpReady: 'LIVE (Streamable HTTP /mcp + stdio)',
      andtecMcp: getMcpServerInfo(),
    });
    return;
  }

  // Tasks
  if (method === 'GET' && pathname === '/api/tasks') {
    const tasks = dbAll('SELECT * FROM tasks ORDER BY updated_at DESC LIMIT 200');
    sendJson(res, 200, { tasks });
    return;
  }

  if (method === 'POST' && pathname === '/api/tasks') {
    const body = await readJsonBody(req);
    const id = `tsk_${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();
    dbRun(
      `INSERT INTO tasks (id, workspace_slug, title, goal, status, mode, token_budget, tokens_used, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?, ?)`,
      id,
      body.workspace_slug || 'example-reference',
      body.title || 'Security Assessment Task',
      body.goal || '',
      body.mode || 'manual',
      Number(body.token_budget || 250000),
      now,
      now,
    );
    const task = dbGet('SELECT * FROM tasks WHERE id = ?', id);
    broadcast('tasks_updated', task);
    sendJson(res, 201, { task });
    return;
  }

  const taskPatchMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (method === 'PATCH' && taskPatchMatch) {
    const existing = dbGet('SELECT * FROM tasks WHERE id = ?', taskPatchMatch[1]);
    if (!existing) return sendJson(res, 404, { error: 'Task not found' });
    const body = await readJsonBody(req);
    dbRun(
      'UPDATE tasks SET title = ?, goal = ?, status = ?, updated_at = ? WHERE id = ?',
      body.title ?? existing.title,
      body.goal ?? existing.goal,
      body.status ?? existing.status,
      new Date().toISOString(),
      existing.id,
    );
    const task = dbGet('SELECT * FROM tasks WHERE id = ?', existing.id);
    broadcast('tasks_updated', task);
    sendJson(res, 200, { task });
    return;
  }

  // Autopilot
  if (method === 'GET' && pathname === '/api/autopilot/status') {
    sendJson(res, 200, getAutopilotStatus());
    return;
  }

  if (method === 'POST' && pathname === '/api/autopilot/start') {
    const body = await readJsonBody(req);
    sendJson(
      res,
      200,
      startAutopilot({
        workspaceSlug: body.workspaceSlug || getProxyStatus().activeWorkspaceSlug,
        goal: body.goal || '',
        tokenBudget: Number(body.tokenBudget || 150000),
        maxIterations: Number(body.maxIterations || 4),
        allowActiveTools: Boolean(body.allowActiveTools),
      }),
    );
    return;
  }

  if (method === 'POST' && pathname === '/api/autopilot/stop') {
    sendJson(res, 200, stopAutopilot());
    return;
  }

  // LLM Providers, Models, Recordings & Usage
  if (method === 'GET' && pathname === '/api/llm/providers') {
    sendJson(res, 200, { providers: listProviders() });
    return;
  }

  if (method === 'POST' && pathname === '/api/llm/providers') {
    const body = await readJsonBody(req);
    const provider = createProvider(body);
    sendJson(res, 201, { provider });
    return;
  }

  if (method === 'POST' && pathname === '/api/llm/models/discover') {
    const body = await readJsonBody(req);
    const result = await fetchProviderModels(body);
    sendJson(res, 200, result);
    return;
  }

  const providerModelsMatch = pathname.match(/^\/api\/llm\/providers\/([^/]+)\/models$/);
  if (method === 'POST' && providerModelsMatch) {
    const result = await fetchProviderModels({ providerId: providerModelsMatch[1] });
    sendJson(res, 200, result);
    return;
  }

  const providerTestMatch = pathname.match(/^\/api\/llm\/providers\/([^/]+)\/test$/);
  if (method === 'POST' && providerTestMatch) {
    const body = await readJsonBody(req);
    const result = await testProviderConnection(providerTestMatch[1], body);
    sendJson(res, 200, result);
    return;
  }

  const providerItemMatch = pathname.match(/^\/api\/llm\/providers\/([^/]+)$/);
  if (method === 'PATCH' && providerItemMatch) {
    const body = await readJsonBody(req);
    const updated = updateProvider(providerItemMatch[1], body);
    if (!updated) return sendJson(res, 404, { error: 'Provider not found' });
    sendJson(res, 200, { provider: updated });
    return;
  }

  if (method === 'DELETE' && providerItemMatch) {
    const deleted = deleteProvider(providerItemMatch[1]);
    if (!deleted) return sendJson(res, 404, { error: 'Provider not found' });
    broadcast('agents_updated', listAgentsFormatted());
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'GET' && pathname === '/api/llm/recordings') {
    const recordings = dbAll('SELECT * FROM llm_recordings ORDER BY created_at DESC LIMIT 100');
    sendJson(res, 200, { recordings });
    return;
  }

  const recordingDetailMatch = pathname.match(/^\/api\/llm\/recordings\/([^/]+)$/);
  if (method === 'GET' && recordingDetailMatch) {
    const recording = dbGet('SELECT * FROM llm_recordings WHERE id = ?', recordingDetailMatch[1]);
    if (!recording) return sendJson(res, 404, { error: 'Recording not found' });
    sendJson(res, 200, { recording });
    return;
  }

  if (method === 'GET' && pathname === '/api/llm/usage') {
    const range = urlObj.searchParams.get('range') || '30d';
    sendJson(res, 200, getLlmUsageSummary(range));
    return;
  }

  // Chat
  if (method === 'GET' && pathname === '/api/chat') {
    const ws = urlObj.searchParams.get('workspace') || null;
    const messages = ws
      ? dbAll('SELECT * FROM chat_messages WHERE workspace_slug = ? ORDER BY id ASC LIMIT 200', ws)
      : dbAll('SELECT * FROM chat_messages ORDER BY id ASC LIMIT 200');
    sendJson(res, 200, { messages });
    return;
  }

  if (method === 'DELETE' && pathname === '/api/chat') {
    const ws = urlObj.searchParams.get('workspace') || null;
    if (ws) {
      dbRun('DELETE FROM chat_messages WHERE workspace_slug = ?', ws);
    } else {
      dbRun('DELETE FROM chat_messages');
    }
    broadcast('chat_message', { cleared: true });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'POST' && pathname === '/api/chat') {
    const body = await readJsonBody(req);
    const content = String(body.content || '').trim();
    if (!content) return sendJson(res, 400, { error: 'Message content is required' });
    const wsSlug = body.workspace_slug || getProxyStatus().activeWorkspaceSlug || null;
    const agentId = body.agent_id || 'main-agent';
    const sender = body.sender || 'operator';
    const now = new Date().toISOString();

    const resIns = dbRun(
      `INSERT INTO chat_messages (workspace_slug, task_id, agent_id, sender, content, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, '{}', ?)`,
      wsSlug,
      body.task_id || null,
      agentId,
      sender,
      content,
      now,
    );
    const userMsg = dbGet('SELECT * FROM chat_messages WHERE id = ?', resIns.lastInsertRowid);
    broadcast('chat_message', userMsg);

    if (sender !== 'operator' || body.invokeLlm === false) {
      sendJson(res, 201, { message: userMsg });
      return;
    }

    const agentRow = dbGet('SELECT * FROM agents WHERE id = ?', agentId);
    const wsRow = wsSlug ? dbGet('SELECT * FROM workspaces WHERE slug = ?', wsSlug) : null;
    const wsContext = wsRow
      ? [
          `Active workspace: ${wsRow.slug} (Lane: ${wsRow.lane}, Mode: ${wsRow.mode})`,
          `Authorization: ${wsRow.authorization}`,
          `In-Scope: ${wsRow.in_scope_json}`,
          `Out-of-Scope: ${wsRow.out_of_scope_json}`,
          `Forbidden tools: ${wsRow.forbidden_tools_json}`,
        ].join('\n')
      : 'Active workspace: none selected (loopback testing only).';

    const systemPrompt = [
      `You are "${agentRow?.name || agentId}" inside ANDTEC Swarm, an evidence-first bug bounty workbench.`,
      agentRow?.system_prompt || '',
      wsContext,
      'Always respect deny-wins scope rules and keep guidance concise and actionable.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const historyRows = (
      wsSlug
        ? dbAll(
            `SELECT sender, content FROM chat_messages
             WHERE workspace_slug = ? AND sender IN ('operator', 'agent')
             ORDER BY id DESC LIMIT 12`,
            wsSlug,
          )
        : dbAll(
            `SELECT sender, content FROM chat_messages
             WHERE workspace_slug IS NULL AND sender IN ('operator', 'agent')
             ORDER BY id DESC LIMIT 12`,
          )
    ).reverse();

    const llmMessages = [
      { role: 'system', content: systemPrompt },
      ...historyRows.map((m) => ({
        role: m.sender === 'agent' ? 'assistant' : 'user',
        content: m.content,
      })),
    ];

    try {
      const result = await runAgentTurn({
        agentId,
        workspaceSlug: wsSlug,
        taskId: body.task_id || null,
        providerId: body.provider_id || null,
        model: body.model || null,
        messages: llmMessages,
        maxSteps: 6,
        allowTools: body.allowTools !== false,
        allowActiveTools: body.allowActiveTools !== false,
      });

      const replyIns = dbRun(
        `INSERT INTO chat_messages (workspace_slug, task_id, agent_id, sender, content, meta_json, created_at)
         VALUES (?, ?, ?, 'agent', ?, ?, ?)`,
        wsSlug,
        body.task_id || null,
        agentId,
        result.content || '(empty response)',
        JSON.stringify({
          model: result.model,
          provider: result.provider,
          usage: result.usage,
          latencyMs: result.latencyMs,
          recordingId: result.recordingId,
          steps: result.steps || [],
        }),
        new Date().toISOString(),
      );
      const replyMsg = dbGet('SELECT * FROM chat_messages WHERE id = ?', replyIns.lastInsertRowid);
      broadcast('chat_message', replyMsg);
      sendJson(res, 201, {
        message: userMsg,
        reply: replyMsg,
        usage: result.usage,
        steps: result.steps || [],
      });
    } catch (err) {
      const sysIns = dbRun(
        `INSERT INTO chat_messages (workspace_slug, task_id, agent_id, sender, content, meta_json, created_at)
         VALUES (?, ?, ?, 'system', ?, ?, ?)`,
        wsSlug,
        body.task_id || null,
        agentId,
        `LLM Error: ${err.message}`,
        JSON.stringify({ error: err.message }),
        new Date().toISOString(),
      );
      const sysMsg = dbGet('SELECT * FROM chat_messages WHERE id = ?', sysIns.lastInsertRowid);
      broadcast('chat_message', sysMsg);
      sendJson(res, 200, { message: userMsg, reply: sysMsg, error: err.message });
    }
    return;
  }

  sendJson(res, 404, { error: `API route not found: ${method} ${pathname}` });
}

export async function startAll() {
  initDb();
  syncAllWorkspaces();

  // Default active workspace to example-reference if present so loopback testing works cleanly
  const defaultWs = dbGet("SELECT slug FROM workspaces WHERE slug = 'example-reference'");
  if (defaultWs) {
    setProxyWorkspace(defaultWs.slug);
    watchWorkspace(defaultWs.slug);
  }

  setOnWafBurst((host, code) => {
    pauseAutopilot(`Auto-paused on WAF/rate-limit burst (${code}) from ${host}`);
  });

  startMetricsSampler(3000);
  await startProxyServer();
  await startOobServer();

  mainServer = http.createServer(async (req, res) => {
    const boundary = validateRequestSecurityBoundary(req);
    if (!boundary.allowed) {
      sendJson(res, boundary.statusCode || 403, { error: boundary.reason });
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);

    if (urlObj.pathname === '/mcp') {
      if (AUTH_TOKEN && req.headers.authorization !== `Bearer ${AUTH_TOKEN}`) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      if (req.method === 'GET') {
        sendJson(res, 200, getMcpServerInfo());
        return;
      }
      if (req.method === 'POST') {
        try {
          const rpc = await readJsonBody(req);
          const reply = await handleMcpJsonRpc(rpc);
          if (!reply) {
            res.writeHead(202);
            res.end();
          } else {
            sendJson(res, 200, reply);
          }
        } catch (err) {
          sendJson(res, err.statusCode || 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: err.message || 'Invalid MCP request' },
          });
        }
        return;
      }
      sendJson(res, 405, { error: 'Method not allowed on /mcp' });
      return;
    }

    if (urlObj.pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, urlObj);
      } catch (err) {
        const status = err.statusCode || 500;
        if (!res.headersSent) {
          sendJson(res, status, { error: err.message || 'Internal server error' });
        }
      }
      return;
    }

    if (handleStaticRequest(req, res, urlObj.pathname)) {
      return;
    }

    sendJson(res, 404, {
      error: 'Frontend bundle not built yet. Run: npm run build:web',
    });
  });

  await new Promise((resolve, reject) => {
    mainServer.once('error', reject);
    mainServer.listen(PORT, HOST, () => {
      mainServer.off('error', reject);
      resolve(mainServer);
    });
  });

  return {
    uiUrl: `http://${HOST}:${PORT}`,
    proxyUrl: `http://${HOST}:${PROXY_PORT}`,
    oobUrl: `http://${HOST}:${OOB_PORT}`,
  };
}

export async function stopAll() {
  stopMetricsSampler();
  stopWatchingWorkspace();
  stopAutopilot('Server shutdown');
  await Promise.allSettled([
    mainServer
      ? new Promise((resolve) => {
          mainServer.close(resolve);
          mainServer.closeAllConnections?.();
        })
      : Promise.resolve(),
    stopProxyServer(),
    stopOobServer(),
  ]);
  mainServer = null;
  closeDb();
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  startAll()
    .then((urls) => {
      console.log(`ANDTEC Swarm v${VERSION} running:`);
      console.log(`  UI & API : ${urls.uiUrl}`);
      console.log(`  Proxy    : ${urls.proxyUrl}`);
      console.log(`  OOB      : ${urls.oobUrl}`);
      console.log(`  SQLite   : journal_mode=${getJournalMode()}`);
    })
    .catch((err) => {
      console.error('Failed to start ANDTEC:', err);
      process.exit(1);
    });

  const shutdown = async () => {
    await stopAll();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
