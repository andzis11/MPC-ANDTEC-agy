import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const TEST_DB = process.env.ANDTEC_DB_PATH || `/tmp/andtec-smoke-test-${Date.now()}.db`;
process.env.ANDTEC_DB_PATH = TEST_DB;
process.env.ANDTEC_PORT ||= '19787';
process.env.ANDTEC_PROXY_PORT ||= '19788';
process.env.ANDTEC_OOB_PORT ||= '19789';

const { MCP_JSON_PATH, TARGETS_ROOT, WORKFLOW_ROOT } = await import('./config.mjs');
const { dbRun } = await import('./db.mjs');
const { startAll, stopAll } = await import('./index.mjs');

const execFileAsync = promisify(execFile);

const MOCK_PORT = 18765;

function waitForPort(port, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        await fetch(`http://127.0.0.1:${port}/`);
        resolve();
      } catch {
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Mock server on port ${port} did not start in time`));
        } else {
          setTimeout(check, 150);
        }
      }
    };
    check();
  });
}

async function runTests() {
  const mockScript = path.join(TARGETS_ROOT, 'example-reference', 'poc', 'mock_server.py');
  const mockProc = spawn('python3', [mockScript, String(MOCK_PORT)], {
    cwd: WORKFLOW_ROOT,
    stdio: 'ignore',
  });

  let urls;
  try {
    await waitForPort(MOCK_PORT);
    urls = await startAll();
    const base = urls.uiUrl;

    // Seed synthetic restricted-scope fixture (never rely on private target directories in tests)
    dbRun(
      `INSERT OR REPLACE INTO workspaces
        (slug, path, lane, mode, authorization, lifecycle_status, target_summary, in_scope_json, out_of_scope_json, forbidden_tools_json, no_automated_scans, last_synced_at)
       VALUES (?, ?, 'WEB', 'bug-bounty/VDP', 'authorized', 'ACTIVE', 'app.demo-target.test', ?, ?, ?, 1, ?)`,
      'demo-scope',
      'targets/demo-scope',
      JSON.stringify(['app.demo-target.test']),
      JSON.stringify(['www.demo-target.test']),
      JSON.stringify(['nuclei']),
      new Date().toISOString(),
    );

    // a. Health + RSS memory
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.ok(health.metrics.processRssMb <= 350, `Expected RSS <= 350 MB, got ${health.metrics.processRssMb}`);
    console.log(`[PASS] a. /api/health OK (RSS=${health.metrics.processRssMb} MB, journal_mode=${health.journalMode})`);

    // b. Overview counts & host metrics
    const ovRes = await fetch(`${base}/api/overview`);
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.ok(ov.counts.workspacesCount >= 60, `Expected >=60 workspaces, got ${ov.counts.workspacesCount}`);
    assert.equal(ov.agents.length, 9, `Expected 9 agents, got ${ov.agents.length}`);
    assert.ok(ov.counts.skillsCount >= 200, `Expected >=200 skills, got ${ov.counts.skillsCount}`);
    assert.equal(typeof ov.metrics.cpuPct, 'number');
    assert.equal(typeof ov.metrics.ramPct, 'number');
    assert.equal(typeof ov.metrics.diskPct, 'number');
    console.log(`[PASS] b. /api/overview OK (workspaces=${ov.counts.workspacesCount}, agents=${ov.agents.length}, skills=${ov.counts.skillsCount}, findings=${ov.counts.confirmedFindings})`);

    // c. MCP config secret masking
    const mcpRes = await fetch(`${base}/api/mcp/config`);
    assert.equal(mcpRes.status, 200);
    const mcpText = await mcpRes.text();
    if (fs.existsSync(MCP_JSON_PATH)) {
      const rawMcp = JSON.parse(fs.readFileSync(MCP_JSON_PATH, 'utf8'));
      for (const srv of Object.values(rawMcp.mcpServers || {})) {
        for (const val of Object.values(srv.headers || {})) {
          const s = String(val);
          if (s.length > 8) {
            assert.equal(mcpText.includes(s), false, 'Plaintext MCP header leaked in /api/mcp/config!');
          }
        }
      }
    }
    assert.ok(mcpText.includes('****'), 'Expected masked **** marker in /api/mcp/config');
    console.log('[PASS] c. /api/mcp/config masks all credential headers');

    // d. Proxy capture + replay + extract
    const { stdout: proxiedBody } = await execFileAsync(
      'curl',
      [
        '-sS',
        '--max-time',
        '5',
        '--proxy',
        urls.proxyUrl,
        '-H',
        'Authorization: Bearer tok-alice',
        `http://127.0.0.1:${MOCK_PORT}/api/v2/invoices/10001`,
      ],
      { encoding: 'utf8' },
    );
    const parsedInvoice = JSON.parse(proxiedBody);
    assert.equal(parsedInvoice.id, 10001);

    // Allow tiny DB write settle
    await new Promise((r) => setTimeout(r, 150));
    const trafficRes = await fetch(`${base}/api/traffic?limit=10`);
    const trafficJson = await trafficRes.json();
    const captured = trafficJson.traffic.find((t) => t.path.includes('/api/v2/invoices/10001'));
    assert.ok(captured, 'Proxied request not found in /api/traffic');
    assert.equal(captured.status_code, 200);

    const replayRes = await fetch(`${base}/api/traffic/${encodeURIComponent(captured.id)}/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(replayRes.status, 201);
    const replayed = await replayRes.json();
    assert.equal(replayed.traffic.status_code, 200);

    const extRes = await fetch(`${base}/api/traffic/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceSlug: 'example-reference' }),
    });
    assert.equal(extRes.status, 200);
    const ext = await extRes.json();
    assert.ok(ext.total >= 1);
    console.log(`[PASS] d. Proxy capture, replay, and asset extraction OK (trafficId=${captured.id}, extractedTotal=${ext.total})`);

    // e. OOB Collector token + hit
    const tokRes = await fetch(`${base}/api/oob/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace_slug: 'example-reference', label: 'smoke-test' }),
    });
    assert.equal(tokRes.status, 201);
    const { token } = await tokRes.json();
    const { stdout: oobResp } = await execFileAsync(
      'curl',
      ['-sS', '--max-time', '5', `${urls.oobUrl}/t/${token.token}/probe?k=1`],
      { encoding: 'utf8' },
    );
    assert.equal(JSON.parse(oobResp).ok, true);

    const hitsRes = await fetch(`${base}/api/oob/hits?token=${encodeURIComponent(token.token)}`);
    const hitsJson = await hitsRes.json();
    assert.ok(hitsJson.hits.length >= 1, 'Expected OOB hit recorded');
    console.log(`[PASS] e. OOB Collector OK (token=${token.token}, hits=${hitsJson.hits.length})`);

    // f. Scope Guard test on demo-scope (forbidden tool nuclei + out-of-scope proxy block)
    const guardToolRes = await fetch(`${base}/api/tools/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolName: 'nuclei',
        args: ['-u', 'https://app.demo-target.test/'],
        workspaceSlug: 'demo-scope',
      }),
    });
    assert.equal(guardToolRes.status, 403, 'Expected forbidden tool nuclei on demo-scope to return 403');

    await fetch(`${base}/api/workspaces/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'demo-scope' }),
    });
    const { stdout: blockedRaw } = await execFileAsync(
      'curl',
      ['-s', '--max-time', '5', '-o', '/dev/null', '-w', '%{http_code}', '--proxy', urls.proxyUrl, 'http://www.demo-target.test/'],
      { encoding: 'utf8' },
    );
    const blockedProxyStatus = blockedRaw.trim();
    assert.equal(blockedProxyStatus, '403', 'Expected proxy Scope Guard to block www.demo-target.test');
    await fetch(`${base}/api/workspaces/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'example-reference' }),
    });
    console.log('[PASS] f. Scope Guard enforced 403 on forbidden tool & out-of-scope host');

    // g. CVSS calculation
    const cvssRes = await fetch(`${base}/api/findings/cvss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vector: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N' }),
    });
    assert.equal(cvssRes.status, 200);
    const cvss = await cvssRes.json();
    const score = Number(cvss.base_score ?? cvss.score ?? cvss.baseScore);
    assert.equal(score, 6.5, `Expected CVSS 6.5, got ${JSON.stringify(cvss)}`);
    console.log(`[PASS] g. /api/findings/cvss OK (score=${score}, severity=${cvss.severity})`);

    // h. Report gate
    const gateRes = await fetch(`${base}/api/findings/report-gate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceSlug: 'example-reference' }),
    });
    assert.equal(gateRes.status, 200);
    const gate = await gateRes.json();
    assert.equal(gate.passed, true, `Expected report_gate PASS, got: ${gate.output}`);
    assert.ok(gate.output.includes('READY-GATE: PASS'));
    console.log('[PASS] h. /api/findings/report-gate OK (READY-GATE: PASS)');

    // i. Project validation
    const valRes = await fetch(`${base}/api/workspaces/example-reference/validate`, { method: 'POST' });
    assert.equal(valRes.status, 200);
    const val = await valRes.json();
    assert.equal(val.passed, true, `Expected project_check PASS, got: ${val.output}`);
    console.log('[PASS] i. /api/workspaces/example-reference/validate OK');

    // j. Static UI & Logo assets
    const uiRes = await fetch(`${base}/`);
    assert.equal(uiRes.status, 200);
    const html = await uiRes.text();
    assert.ok(html.includes('ANDTEC'), 'Expected ANDTEC title in index.html');
    const logoRes = await fetch(`${base}/andtec-logo.png`);
    assert.equal(logoRes.status, 200);
    assert.ok((logoRes.headers.get('content-type') || '').includes('image/png'));
    const markRes = await fetch(`${base}/andtec-mark.png`);
    assert.equal(markRes.status, 200);
    console.log('[PASS] j. Static UI index.html & logo assets served cleanly');

    // Clean up smoke-test synthetic DB rows so user starts with clean telemetry
    dbRun("DELETE FROM traffic_logs WHERE host IN ('127.0.0.1', 'www.demo-target.test')");
    dbRun('DELETE FROM oob_hits WHERE token = ?', token.token);
    dbRun('DELETE FROM oob_tokens WHERE token = ?', token.token);
    dbRun("DELETE FROM tool_runs WHERE workspace_slug = 'demo-scope' AND status = 'blocked'");
    dbRun("DELETE FROM assets WHERE source = 'traffic' AND workspace_slug = 'example-reference'");

    console.log('\nALL 10 SMOKE TESTS PASSED!');
  } finally {
    mockProc.kill('SIGTERM');
    await stopAll();
    if (TEST_DB.startsWith('/tmp/andtec-')) {
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
      }
    }
  }
}

runTests().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
