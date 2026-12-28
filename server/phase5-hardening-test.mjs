import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const STAMP = Date.now();
const TEST_DB = `/tmp/andtec-phase5-test-${STAMP}.db`;
const TEST_CA_DIR = `/tmp/andtec-ca-phase5-${STAMP}`;

process.env.ANDTEC_DB_PATH = TEST_DB;
process.env.ANDTEC_CA_DIR = TEST_CA_DIR;
process.env.ANDTEC_PORT = '19787';
process.env.ANDTEC_PROXY_PORT = '19788';
process.env.ANDTEC_OOB_PORT = '19789';

const { WORKFLOW_ROOT, TARGETS_ROOT } = await import('./config.mjs');
const { dbGet, dbRun } = await import('./db.mjs');
const { startAll, stopAll } = await import('./index.mjs');
const { parseScopeMarkdown } = await import('./scope.mjs');
const { syncWorkspaceFindings } = await import('./findings.mjs');

const MOCK_WAF_PORT = 18791;

function startMockWafServer() {
  let hitCount = 0;
  let returnWafBlock = true;
  const server = http.createServer((_req, res) => {
    hitCount += 1;
    if (returnWafBlock) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ waf: 'rate_limited', hitCount }));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, hitCount }));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(MOCK_WAF_PORT, '127.0.0.1', () => {
      resolve({
        server,
        getHits: () => hitCount,
        setBlock: (val) => { returnWafBlock = val; },
      });
    });
  });
}

function rawHttpRequest({ port, method = 'POST', reqPath = '/mcp', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c.toString(); });
        res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function run() {
  const wafMock = await startMockWafServer();
  const tempWs = `__andtec_p5_${STAMP}`;
  const tempWsDir = path.join(TARGETS_ROOT, tempWs);
  const tempListFile = path.join(WORKFLOW_ROOT, 'tmp', `p5-oos-list-${STAMP}.txt`);

  let urls;
  try {
    urls = await startAll();
    const base = urls.uiUrl;

    // 1. Localhost Security Boundary: DNS Rebinding, Cross-Site Fetch, Origin, and Simple Content-Type
    const rebindRes = await rawHttpRequest({
      port: 19787,
      method: 'GET',
      reqPath: '/api/health',
      headers: { Host: 'evil-rebind.attacker.test:19787' },
    });
    assert.equal(rebindRes.statusCode, 403, 'DNS rebinding Host header must be rejected with 403');

    const crossSiteRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(crossSiteRes.status, 403, 'Sec-Fetch-Site: cross-site must be rejected with 403');

    const badOriginRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-target.example.com',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(badOriginRes.status, 403, 'External Origin header must be rejected with 403');

    const nullOriginRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'null',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(nullOriginRes.status, 403, 'Origin: null must be rejected with 403');

    const sameOriginRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:19787',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(sameOriginRes.status, 200, 'Same-origin UI request must succeed');

    const textPlainRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(textPlainRes.status, 415, 'CORS-preflightless text/plain POST must be rejected with 415');
    console.log('[PASS] 1. Localhost DNS rebinding, cross-origin, Origin: null, and text/plain CSRF guards OK');

    // 2. Active WAF Circuit Breaker (pausedHosts actually blocks upstream requests until resumed)
    for (let i = 1; i <= 5; i += 1) {
      await execFileAsync('curl', [
        '-sS',
        '--max-time',
        '5',
        '--proxy',
        urls.proxyUrl,
        '-H',
        'X-Andtec-Waf-Test: 1',
        `http://127.0.0.1:${MOCK_WAF_PORT}/probe?i=${i}`,
      ]);
    }
    assert.equal(wafMock.getHits(), 5);

    // 6th request must be blocked locally by ANDTEC (upstream hits stay at 5!)
    wafMock.setBlock(false);
    const { stdout: sixthOut } = await execFileAsync('curl', [
      '-sS',
      '--max-time',
      '5',
      '--proxy',
      urls.proxyUrl,
      `http://127.0.0.1:${MOCK_WAF_PORT}/probe?i=6`,
    ]);
    assert.ok(sixthOut.includes('WAF Circuit Breaker'), `Expected WAF circuit breaker response, got: ${sixthOut}`);
    assert.equal(wafMock.getHits(), 5, 'Paused host must receive 0 upstream hits!');

    // Resume proxy and confirm 7th request reaches upstream
    const resumeRes = await fetch(`${base}/api/proxy/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '127.0.0.1' }),
    });
    assert.equal(resumeRes.status, 200);
    const { stdout: seventhOut } = await execFileAsync('curl', [
      '-sS',
      '--max-time',
      '5',
      '--proxy',
      urls.proxyUrl,
      `http://127.0.0.1:${MOCK_WAF_PORT}/probe?i=7`,
    ]);
    assert.equal(JSON.parse(seventhOut).ok, true);
    assert.equal(wafMock.getHits(), 6);
    console.log('[PASS] 2. WAF Circuit Breaker actively blocks paused hosts and resumes cleanly');

    // 3. Scope Guard Target-List (-l), --url=..., and empty-target network tool bypass protection
    dbRun(
      `INSERT OR REPLACE INTO workspaces
        (slug, path, lane, mode, authorization, lifecycle_status, target_summary, in_scope_json, out_of_scope_json, forbidden_tools_json, no_automated_scans, last_synced_at)
       VALUES (?, ?, 'WEB', 'bug-bounty/VDP', 'authorized', 'ACTIVE', 'app.demo-target.test', ?, ?, '[]', 1, ?)`,
      'demo-p5-scope',
      'targets/demo-p5-scope',
      JSON.stringify(['app.demo-target.test']),
      JSON.stringify(['oos.demo-target.test']),
      new Date().toISOString(),
    );

    fs.mkdirSync(path.dirname(tempListFile), { recursive: true });
    fs.writeFileSync(tempListFile, 'https://app.demo-target.test/\nhttps://oos.demo-target.test/admin\n', 'utf8');

    const listBypassRes = await fetch(`${base}/api/tools/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolName: 'httpx',
        args: ['-l', path.relative(WORKFLOW_ROOT, tempListFile), '-silent'],
        workspaceSlug: 'demo-p5-scope',
      }),
    });
    assert.equal(listBypassRes.status, 403, '-l file containing OOS host must be blocked with 403');

    const eqFlagRes = await fetch(`${base}/api/tools/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolName: 'curl',
        args: ['--url=https://oos.demo-target.test/secret'],
        workspaceSlug: 'demo-p5-scope',
      }),
    });
    assert.equal(eqFlagRes.status, 403, '--url=OOS must be blocked with 403');

    const noTargetNetRes = await fetch(`${base}/api/tools/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolName: 'katana',
        args: ['-silent'],
        workspaceSlug: 'demo-p5-scope',
      }),
    });
    assert.equal(noTargetNetRes.status, 403, 'Network tool with no target must NOT fall back to 127.0.0.1');

    const catalogJson = await (await fetch(`${base}/api/tools/catalog`)).json();
    const catNames = catalogJson.tools.map((t) => t.name);
    assert.ok(catNames.includes('intake_gate') && catNames.includes('check_dupes'), 'Catalog must expose intake_gate & check_dupes');
    console.log('[PASS] 3. Scope Guard (-l list inspection, --url=..., no-target block) + anti-dupe tool catalog OK');

    // 4. 11-State Finding Classification & ATTACKER-LEDGER.md Scope Fallback
    const recScope = parseScopeMarkdown(
      '',
      '# PROJECT\n- Target: pending\n',
      '## Engagement\n- Scope IN: *.recovered-scope.test, https://api.recovered-scope.test/v2\n- Scope OUT: blog.recovered-scope.test\n',
    );
    assert.ok(recScope.inScope.includes('*.recovered-scope.test'));
    assert.ok(recScope.inScope.includes('api.recovered-scope.test/v2'));
    assert.ok(recScope.outOfScope.includes('blog.recovered-scope.test'));

    fs.mkdirSync(path.join(tempWsDir, 'findings'), { recursive: true });
    fs.writeFileSync(
      path.join(tempWsDir, 'findings', 'F01-not-reportable.md'),
      '# F01 CORS reflection without credentials\n- Finding state: REPRODUCED_NOT_REPORTABLE\nLocal behavior observed, zero cross-account impact.\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tempWsDir, 'findings', 'F02-not-reproduced.md'),
      '# F02 Race hypothesis\n- Status: NOT_REPRODUCED\nTested 20 bursts, invariant held.\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tempWsDir, 'findings', 'F03-valid-with-negated-checklist.md'),
      '# F03 Cross-tenant invoice takeover\n- Decision: READY TO SUBMIT\n- Severity: High\nVerified 5/5.\n- fp-check: confirmed this is not a FALSE POSITIVE.\n- Dedup check: 0 matches, confirmed not a DUPLICATE.\n',
      'utf8',
    );

    syncWorkspaceFindings(tempWs);
    const f1 = dbGet("SELECT state FROM findings WHERE workspace_slug = ? AND file_path LIKE '%F01-%'", tempWs);
    const f2 = dbGet("SELECT state FROM findings WHERE workspace_slug = ? AND file_path LIKE '%F02-%'", tempWs);
    const f3 = dbGet("SELECT state FROM findings WHERE workspace_slug = ? AND file_path LIKE '%F03-%'", tempWs);
    assert.equal(f1?.state, 'candidate', 'REPRODUCED_NOT_REPORTABLE must be candidate, not confirmed');
    assert.equal(f2?.state, 'candidate', 'NOT_REPRODUCED must be candidate, not confirmed');
    assert.equal(f3?.state, 'confirmed', 'READY TO SUBMIT with negated FP/DUPLICATE checklist must stay confirmed');
    console.log('[PASS] 4. Finding 11-state classifier (negation-safe) & ATTACKER-LEDGER.md scope recovery OK');

    console.log('\nALL PHASE-5 HARDENING TESTS PASSED!');
  } finally {
    await stopAll();
    await new Promise((r) => wafMock.server.close(r));
    if (fs.existsSync(tempWsDir)) fs.rmSync(tempWsDir, { recursive: true, force: true });
    if (fs.existsSync(tempListFile)) fs.rmSync(tempListFile, { force: true });
    fs.rmSync(TEST_CA_DIR, { recursive: true, force: true });
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
    }
  }
}

run().catch((err) => {
  console.error('PHASE 5 HARDENING TEST FAILED:', err);
  process.exit(1);
});
