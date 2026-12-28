import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import {
  clearCaMemoryCache,
  ensureRootCa,
  getHostCertEntry,
  getHostSecureContext,
  getRootCaInfo,
} from './ca.mjs';
import { HOST, PROXY_PORT } from './config.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { checkScope, isLoopbackHost } from './scope.mjs';

const MAX_BODY_CAPTURE = 256 * 1024;
const WAF_WINDOW_MS = 30 * 1000;
const WAF_THRESHOLD = 5;
const MAX_RATE_QUEUE_WAIT_MS = 8000;
const STATIC_ASSET_EXT = /\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|css|map|mp4|mp3|pdf)$/i;

let proxyServer = null;
let mitmHttpServer = null;
let mitmTlsServer = null;
const ipTlsServers = new Map();

let activeWorkspaceSlug = null;
let strictScope = true;
let mitmEnabled = true;
let seq = 5800;
let onWafBurstHook = null;

const wafWindows = new Map();
const pausedHosts = new Set();
const workspaceNextSlot = new Map();

export function setProxyWorkspace(slug) {
  activeWorkspaceSlug = slug || null;
  broadcast('proxy_state', getProxyStatus());
}

export function setProxyStrictScope(enabled) {
  strictScope = Boolean(enabled);
  broadcast('proxy_state', getProxyStatus());
}

export function setProxyMitm(enabled) {
  mitmEnabled = Boolean(enabled);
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
  let caInfo = null;
  try {
    caInfo = getRootCaInfo();
  } catch {
    caInfo = null;
  }
  const wsRow = getActiveWorkspaceRow();
  let customHeadersCount = 0;
  if (wsRow?.custom_headers_json) {
    try {
      customHeadersCount = Object.keys(JSON.parse(wsRow.custom_headers_json) || {}).length;
    } catch {
      customHeadersCount = 0;
    }
  }
  return {
    listening: Boolean(proxyServer && proxyServer.listening),
    host: HOST,
    port: PROXY_PORT,
    activeWorkspaceSlug,
    strictScope,
    mitmEnabled,
    pausedHosts: [...pausedHosts],
    caFingerprint: caInfo?.fingerprint256 || null,
    caCertPath: caInfo?.certPath || null,
    activeMaxRps: Number(wsRow?.max_rps || 0),
    activeCustomHeadersCount: customHeadersCount,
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

function decodeCompressedBuffer(buf, headers = {}) {
  const enc = String(headers['content-encoding'] || headers['Content-Encoding'] || '')
    .toLowerCase()
    .trim();
  if (!enc || enc === 'identity') return buf;
  const opts = { maxOutputLength: MAX_BODY_CAPTURE * 2 };
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf, opts);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf, opts);
    if (enc.includes('deflate')) return zlib.inflateSync(buf, opts);
  } catch {
    return buf;
  }
  return buf;
}

function captureBody(chunks, headers) {
  if (!chunks || chunks.length === 0) return { text: '', bytes: 0 };
  const rawBuf = Buffer.concat(chunks);
  if (isBinaryContentType(headers)) {
    return { text: `[binary body omitted: ${rawBuf.length} bytes]`, bytes: rawBuf.length };
  }
  const decoded = decodeCompressedBuffer(rawBuf, headers);
  const sliced = decoded.length > MAX_BODY_CAPTURE ? decoded.subarray(0, MAX_BODY_CAPTURE) : decoded;
  let text = sliced.toString('utf8');
  if (decoded.length > MAX_BODY_CAPTURE) {
    text += `\n...[truncated at ${MAX_BODY_CAPTURE} bytes, total ${decoded.length}]`;
  }
  return { text, bytes: rawBuf.length };
}

function sanitizeHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }
  return out;
}

function detectTechFromHeaders(headers = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers || {})) {
    lower[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }
  const tech = new Set();
  const srv = lower.server || '';
  const powered = lower['x-powered-by'] || '';
  const via = lower.via || '';
  const ct = lower['content-type'] || '';

  if (/cloudflare/i.test(srv) || lower['cf-ray']) tech.add('Cloudflare');
  if (/cloudfront/i.test(via) || lower['x-amz-cf-id'] || lower['x-amz-cf-pop']) tech.add('CloudFront');
  if (lower['x-amzn-requestid'] || lower['x-amz-apigw-id']) tech.add('AWS API Gateway');
  if (/nginx/i.test(srv)) tech.add('Nginx');
  if (/envoy/i.test(srv)) tech.add('Envoy');
  if (/awselb/i.test(srv)) tech.add('AWS ALB');
  if (/next\.js/i.test(powered) || lower['x-nextjs-cache'] || lower['x-nextjs-prerender']) tech.add('Next.js');
  if (/express/i.test(powered)) tech.add('Express');
  if (/php/i.test(powered)) tech.add('PHP');
  if (/application\/json/i.test(ct)) tech.add('JSON API');
  if (/application\/graphql/i.test(ct)) tech.add('GraphQL');
  if (lower['strict-transport-security']) tech.add('HSTS');

  return [...tech];
}

function mergeJsonArrayStrings(existingJson, additions = []) {
  let arr = [];
  try {
    const parsed = JSON.parse(existingJson || '[]');
    if (Array.isArray(parsed)) arr = parsed;
  } catch {
    arr = [];
  }
  const set = new Set(arr.map((x) => String(x)));
  for (const item of additions) {
    if (item) set.add(String(item));
  }
  return JSON.stringify([...set]);
}

function autoEnrichAssetFromTraffic({
  workspaceSlug,
  scheme,
  host,
  reqPath,
  method,
  statusCode,
  resHeaders,
  allowLoopback = false,
}) {
  if (!workspaceSlug || !host || !statusCode || method === 'CONNECT') return;
  if (isLoopbackHost(host) && !allowLoopback) return;

  const tech = detectTechFromHeaders(resHeaders);
  const now = new Date().toISOString();

  const upsertEnriched = (type, value, extraTags = []) => {
    const existing = dbGet(
      'SELECT id, tech_json, tags_json, status_code FROM assets WHERE workspace_slug = ? AND type = ? AND value = ?',
      workspaceSlug,
      type,
      value,
    );
    if (existing) {
      const nextTech = mergeJsonArrayStrings(existing.tech_json, tech);
      const nextTags = mergeJsonArrayStrings(existing.tags_json, extraTags);
      dbRun(
        'UPDATE assets SET status_code = ?, tech_json = ?, tags_json = ?, last_seen_at = ? WHERE id = ?',
        statusCode,
        nextTech,
        nextTags,
        now,
        existing.id,
      );
    } else {
      dbRun(
        `INSERT OR IGNORE INTO assets
          (workspace_slug, type, value, source, status_code, tech_json, tags_json, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, 'traffic', ?, ?, ?, ?, ?)`,
        workspaceSlug,
        type,
        value,
        statusCode,
        JSON.stringify(tech),
        JSON.stringify(extraTags),
        now,
        now,
      );
    }
  };

  try {
    upsertEnriched('subdomain', host.toLowerCase());
    if (reqPath && !reqPath.includes('(TLS tunnel metadata)')) {
      const cleanPath = String(reqPath).split('?')[0];
      if (cleanPath.length <= 200 && !STATIC_ASSET_EXT.test(cleanPath)) {
        const endpointVal = `${scheme || 'https'}://${host.toLowerCase()}${cleanPath}`;
        upsertEnriched('endpoint', endpointVal, method ? [method.toUpperCase()] : []);
      }
    }
  } catch {
    // never break proxy delivery on enrichment error
  }
}

function recordWafCheck(host, statusCode, allowLoopbackPause = false) {
  if (statusCode !== 403 && statusCode !== 429) return false;
  const cleanHost = String(host || '').toLowerCase();
  if (!cleanHost) return false;
  if (isLoopbackHost(cleanHost) && !allowLoopbackPause) return false;
  const now = Date.now();
  const list = (wafWindows.get(cleanHost) || []).filter((ts) => now - ts <= WAF_WINDOW_MS);
  list.push(now);
  wafWindows.set(cleanHost, list);
  if (list.length >= WAF_THRESHOLD) {
    pausedHosts.add(cleanHost);
    broadcast('alert', {
      type: 'waf_burst',
      host: cleanHost,
      statusCode,
      count: list.length,
      message: `WAF/rate-limit burst (${list.length}x ${statusCode}) detected on ${cleanHost}; marked Paused.`,
      ts: new Date(now).toISOString(),
    });
    broadcast('proxy_state', getProxyStatus());
    if (typeof onWafBurstHook === 'function') {
      try {
        onWafBurstHook(cleanHost, statusCode);
      } catch {
        // ignore hook failure
      }
    }
    return true;
  }
  return pausedHosts.has(cleanHost);
}

function getActiveWorkspaceRow(overrideSlug = null) {
  const slug = overrideSlug || activeWorkspaceSlug;
  if (!slug) return null;
  return dbGet('SELECT * FROM workspaces WHERE slug = ?', slug) || null;
}

function applyWorkspaceHeaders(reqHeaders, wsRow, host, explicitWsHeader = false) {
  if (!wsRow?.custom_headers_json) return reqHeaders;
  if (isLoopbackHost(host) && !explicitWsHeader) return reqHeaders;
  let custom = {};
  try {
    custom = JSON.parse(wsRow.custom_headers_json || '{}') || {};
  } catch {
    return reqHeaders;
  }
  const existingLower = new Set(Object.keys(reqHeaders).map((k) => k.toLowerCase()));
  for (const [k, v] of Object.entries(custom)) {
    if (!k || v === undefined || v === null) continue;
    if (!existingLower.has(k.toLowerCase())) {
      reqHeaders[k] = String(v);
      existingLower.add(k.toLowerCase());
    }
  }
  return reqHeaders;
}

async function throttleWorkspaceRequest(wsRow, host, explicitWsHeader = false) {
  if (!wsRow) return { throttled: false };
  const maxRps = Number(wsRow.max_rps || 0);
  if (!Number.isFinite(maxRps) || maxRps <= 0) return { throttled: false };
  if (isLoopbackHost(host) && !explicitWsHeader) return { throttled: false };

  const intervalMs = Math.ceil(1000 / maxRps);
  const now = Date.now();
  const prevSlot = workspaceNextSlot.get(wsRow.slug) || 0;
  const scheduled = Math.max(now, prevSlot);
  const waitMs = scheduled - now;

  if (waitMs > MAX_RATE_QUEUE_WAIT_MS) {
    return { throttled: true, retryAfterMs: waitMs };
  }
  workspaceNextSlot.set(wsRow.slug, scheduled + intervalMs);
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return { throttled: false, waitedMs: waitMs };
}

function insertTrafficRow(row) {
  dbRun(
    `INSERT INTO traffic_logs
      (id, workspace_slug, task_id, tool_run_id, method, scheme, host, path, url, status_code,
       req_headers_json, req_body, res_headers_json, res_body, res_bytes, duration_ms,
       paused_flag, in_scope_flag, mitm_flag, replayed_from, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    row.mitm_flag ?? 0,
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
    mitm_flag: row.mitm_flag ?? 0,
    replayed_from: row.replayed_from,
    created_at: row.created_at,
  });
}

function resolveProxyTarget(req, overrideScheme = null, connectMeta = null) {
  if (/^https?:\/\//i.test(req.url || '')) {
    return new URL(req.url);
  }
  const scheme = overrideScheme || 'http';
  let hostHeader = req.headers.host || '';
  if (!hostHeader && connectMeta?.host) {
    const defaultPort = scheme === 'https' ? 443 : 80;
    hostHeader = connectMeta.port && connectMeta.port !== defaultPort
      ? `${connectMeta.host}:${connectMeta.port}`
      : connectMeta.host;
  }
  if (!hostHeader) hostHeader = '127.0.0.1';
  return new URL(`${scheme}://${hostHeader}${req.url || '/'}`);
}

function forwardProxyHttp(req, res, { isMitm = false, connectMeta = null } = {}) {
  const start = Date.now();
  let targetUrl;
  try {
    targetUrl = resolveProxyTarget(req, isMitm ? 'https' : 'http', connectMeta);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid proxy request URL' }));
    return;
  }

  const explicitWsHeader = Boolean(req.headers['x-andtec-workspace'] || connectMeta?.explicitWs);
  const allowLoopbackEnrich = String(req.headers['x-andtec-enrich'] || '') === '1';
  const allowLoopbackWafPause = String(req.headers['x-andtec-waf-test'] || connectMeta?.wafTest || '') === '1';
  const wsSlug = req.headers['x-andtec-workspace'] || connectMeta?.wsSlug || activeWorkspaceSlug;
  const wsRow = getActiveWorkspaceRow(wsSlug);
  const scopeCheck = strictScope ? checkScope(wsRow, targetUrl.toString()) : { allowed: true, host: targetUrl.hostname };

  const reqChunks = [];
  let reqBytes = 0;
  req.on('data', (chunk) => {
    reqBytes += chunk.length;
    if (reqBytes <= MAX_BODY_CAPTURE * 2) reqChunks.push(chunk);
  });

  req.on('end', async () => {
    const reqBody = captureBody(reqChunks, req.headers);
    const reqHeaders = sanitizeHeaders(req.headers);
    delete reqHeaders['proxy-connection'];
    delete reqHeaders['x-andtec-workspace'];
    delete reqHeaders['x-andtec-enrich'];
    delete reqHeaders['x-andtec-waf-test'];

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
        mitm_flag: isMitm ? 1 : 0,
        replayed_from: null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    const lowerTargetHost = String(targetUrl.hostname || '').toLowerCase();
    if (pausedHosts.has(lowerTargetHost)) {
      const id = nextId();
      const errJson = JSON.stringify({
        error: 'Blocked by ANDTEC WAF Circuit Breaker',
        host: lowerTargetHost,
        reason: `Host "${lowerTargetHost}" is paused after a 403/429 WAF burst. Resume via POST /api/proxy/resume or UI after cooldown.`,
      });
      res.writeHead(429, { 'Content-Type': 'application/json' });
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
        status_code: 429,
        req_headers_json: JSON.stringify(reqHeaders),
        req_body: reqBody.text,
        res_headers_json: JSON.stringify({ 'content-type': 'application/json' }),
        res_body: errJson,
        res_bytes: Buffer.byteLength(errJson),
        duration_ms: Date.now() - start,
        paused_flag: 1,
        in_scope_flag: 1,
        mitm_flag: isMitm ? 1 : 0,
        replayed_from: null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    // Apply per-workspace policy middleware: auto-inject headers + smooth rate limiter
    applyWorkspaceHeaders(reqHeaders, wsRow, targetUrl.hostname, explicitWsHeader);
    const rateDecision = await throttleWorkspaceRequest(wsRow, targetUrl.hostname, explicitWsHeader);
    if (rateDecision.throttled) {
      const errJson = JSON.stringify({
        error: 'Rate limit queue full (ANDTEC local workspace rate limiter)',
        retryAfterMs: rateDecision.retryAfterMs,
      });
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(errJson);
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
        status_code: 429,
        req_headers_json: JSON.stringify(reqHeaders),
        req_body: reqBody.text,
        res_headers_json: JSON.stringify({ 'content-type': 'application/json' }),
        res_body: errJson,
        res_bytes: Buffer.byteLength(errJson),
        duration_ms: Date.now() - start,
        paused_flag: 1,
        in_scope_flag: 1,
        mitm_flag: isMitm ? 1 : 0,
        replayed_from: null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const reqOpts = {
      hostname: targetUrl.hostname,
      port: targetUrl.port || (isHttps ? 443 : 80),
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers: reqHeaders,
      timeout: 30000,
    };
    if (isHttps && isLoopbackHost(targetUrl.hostname)) {
      // Allow self-signed certificates on local loopback test targets while strictly verifying remote targets.
      reqOpts.rejectUnauthorized = false;
    }

    const upstreamReq = transport.request(reqOpts, (upstreamRes) => {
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
        const pausedFlag = recordWafCheck(targetUrl.hostname, upstreamRes.statusCode, allowLoopbackWafPause) ? 1 : 0;
        const cleanResHeaders = sanitizeHeaders(upstreamRes.headers);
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
          res_headers_json: JSON.stringify(cleanResHeaders),
          res_body: resBody.text,
          res_bytes: capturedResBytes,
          duration_ms: Date.now() - start,
          paused_flag: pausedFlag,
          in_scope_flag: 1,
          mitm_flag: isMitm ? 1 : 0,
          replayed_from: null,
          created_at: new Date().toISOString(),
        });
        autoEnrichAssetFromTraffic({
          workspaceSlug: wsSlug,
          scheme: targetUrl.protocol.replace(':', ''),
          host: targetUrl.hostname,
          reqPath: targetUrl.pathname,
          method: req.method || 'GET',
          statusCode: upstreamRes.statusCode || 0,
          resHeaders: cleanResHeaders,
          allowLoopback: allowLoopbackEnrich,
        });
      });
    });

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
        mitm_flag: isMitm ? 1 : 0,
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

function handleHttpProxy(req, res) {
  forwardProxyHttp(req, res, { isMitm: false, connectMeta: null });
}

function handleMitmHttpRequest(req, res) {
  const connectMeta = req.socket?._connectMeta || null;
  forwardProxyHttp(req, res, { isMitm: true, connectMeta });
}

async function getTlsServerForHost(host) {
  if (!net.isIP(host) || host === '127.0.0.1') {
    return mitmTlsServer;
  }
  if (ipTlsServers.has(host)) return ipTlsServers.get(host);
  const entry = await getHostCertEntry(host);
  const srv = tls.createServer(
    {
      key: entry.key,
      cert: entry.cert,
      ALPNProtocols: ['http/1.1'],
    },
    (tlsSocket) => {
      tlsSocket._connectMeta = tlsSocket._parent?._connectMeta || null;
      tlsSocket.on('error', () => {});
      mitmHttpServer.emit('connection', tlsSocket);
    },
  );
  srv.on('tlsClientError', () => {});
  ipTlsServers.set(host, srv);
  return srv;
}

function handleConnect(req, clientSocket, head) {
  const start = Date.now();
  const [rawHost, rawPort] = (req.url || '').split(':');
  const host = (rawHost || '').toLowerCase();
  const port = Number(rawPort || 443);
  const explicitWs = req.headers['x-andtec-workspace'] || null;
  const wafTest = req.headers['x-andtec-waf-test'] || null;
  const wsSlug = explicitWs || activeWorkspaceSlug;
  const wsRow = getActiveWorkspaceRow(wsSlug);
  const inScopeCheck = checkScope(wsRow, `https://${host}:${port}`, null, { isConnect: true });

  clientSocket.on('error', () => {});

  if (strictScope && !inScopeCheck.allowed) {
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
      res_body: inScopeCheck.reason,
      res_bytes: 0,
      duration_ms: Date.now() - start,
      paused_flag: 1,
      in_scope_flag: 0,
      mitm_flag: 0,
      replayed_from: null,
      created_at: new Date().toISOString(),
    });
    return;
  }

  if (pausedHosts.has(host)) {
    clientSocket.write('HTTP/1.1 429 Too Many Requests\r\nContent-Type: text/plain\r\n\r\nBlocked by ANDTEC WAF Circuit Breaker\n');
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
      status_code: 429,
      req_headers_json: JSON.stringify(sanitizeHeaders(req.headers)),
      req_body: '',
      res_headers_json: '{}',
      res_body: `Host "${host}" is paused by ANDTEC WAF Circuit Breaker.`,
      res_bytes: 0,
      duration_ms: Date.now() - start,
      paused_flag: 1,
      in_scope_flag: inScopeCheck.allowed ? 1 : 0,
      mitm_flag: 0,
      replayed_from: null,
      created_at: new Date().toISOString(),
    });
    return;
  }

  // MITM ONLY in-scope hosts (and loopback). Out-of-scope traffic when strictScope=false stays transparent tunnel.
  const wsMitmAllowed = wsRow ? Number(wsRow.mitm_enabled ?? 1) !== 0 : true;
  const shouldMitm = Boolean(
    mitmEnabled &&
      wsMitmAllowed &&
      mitmTlsServer &&
      mitmHttpServer &&
      (isLoopbackHost(host) || inScopeCheck.allowed),
  );

  if (shouldMitm) {
    Promise.all([getHostSecureContext(host), getTlsServerForHost(host)])
      .then(([, targetTlsServer]) => {
        if (clientSocket.destroyed) return;
        clientSocket._connectMeta = { host, port, wsSlug, explicitWs, wafTest };
        clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: ANDTEC-MITM\r\n\r\n', () => {
          if (clientSocket.destroyed) return;
          if (head && head.length > 0) clientSocket.unshift(head);
          targetTlsServer.emit('connection', clientSocket);
        });
      })
      .catch(() => {
        if (!clientSocket.destroyed) {
          clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        }
      });
    return;
  }

  // Transparent TCP tunnel passthrough (MITM disabled or out-of-scope host)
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
      path: `:${port} (TLS tunnel passthrough)`,
      url: `https://${host}:${port}`,
      status_code: status,
      req_headers_json: JSON.stringify(sanitizeHeaders(req.headers)),
      req_body: '',
      res_headers_json: '{}',
      res_body: '[HTTPS CONNECT transparent tunnel passthrough; MITM disabled or host out-of-scope]',
      res_bytes: transferred,
      duration_ms: Date.now() - start,
      paused_flag: 0,
      in_scope_flag: inScopeCheck.allowed ? 1 : 0,
      mitm_flag: 0,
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
  const lowerReplayHost = String(targetUrl.hostname || '').toLowerCase();
  if (pausedHosts.has(lowerReplayHost)) {
    const err = new Error(`Host "${lowerReplayHost}" is paused by ANDTEC WAF Circuit Breaker; resume host before replaying.`);
    err.statusCode = 429;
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
  applyWorkspaceHeaders(headers, wsRow, targetUrl.hostname, Boolean(overrides.workspace_slug));
  const rateDecision = await throttleWorkspaceRequest(wsRow, targetUrl.hostname, Boolean(overrides.workspace_slug));
  if (rateDecision.throttled) {
    const err = new Error('Rate limit queue full (ANDTEC local workspace rate limiter)');
    err.statusCode = 429;
    throw err;
  }

  const body = overrides.body !== undefined ? String(overrides.body) : row.req_body || '';

  const start = Date.now();
  const isHttps = targetUrl.protocol === 'https:';
  const transport = isHttps ? https : http;
  const reqOpts = {
    hostname: targetUrl.hostname,
    port: targetUrl.port || (isHttps ? 443 : 80),
    path: targetUrl.pathname + targetUrl.search,
    method,
    headers,
    timeout: 30000,
  };
  if (isHttps && isLoopbackHost(targetUrl.hostname)) {
    reqOpts.rejectUnauthorized = false;
  }

  return new Promise((resolve, reject) => {
    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      let totalBytes = 0;
      res.on('data', (c) => {
        totalBytes += c.length;
        if (totalBytes <= MAX_BODY_CAPTURE * 2) chunks.push(c);
      });
      res.on('end', () => {
        const captured = captureBody(chunks, res.headers);
        const pausedFlag = recordWafCheck(targetUrl.hostname, res.statusCode) ? 1 : 0;
        const cleanResHeaders = sanitizeHeaders(res.headers);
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
          res_headers_json: JSON.stringify(cleanResHeaders),
          res_body: captured.text,
          res_bytes: totalBytes,
          duration_ms: Date.now() - start,
          paused_flag: pausedFlag,
          in_scope_flag: 1,
          mitm_flag: isHttps ? 1 : 0,
          replayed_from: id,
          created_at: new Date().toISOString(),
        };
        insertTrafficRow(newRow);
        autoEnrichAssetFromTraffic({
          workspaceSlug: wsSlug,
          scheme: targetUrl.protocol.replace(':', ''),
          host: targetUrl.hostname,
          reqPath: targetUrl.pathname,
          method,
          statusCode: res.statusCode || 0,
          resHeaders: cleanResHeaders,
        });
        resolve(dbGet('SELECT * FROM traffic_logs WHERE id = ?', newId));
      });
    });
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
    ? dbAll(
        'SELECT workspace_slug, method, scheme, host, path, status_code, res_headers_json FROM traffic_logs WHERE workspace_slug = ? AND in_scope_flag = 1',
        workspaceSlug,
      )
    : dbAll(
        'SELECT workspace_slug, method, scheme, host, path, status_code, res_headers_json FROM traffic_logs WHERE in_scope_flag = 1',
      );

  const now = new Date().toISOString();
  let added = 0;

  for (const row of rows) {
    const ws = row.workspace_slug || workspaceSlug || activeWorkspaceSlug || 'example-reference';
    if (!row.host) continue;

    let resHeaders = {};
    try {
      resHeaders = JSON.parse(row.res_headers_json || '{}');
    } catch {
      resHeaders = {};
    }
    const tech = detectTechFromHeaders(resHeaders);

    const hostRes = dbRun(
      `INSERT OR IGNORE INTO assets (workspace_slug, type, value, source, status_code, tech_json, first_seen_at, last_seen_at)
       VALUES (?, 'subdomain', ?, 'traffic', ?, ?, ?, ?)`,
      ws,
      row.host,
      row.status_code ?? null,
      JSON.stringify(tech),
      now,
      now,
    );
    added += hostRes.changes;
    if (hostRes.changes === 0 && (row.status_code || tech.length > 0)) {
      const ex = dbGet('SELECT id, tech_json FROM assets WHERE workspace_slug = ? AND type = ? AND value = ?', ws, 'subdomain', row.host);
      if (ex) {
        dbRun(
          'UPDATE assets SET status_code = COALESCE(?, status_code), tech_json = ?, last_seen_at = ? WHERE id = ?',
          row.status_code ?? null,
          mergeJsonArrayStrings(ex.tech_json, tech),
          now,
          ex.id,
        );
      }
    }

    if (row.path && !row.path.includes('(TLS tunnel')) {
      const cleanPath = row.path.split('?')[0];
      const endpointVal = `${row.scheme || 'http'}://${row.host}${cleanPath}`;
      const epTags = row.method && row.method !== 'CONNECT' ? [row.method.toUpperCase()] : [];
      const epRes = dbRun(
        `INSERT OR IGNORE INTO assets (workspace_slug, type, value, source, status_code, tech_json, tags_json, first_seen_at, last_seen_at)
         VALUES (?, 'endpoint', ?, 'traffic', ?, ?, ?, ?, ?)`,
        ws,
        endpointVal,
        row.status_code ?? null,
        JSON.stringify(tech),
        JSON.stringify(epTags),
        now,
        now,
      );
      added += epRes.changes;
      if (epRes.changes === 0 && (row.status_code || tech.length > 0 || epTags.length > 0)) {
        const ex = dbGet('SELECT id, tech_json, tags_json FROM assets WHERE workspace_slug = ? AND type = ? AND value = ?', ws, 'endpoint', endpointVal);
        if (ex) {
          dbRun(
            'UPDATE assets SET status_code = COALESCE(?, status_code), tech_json = ?, tags_json = ?, last_seen_at = ? WHERE id = ?',
            row.status_code ?? null,
            mergeJsonArrayStrings(ex.tech_json, tech),
            mergeJsonArrayStrings(ex.tags_json, epTags),
            now,
            ex.id,
          );
        }
      }
    }
  }

  const totalRow = workspaceSlug
    ? dbGet('SELECT COUNT(*) AS count FROM assets WHERE workspace_slug = ?', workspaceSlug)
    : dbGet('SELECT COUNT(*) AS count FROM assets');
  broadcast('assets_updated', { added, total: totalRow?.count || 0 });
  return { added, total: totalRow?.count || 0 };
}

export async function startProxyServer() {
  if (proxyServer) return proxyServer;

  ensureRootCa();
  const defaultLeaf = await getHostCertEntry('localhost', ['IP:127.0.0.1']);

  mitmHttpServer = http.createServer(handleMitmHttpRequest);
  mitmHttpServer.on('clientError', (_err, socket) => {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  });

  mitmTlsServer = tls.createServer(
    {
      key: defaultLeaf.key,
      cert: defaultLeaf.cert,
      ALPNProtocols: ['http/1.1'],
      SNICallback: (servername, cb) => {
        getHostSecureContext(servername || 'localhost')
          .then((ctx) => cb(null, ctx))
          .catch((err) => cb(err));
      },
    },
    (tlsSocket) => {
      tlsSocket._connectMeta = tlsSocket._parent?._connectMeta || null;
      tlsSocket.on('error', () => {});
      mitmHttpServer.emit('connection', tlsSocket);
    },
  );
  mitmTlsServer.on('tlsClientError', () => {});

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
  for (const srv of ipTlsServers.values()) {
    try {
      srv.close();
    } catch {
      // ignore
    }
  }
  ipTlsServers.clear();
  if (mitmTlsServer) {
    try {
      mitmTlsServer.close();
    } catch {
      // ignore
    }
    mitmTlsServer = null;
  }
  if (mitmHttpServer) {
    try {
      mitmHttpServer.close();
      mitmHttpServer.closeAllConnections?.();
    } catch {
      // ignore
    }
    mitmHttpServer = null;
  }
  workspaceNextSlot.clear();
  clearCaMemoryCache();

  if (!proxyServer) return Promise.resolve();
  return new Promise((resolve) => {
    proxyServer.close(() => {
      proxyServer = null;
      resolve();
    });
    proxyServer.closeAllConnections?.();
  });
}
