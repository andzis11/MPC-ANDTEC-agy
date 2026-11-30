import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { HOST, PROXY_PORT } from './config.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { checkScope } from './scope.mjs';

const MAX_BODY_CAPTURE = 256 * 1024;
const WAF_WINDOW_MS = 30 * 1000;
const WAF_THRESHOLD = 5;

let proxyServer = null;
let activeWorkspaceSlug = null;
let strictScope = true;
let seq = 5800;
let onWafBurstHook = null;

const wafWindows = new Map();
const pausedHosts = new Set();

export function setProxyWorkspace(slug) {
  activeWorkspaceSlug = slug || null;
  broadcast('proxy_state', getProxyStatus());
}

export function setProxyStrictScope(enabled) {
  strictScope = Boolean(enabled);
  broadcast('proxy_state', getProxyStatus());
}

export function setOnWafBurst(fn) {
  onWafBurstHook = fn;
}

export function resumeProxy(host = null) {
  if (host) {
    pausedHosts.delete(host);
    wafWindows.delete(host);
  } else {
    pausedHosts.clear();
    wafWindows.clear();
  }
  broadcast('proxy_state', getProxyStatus());
}

export function getProxyStatus() {
  return {
    listening: Boolean(proxyServer && proxyServer.listening),
    host: HOST,
    port: PROXY_PORT,
    activeWorkspaceSlug,
    strictScope,
    pausedHosts: [...pausedHosts],
  };
}

function nextId() {
  seq += 1;
  return `${Date.now()}-${seq}`;
}

function isBinaryContentType(headers = {}) {
  const ct = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
  if (!ct) return false;
  return (
    ct.startsWith('image/') ||
    ct.startsWith('font/') ||
    ct.startsWith('video/') ||
    ct.startsWith('audio/') ||
    ct.includes('application/octet-stream') ||
    ct.includes('application/wasm') ||
    ct.includes('application/zip') ||
    ct.includes('application/pdf')
  );
}

function captureBody(chunks, headers) {
  if (!chunks || chunks.length === 0) return { text: '', bytes: 0 };
  const buf = Buffer.concat(chunks);
  if (isBinaryContentType(headers)) {
    return { text: `[binary body omitted: ${buf.length} bytes]`, bytes: buf.length };
  }
  const sliced = buf.length > MAX_BODY_CAPTURE ? buf.subarray(0, MAX_BODY_CAPTURE) : buf;
  let text = sliced.toString('utf8');
  if (buf.length > MAX_BODY_CAPTURE) {
    text += `\n...[truncated at ${MAX_BODY_CAPTURE} bytes, total ${buf.length}]`;
  }
  return { text, bytes: buf.length };
}

function sanitizeHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }
  return out;
}

function recordWafCheck(host, statusCode) {
  if (statusCode !== 403 && statusCode !== 429) return false;
  const now = Date.now();
  const list = (wafWindows.get(host) || []).filter((ts) => now - ts <= WAF_WINDOW_MS);
  list.push(now);
  wafWindows.set(host, list);
  if (list.length >= WAF_THRESHOLD) {
    pausedHosts.add(host);
    broadcast('alert', {
      type: 'waf_burst',
      host,
      statusCode,
      count: list.length,
      message: `WAF/rate-limit burst (${list.length}x ${statusCode}) detected on ${host}; marked Paused.`,
      ts: new Date(now).toISOString(),
    });
    broadcast('proxy_state', getProxyStatus());
    if (typeof onWafBurstHook === 'function') {
      try {
        onWafBurstHook(host, statusCode);
      } catch {
        // ignore hook failure
      }
    }
    return true;
  }
  return pausedHosts.has(host);
}

function getActiveWorkspaceRow(overrideSlug = null) {
  const slug = overrideSlug || activeWorkspaceSlug;
  if (!slug) return null;
  return dbGet('SELECT * FROM workspaces WHERE slug = ?', slug) || null;
}

function insertTrafficRow(row) {
  dbRun(
    `INSERT INTO traffic_logs
      (id, workspace_slug, task_id, tool_run_id, method, scheme, host, path, url, status_code,
       req_headers_json, req_body, res_headers_json, res_body, res_bytes, duration_ms,
       paused_flag, in_scope_flag, replayed_from, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.workspace_slug,
    row.task_id,
    row.tool_run_id,
    row.method,
    row.scheme,
    row.host,
    row.path,
    row.url,
    row.status_code,
    row.req_headers_json,
    row.req_body,
    row.res_headers_json,
    row.res_body,
    row.res_bytes,
    row.duration_ms,
    row.paused_flag,
    row.in_scope_flag,
    row.replayed_from,
    row.created_at,
  );
  broadcast('traffic', {
    id: row.id,
    workspace_slug: row.workspace_slug,
    method: row.method,
    scheme: row.scheme,
    host: row.host,
    path: row.path,
    url: row.url,
    status_code: row.status_code,
    res_bytes: row.res_bytes,
    duration_ms: row.duration_ms,
    paused_flag: row.paused_flag,
    in_scope_flag: row.in_scope_flag,
    replayed_from: row.replayed_from,
    created_at: row.created_at,
  });
}

function resolveProxyTarget(req) {
  if (/^https?:\/\//i.test(req.url || '')) {
    return new URL(req.url);
  }
  const host = req.headers.host || '127.0.0.1';
  return new URL(`http://${host}${req.url || '/'}`);
}

function handleHttpProxy(req, res) {
  const start = Date.now();
  let targetUrl;
  try {
    targetUrl = resolveProxyTarget(req);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid proxy request URL' }));
    return;
  }

  const wsSlug = req.headers['x-andtec-workspace'] || activeWorkspaceSlug;
  const wsRow = getActiveWorkspaceRow(wsSlug);
  const scopeCheck = strictScope ? checkScope(wsRow, targetUrl.toString()) : { allowed: true, host: targetUrl.hostname };

  const reqChunks = [];
  let reqBytes = 0;
  req.on('data', (chunk) => {
    reqBytes += chunk.length;
    if (reqBytes <= MAX_BODY_CAPTURE * 2) reqChunks.push(chunk);
  });

  req.on('end', () => {
    const reqBody = captureBody(reqChunks, req.headers);
    const reqHeaders = sanitizeHeaders(req.headers);
    delete reqHeaders['proxy-connection'];
    delete reqHeaders['x-andtec-workspace'];

    if (!scopeCheck.allowed) {
      const id = nextId();
      const errJson = JSON.stringify({ error: 'Blocked by ANDTEC Scope Guard', reason: scopeCheck.reason });
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(errJson);
      insertTrafficRow({
        id,
        workspace_slug: wsSlug || null,
        task_id: null,
        tool_run_id: null,
        method: req.method || 'GET',
        scheme: targetUrl.protocol.replace(':', ''),
        host: targetUrl.hostname,
        path: targetUrl.pathname + targetUrl.search,
        url: targetUrl.toString(),
        status_code: 403,
        req_headers_json: JSON.stringify(reqHeaders),
        req_body: reqBody.text,
        res_headers_json: JSON.stringify({ 'content-type': 'application/json' }),
        res_body: errJson,
        res_bytes: Buffer.byteLength(errJson),
        duration_ms: Date.now() - start,
        paused_flag: 1,
        in_scope_flag: 0,
        replayed_from: null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method: req.method,
        headers: reqHeaders,
        timeout: 30000,
      },
      (upstreamRes) => {
        const resChunks = [];
        let capturedResBytes = 0;
        const outHeaders = { ...upstreamRes.headers };
        res.writeHead(upstreamRes.statusCode || 502, outHeaders);

        upstreamRes.on('data', (chunk) => {
          res.write(chunk);
          capturedResBytes += chunk.length;
          if (capturedResBytes <= MAX_BODY_CAPTURE * 2) resChunks.push(chunk);
        });

        upstreamRes.on('end', () => {
          res.end();
          const resBody = captureBody(resChunks, upstreamRes.headers);
          const pausedFlag = recordWafCheck(targetUrl.hostname, upstreamRes.statusCode) ? 1 : 0;
          insertTrafficRow({
            id: nextId(),
            workspace_slug: wsSlug || null,
            task_id: null,
            tool_run_id: null,
            method: req.method || 'GET',
            scheme: targetUrl.protocol.replace(':', ''),
            host: targetUrl.hostname,
            path: targetUrl.pathname + targetUrl.search,
            url: targetUrl.toString(),
            status_code: upstreamRes.statusCode || 0,
            req_headers_json: JSON.stringify(reqHeaders),
            req_body: reqBody.text,
            res_headers_json: JSON.stringify(sanitizeHeaders(upstreamRes.headers)),
            res_body: resBody.text,
            res_bytes: capturedResBytes,
            duration_ms: Date.now() - start,
            paused_flag: pausedFlag,
            in_scope_flag: 1,
            replayed_from: null,
            created_at: new Date().toISOString(),
          });
        });
      },
    );

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Upstream request timeout'));
    });

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
      }
      const errBody = JSON.stringify({ error: 'Upstream proxy error', message: err.message });
      res.end(errBody);
      insertTrafficRow({
        id: nextId(),
        workspace_slug: wsSlug || null,
        task_id: null,
        tool_run_id: null,
        method: req.method || 'GET',
        scheme: targetUrl.protocol.replace(':', ''),
        host: targetUrl.hostname,
        path: targetUrl.pathname + targetUrl.search,
        url: targetUrl.toString(),
        status_code: 502,
        req_headers_json: JSON.stringify(reqHeaders),
        req_body: reqBody.text,
        res_headers_json: JSON.stringify({ 'content-type': 'application/json' }),
        res_body: errBody,
        res_bytes: Buffer.byteLength(errBody),
        duration_ms: Date.now() - start,
        paused_flag: 0,
        in_scope_flag: 1,
        replayed_from: null,
        created_at: new Date().toISOString(),
      });
    });

    if (reqChunks.length > 0) {
      upstreamReq.write(Buffer.concat(reqChunks));
    }
    upstreamReq.end();
  });
}

function handleConnect(req, clientSocket, head) {
  const start = Date.now();
  const [rawHost, rawPort] = (req.url || '').split(':');
  const host = (rawHost || '').toLowerCase();
  const port = Number(rawPort || 443);
  const wsSlug = activeWorkspaceSlug;
  const wsRow = getActiveWorkspaceRow(wsSlug);
  const scopeCheck = strictScope ? checkScope(wsRow, `https://${host}:${port}`) : { allowed: true, host };

  if (!scopeCheck.allowed) {
    clientSocket.write('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n\r\nBlocked by ANDTEC Scope Guard\n');
    clientSocket.destroy();
    insertTrafficRow({
      id: nextId(),
      workspace_slug: wsSlug || null,
      task_id: null,
      tool_run_id: null,
      method: 'CONNECT',
      scheme: 'https',
      host,
      path: `:${port}`,
      url: `https://${host}:${port}`,
      status_code: 403,
      req_headers_json: JSON.stringify(sanitizeHeaders(req.headers)),
      req_body: '',
      res_headers_json: '{}',
      res_body: scopeCheck.reason,
      res_bytes: 0,
      duration_ms: Date.now() - start,
      paused_flag: 1,
      in_scope_flag: 0,
      replayed_from: null,
      created_at: new Date().toISOString(),
    });
    return;
  }

  let transferred = 0;
  let logged = false;
  const upstreamSocket = net.connect(port, host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: ANDTEC-Proxy\r\n\r\n');
    if (head && head.length) upstreamSocket.write(head);
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  upstreamSocket.on('data', (chunk) => {
    transferred += chunk.length;
  });

  const finalize = (status = 200) => {
    if (logged) return;
    logged = true;
    insertTrafficRow({
      id: nextId(),
      workspace_slug: wsSlug || null,
      task_id: null,
      tool_run_id: null,
      method: 'CONNECT',
      scheme: 'https',
      host,
      path: `:${port} (TLS tunnel metadata)`,
      url: `https://${host}:${port}`,
      status_code: status,
      req_headers_json: JSON.stringify(sanitizeHeaders(req.headers)),
      req_body: '',
      res_headers_json: '{}',
      res_body: '[HTTPS CONNECT metadata captured; opt-in MITM CA scheduled in Phase 2/3]',
      res_bytes: transferred,
      duration_ms: Date.now() - start,
      paused_flag: 0,
      in_scope_flag: 1,
      replayed_from: null,
      created_at: new Date().toISOString(),
    });
  };

  upstreamSocket.on('close', () => finalize(200));
  upstreamSocket.on('error', () => {
    if (!clientSocket.destroyed) {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    }
    finalize(502);
  });
  clientSocket.on('error', () => upstreamSocket.destroy());
}

export async function replayTraffic(id, overrides = {}) {
  const row = dbGet('SELECT * FROM traffic_logs WHERE id = ?', id);
  if (!row) throw new Error(`Traffic entry "${id}" not found.`);

  const targetStr = overrides.url || row.url;
  const targetUrl = new URL(targetStr);
  const method = (overrides.method || row.method || 'GET').toUpperCase();
  if (method === 'CONNECT') {
    throw new Error('CONNECT tunnel entries cannot be replayed directly as HTTP requests.');
  }

  const wsSlug = overrides.workspace_slug || row.workspace_slug || activeWorkspaceSlug;
  const wsRow = getActiveWorkspaceRow(wsSlug);
  const scopeCheck = strictScope ? checkScope(wsRow, targetUrl.toString()) : { allowed: true };
  if (!scopeCheck.allowed) {
    const err = new Error(scopeCheck.reason);
    err.statusCode = 403;
    throw err;
  }

  let baseHeaders = {};
  try {
    baseHeaders = JSON.parse(row.req_headers_json || '{}');
  } catch {
    baseHeaders = {};
  }
  const headers = { ...baseHeaders, ...(overrides.headers || {}) };
  delete headers['content-length'];
  delete headers['Content-Length'];
  delete headers['host'];
  const body = overrides.body !== undefined ? String(overrides.body) : row.req_body || '';

  const start = Date.now();
  const transport = targetUrl.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method,
        headers,
        timeout: 30000,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (c) => {
          totalBytes += c.length;
          if (totalBytes <= MAX_BODY_CAPTURE * 2) chunks.push(c);
        });
        res.on('end', () => {
          const captured = captureBody(chunks, res.headers);
          const pausedFlag = recordWafCheck(targetUrl.hostname, res.statusCode) ? 1 : 0;
          const newId = nextId();
          const newRow = {
            id: newId,
            workspace_slug: wsSlug || null,
            task_id: row.task_id || null,
            tool_run_id: null,
            method,
            scheme: targetUrl.protocol.replace(':', ''),
            host: targetUrl.hostname,
            path: targetUrl.pathname + targetUrl.search,
            url: targetUrl.toString(),
            status_code: res.statusCode || 0,
            req_headers_json: JSON.stringify(sanitizeHeaders(headers)),
            req_body: body,
            res_headers_json: JSON.stringify(sanitizeHeaders(res.headers)),
            res_body: captured.text,
            res_bytes: totalBytes,
            duration_ms: Date.now() - start,
            paused_flag: pausedFlag,
            in_scope_flag: 1,
            replayed_from: id,
            created_at: new Date().toISOString(),
          };
          insertTrafficRow(newRow);
          resolve(dbGet('SELECT * FROM traffic_logs WHERE id = ?', newId));
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Replay request timed out')));
    req.on('error', reject);
    if (body && !['GET', 'HEAD'].includes(method)) {
      req.write(body);
    }
    req.end();
  });
}

export function extractAssetsFromTraffic(workspaceSlug = null) {
  const rows = workspaceSlug
    ? dbAll('SELECT DISTINCT workspace_slug, scheme, host, path, status_code FROM traffic_logs WHERE workspace_slug = ? AND in_scope_flag = 1', workspaceSlug)
    : dbAll('SELECT DISTINCT workspace_slug, scheme, host, path, status_code FROM traffic_logs WHERE in_scope_flag = 1');

  const now = new Date().toISOString();
  let added = 0;

  for (const row of rows) {
    const ws = row.workspace_slug || workspaceSlug || activeWorkspaceSlug || 'example-reference';
    if (!row.host) continue;

    const hostRes = dbRun(
      `INSERT OR IGNORE INTO assets (workspace_slug, type, value, source, status_code, tech_json, first_seen_at, last_seen_at)
       VALUES (?, 'subdomain', ?, 'traffic', ?, '[]', ?, ?)`,
      ws,
      row.host,
      row.status_code ?? null,
      now,
      now,
    );
    added += hostRes.changes;

    if (row.path && !row.path.includes('(TLS tunnel metadata)')) {
      const cleanPath = row.path.split('?')[0];
      const endpointVal = `${row.scheme || 'http'}://${row.host}${cleanPath}`;
      const epRes = dbRun(
        `INSERT OR IGNORE INTO assets (workspace_slug, type, value, source, status_code, tech_json, first_seen_at, last_seen_at)
         VALUES (?, 'endpoint', ?, 'traffic', ?, '[]', ?, ?)`,
        ws,
        endpointVal,
        row.status_code ?? null,
        now,
        now,
      );
      added += epRes.changes;
    }
  }

  const totalRow = workspaceSlug
    ? dbGet('SELECT COUNT(*) AS count FROM assets WHERE workspace_slug = ?', workspaceSlug)
    : dbGet('SELECT COUNT(*) AS count FROM assets');
  broadcast('assets_updated', { added, total: totalRow?.count || 0 });
  return { added, total: totalRow?.count || 0 };
}

export function startProxyServer() {
  if (proxyServer) return Promise.resolve(proxyServer);
  proxyServer = http.createServer(handleHttpProxy);
  proxyServer.on('connect', handleConnect);
  return new Promise((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(PROXY_PORT, HOST, () => {
      proxyServer.off('error', reject);
      resolve(proxyServer);
    });
  });
}

export function stopProxyServer() {
  if (!proxyServer) return Promise.resolve();
  return new Promise((resolve) => {
    proxyServer.close(() => {
      proxyServer = null;
      resolve();
    });
    proxyServer.closeAllConnections?.();
  });
}
