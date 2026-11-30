import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import { HOST, OOB_PORT } from './config.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';

const MAX_OOB_BODY = 64 * 1024;
let oobServer = null;
let interactshAvailable = false;
let interactshProc = null;
let interactshUrl = null;
let interactshError = null;

function detectInteractsh() {
  try {
    execFileSync('which', ['interactsh-client'], { stdio: 'ignore' });
    interactshAvailable = true;
  } catch {
    interactshAvailable = false;
  }
  return interactshAvailable;
}

export function getOobStatus() {
  const tokenRow = dbGet('SELECT COUNT(*) AS count FROM oob_tokens');
  const hitRow = dbGet('SELECT COUNT(*) AS count FROM oob_hits');
  return {
    active: Boolean(oobServer && oobServer.listening),
    host: HOST,
    port: OOB_PORT,
    tokensCount: Number(tokenRow?.count || 0),
    hitsCount: Number(hitRow?.count || 0),
    interactshAvailable,
    interactshRunning: Boolean(interactshProc),
    interactshUrl,
    interactshError,
  };
}

export function createOobToken({ workspace_slug = null, task_id = null, label = '' } = {}) {
  const token = `at_${crypto.randomBytes(5).toString('hex')}`;
  const callbackUrl = `http://${HOST}:${OOB_PORT}/t/${token}`;
  const now = new Date().toISOString();
  dbRun(
    `INSERT INTO oob_tokens (token, workspace_slug, task_id, label, provider, callback_url, created_at)
     VALUES (?, ?, ?, ?, 'local', ?, ?)`,
    token,
    workspace_slug,
    task_id,
    label,
    callbackUrl,
    now,
  );
  const created = dbGet('SELECT * FROM oob_tokens WHERE token = ?', token);
  broadcast('oob_token', created);
  return created;
}

export function listOobTokens(limit = 50) {
  return dbAll(
    `SELECT t.*, (SELECT COUNT(*) FROM oob_hits h WHERE h.token = t.token) AS hit_count
     FROM oob_tokens t
     ORDER BY t.created_at DESC
     LIMIT ?`,
    limit,
  );
}

export function listOobHits(token = null, limit = 100) {
  if (token) {
    return dbAll('SELECT * FROM oob_hits WHERE token = ? ORDER BY id DESC LIMIT ?', token, limit);
  }
  return dbAll('SELECT * FROM oob_hits ORDER BY id DESC LIMIT ?', limit);
}

function handleOobRequest(req, res) {
  const url = new URL(req.url || '/', `http://${HOST}:${OOB_PORT}`);
  const match = url.pathname.match(/^\/t\/([A-Za-z0-9_-]+)/);
  const headerToken = req.headers['x-andtec-token'] ? String(req.headers['x-andtec-token']) : null;
  const candidateToken = match ? match[1] : headerToken;

  const chunks = [];
  let total = 0;
  req.on('data', (c) => {
    total += c.length;
    if (total <= MAX_OOB_BODY) chunks.push(c);
  });

  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const tokenExists = candidateToken
      ? Boolean(dbGet('SELECT token FROM oob_tokens WHERE token = ?', candidateToken))
      : false;
    const token = tokenExists ? candidateToken : (candidateToken || '_unmatched');
    const now = new Date().toISOString();
    const remoteIp = req.socket?.remoteAddress || '127.0.0.1';

    const result = dbRun(
      `INSERT INTO oob_hits (token, protocol, remote_ip, method, path, headers_json, body, created_at)
       VALUES (?, 'http', ?, ?, ?, ?, ?, ?)`,
      token,
      remoteIp,
      req.method || 'GET',
      url.pathname + url.search,
      JSON.stringify(req.headers || {}),
      body,
      now,
    );

    const hit = dbGet('SELECT * FROM oob_hits WHERE id = ?', result.lastInsertRowid);
    broadcast('oob_hit', { hit, status: getOobStatus() });

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, token, recorded: Boolean(hit) }));
  });
}

export function startOobServer() {
  detectInteractsh();
  if (oobServer) return Promise.resolve(oobServer);
  oobServer = http.createServer(handleOobRequest);
  return new Promise((resolve, reject) => {
    oobServer.once('error', reject);
    oobServer.listen(OOB_PORT, HOST, () => {
      oobServer.off('error', reject);
      resolve(oobServer);
    });
  });
}

export function startInteractsh({ workspaceSlug = null } = {}) {
  detectInteractsh();
  if (!interactshAvailable) {
    const err = new Error(
      'interactsh-client is not installed on PATH. Install projectdiscovery/interactsh to enable public DNS/HTTP OOB callbacks.',
    );
    err.statusCode = 400;
    throw err;
  }
  if (interactshProc) {
    return getOobStatus();
  }

  interactshError = null;
  interactshUrl = null;
  const proc = spawn('interactsh-client', ['-json', '-v'], {
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  interactshProc = proc;

  const handleLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    const domainMatch = line.match(/\b([a-z0-9]{10,}\.oast\.[a-z0-9.-]+)\b/i);
    if (domainMatch && !interactshUrl) {
      const domain = domainMatch[1].toLowerCase();
      interactshUrl = `https://${domain}`;
      const token = domain.split('.')[0];
      dbRun(
        `INSERT OR IGNORE INTO oob_tokens (token, workspace_slug, task_id, label, provider, callback_url, created_at)
         VALUES (?, ?, NULL, 'interactsh-public', 'interactsh', ?, ?)`,
        token,
        workspaceSlug,
        interactshUrl,
        new Date().toISOString(),
      );
      broadcast('oob_token', dbGet('SELECT * FROM oob_tokens WHERE token = ?', token));
    }

    if (line.startsWith('{')) {
      try {
        const parsed = JSON.parse(line);
        const fullId = String(parsed['full-id'] || parsed.unique_id || 'interactsh');
        const token = fullId.split('.')[0];
        const res = dbRun(
          `INSERT INTO oob_hits (token, protocol, remote_ip, method, path, headers_json, body, created_at)
           VALUES (?, ?, ?, 'OOB', ?, '{}', ?, ?)`,
          token,
          String(parsed.protocol || 'http').toLowerCase(),
          String(parsed['remote-address'] || ''),
          String(parsed['full-id'] || '/'),
          String(parsed['raw-request'] || JSON.stringify(parsed)).slice(0, MAX_OOB_BODY),
          new Date().toISOString(),
        );
        const hit = dbGet('SELECT * FROM oob_hits WHERE id = ?', res.lastInsertRowid);
        broadcast('oob_hit', { hit, status: getOobStatus() });
      } catch {
        // ignore non-JSON line
      }
    }
  };

  let outBuf = '';
  const consume = (chunk) => {
    outBuf += chunk.toString();
    const parts = outBuf.split(/\r?\n/);
    outBuf = parts.pop() || '';
    for (const part of parts) handleLine(part);
  };

  proc.stdout.on('data', consume);
  proc.stderr.on('data', consume);
  proc.on('close', (code) => {
    if (interactshProc === proc) {
      interactshProc = null;
      if (code && code !== 0 && !interactshError) {
        interactshError = `interactsh-client exited with code ${code}`;
      }
    }
  });
  proc.on('error', (err) => {
    interactshProc = null;
    interactshError = err.message;
  });

  return getOobStatus();
}

export function stopInteractsh() {
  if (interactshProc) {
    try {
      interactshProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    interactshProc = null;
  }
  return getOobStatus();
}

export function stopOobServer() {
  stopInteractsh();
  if (!oobServer) return Promise.resolve();
  return new Promise((resolve) => {
    oobServer.close(() => {
      oobServer = null;
      resolve();
    });
    oobServer.closeAllConnections?.();
  });
}
