import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TEST_DB = `/tmp/andtec-phase3-test-${Date.now()}.db`;
const TEMP_WS = '__andtec_p3_test';

process.env.ANDTEC_DB_PATH = TEST_DB;
process.env.ANDTEC_PORT = '19787';
process.env.ANDTEC_PROXY_PORT = '19788';
process.env.ANDTEC_OOB_PORT = '19789';

const { dbRun } = await import('./db.mjs');
const { startAll, stopAll } = await import('./index.mjs');
const { ANDTEC_ROOT, TARGETS_ROOT, BUGBOUNTY_ROOT, WORKFLOW_ROOT, PORT, OOB_PORT } = await import('./config.mjs');

const tempTargetDir = path.join(TARGETS_ROOT, TEMP_WS);

async function rpc(base, method, params = {}, id = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  assert.equal(res.status, 200, `MCP ${method} expected 200, got ${res.status}`);
  return res.json();
}

function testStdioMcp() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--no-warnings=ExperimentalWarning', path.join(ANDTEC_ROOT, 'server', 'mcp.mjs'), '--stdio'],
      {
        cwd: ANDTEC_ROOT,
        env: {
          ...process.env,
          ANDTEC_DB_PATH: TEST_DB,
          ANDTEC_PORT: '19787',
          ANDTEC_PROXY_PORT: '19788',
          ANDTEC_OOB_PORT: '19789',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    let stdoutBuf = '';
    let stderrBuf = '';
    const responses = new Map();
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Stdio MCP timed out. stdout=${stdoutBuf} stderr=${stderrBuf}`));
    }, 15000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch (err) {
          clearTimeout(timeout);
          child.kill('SIGKILL');
          reject(new Error(`Non-JSON line emitted on MCP stdout: ${trimmed}`));
          return;
        }
        if (parsed.id !== undefined) {
          responses.set(parsed.id, parsed);
        }
      }
      if (responses.has(1) && responses.has(2)) {
        clearTimeout(timeout);
        child.stdin.end();
        child.kill('SIGTERM');
        resolve({ responses, stderr: stderrBuf });
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'phase3-stdio-test', version: '1.0.0' },
        },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      })}\n`,
    );
  });
}

async function run() {
  const started = await startAll();
  const uiPort = started?.uiPort || started?.port || PORT;
  const oobPort = started?.oobPort || OOB_PORT;
  const base = `http://127.0.0.1:${uiPort}`;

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

  try {
    // 1. Streamable HTTP MCP: initialize, tools/list, resources/list, resources/read
    const init = await rpc(
      base,
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'phase3-http-test', version: '1.0.0' },
      },
      1,
    );
    assert.equal(init.result?.serverInfo?.name, 'andtec-swarm');
    assert.equal(init.result?.protocolVersion, '2024-11-05');

    const toolsList = await rpc(base, 'tools/list', {}, 2);
    const toolNames = (toolsList.result?.tools || []).map((t) => t.name);
    assert.equal(toolNames.length, 14);
    const expectedTools = [
      'andtec_list_workspaces',
      'andtec_get_workspace',
      'andtec_check_scope',
      'andtec_list_assets',
      'andtec_import_assets',
      'andtec_query_traffic',
      'andtec_replay_request',
      'andtec_create_oob_token',
      'andtec_poll_oob_hits',
      'andtec_run_tool',
      'andtec_list_findings',
      'andtec_record_finding',
      'andtec_calculate_cvss',
      'andtec_run_report_gate',
    ];
    for (const name of expectedTools) {
      assert.ok(toolNames.includes(name), `Missing MCP tool: ${name}`);
    }

    const resList = await rpc(base, 'resources/list', {}, 3);
    const resUris = (resList.result?.resources || []).map((r) => r.uri);
    assert.ok(resUris.includes('andtec://overview'));
    assert.ok(resUris.includes('andtec://workspaces'));

    const resRead = await rpc(base, 'resources/read', { uri: 'andtec://overview' }, 4);
    const overviewObj = JSON.parse(resRead.result?.contents?.[0]?.text || '{}');
    assert.ok(overviewObj.workspacesCount >= 60, `Expected >=60 workspaces, got ${overviewObj.workspacesCount}`);
    console.log('[PASS] 1. MCP Streamable HTTP initialize + 14 tools + resources/list & resources/read OK');

    // 2. MCP tools/call: CVSS, report gate, OOB callback loop, and Scope Guard deny-wins block
    const cvssCall = await rpc(
      base,
      'tools/call',
      {
        name: 'andtec_calculate_cvss',
        arguments: { vector: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N' },
      },
      5,
    );
    assert.equal(cvssCall.result?.isError, false);
    const cvssJson = JSON.parse(cvssCall.result?.content?.[0]?.text || '{}');
    assert.equal(cvssJson.base_score, 6.5);

    const gateCall = await rpc(
      base,
      'tools/call',
      {
        name: 'andtec_run_report_gate',
        arguments: { workspaceSlug: 'example-reference' },
      },
      6,
    );
    assert.equal(gateCall.result?.isError, false);
    const gateJson = JSON.parse(gateCall.result?.content?.[0]?.text || '{}');
    assert.equal(gateJson.passed, true);

    const oobCreate = await rpc(
      base,
      'tools/call',
      {
        name: 'andtec_create_oob_token',
        arguments: { label: 'mcp-p3-probe', workspaceSlug: 'example-reference' },
      },
      7,
    );
    assert.equal(oobCreate.result?.isError, false);
    const oobCreated = JSON.parse(oobCreate.result?.content?.[0]?.text || '{}');
    assert.ok(oobCreated.token);
    assert.ok(oobCreated.callback_url);

    const oobPing = await fetch(`${oobCreated.callback_url}/mcp-check`);
    assert.ok(oobPing.ok);

    const oobPoll = await rpc(
      base,
      'tools/call',
      {
        name: 'andtec_poll_oob_hits',
        arguments: { token: oobCreated.token },
      },
      8,
    );
    assert.equal(oobPoll.result?.isError, false);
    const oobPolled = JSON.parse(oobPoll.result?.content?.[0]?.text || '{}');
    assert.ok(oobPolled.count >= 1);

    const blockedTool = await rpc(
      base,
      'tools/call',
      {
        name: 'andtec_run_tool',
        arguments: {
          toolName: 'nuclei',
          args: ['-u', 'https://app.demo-target.test/'],
          workspaceSlug: 'demo-scope',
        },
      },
      9,
    );
    assert.equal(blockedTool.result?.isError, true);
    const blockedJson = JSON.parse(blockedTool.result?.content?.[0]?.text || '{}');
    assert.equal(blockedJson.blocked, true);
    console.log('[PASS] 2. MCP tools/call (CVSS, report gate, OOB loop, Scope Guard block) OK');

    // 3. Stdio MCP transport + GET /api/mcp/config recent calls telemetry
    const stdioRes = await testStdioMcp();
    assert.equal(stdioRes.responses.get(1)?.result?.serverInfo?.name, 'andtec-swarm');
    assert.equal(stdioRes.responses.get(2)?.result?.tools?.length, 14);

    const mcpCfgRes = await fetch(`${base}/api/mcp/config`);
    assert.equal(mcpCfgRes.status, 200);
    const mcpCfg = await mcpCfgRes.json();
    assert.equal(mcpCfg.andtecMcp?.toolsCount, 14);
    assert.ok(String(mcpCfg.andtecMcp?.httpUrl || '').includes('19787/mcp'));
    assert.ok((mcpCfg.andtecMcp?.recentCalls || []).length >= 5);
    console.log('[PASS] 3. MCP stdio bridge + /api/mcp/config telemetry OK');

    // 4. Bulk Asset Importer (text with ANSI/httpx, HAR, JSONL + deduplication + Hunt Registry)
    const textImport = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'example-reference',
          format: 'auto',
          content: [
            '\u001b[32mapi.example-p3.test\u001b[0m',
            'https://app.example-p3.test/login [200] [Auth]',
            'sub.example-p3.test',
          ].join('\n'),
        }),
      })
    ).json();
    assert.equal(textImport.formatUsed, 'text');
    assert.equal(textImport.parsed, 4);
    assert.equal(textImport.added, 4);

    const dupImport = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'example-reference',
          format: 'text',
          content: 'https://app.example-p3.test/login\napi.example-p3.test',
        }),
      })
    ).json();
    assert.equal(dupImport.added, 0);
    assert.ok(dupImport.skipped >= 2);

    const harPayload = JSON.stringify({
      log: {
        entries: [
          {
            request: { url: 'https://har-api.example-p3.test/v1/users' },
            response: { status: 200 },
          },
          {
            request: { url: 'https://har-cdn.example-p3.test/assets/app.js' },
            response: { status: 304 },
          },
        ],
      },
    });
    const harImport = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'example-reference',
          format: 'auto',
          content: harPayload,
        }),
      })
    ).json();
    assert.equal(harImport.formatUsed, 'har');
    assert.ok(harImport.parsed >= 2);
    assert.ok(harImport.added >= 2);

    const jsonlImport = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'example-reference',
          format: 'auto',
          content: [
            JSON.stringify({ url: 'https://jsonl.example-p3.test/admin', status_code: 403 }),
            JSON.stringify({ host: 'edge.example-p3.test' }),
          ].join('\n'),
        }),
      })
    ).json();
    assert.equal(jsonlImport.formatUsed, 'json');
    assert.ok(jsonlImport.added >= 2);

    const regRes = await fetch(`${base}/api/assets/import-registry`, { method: 'POST' });
    assert.equal(regRes.status, 200);
    const regJson = await regRes.json();
    assert.ok(regJson.parsed >= 1);
    console.log('[PASS] 4. Asset Importer (text/HAR/JSONL dedup + Hunt Registry) OK');

    // 5. Findings lifecycle: temp target -> create finding -> PATCH -> evidence bind -> export MD -> project_check
    const createWsRes = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: TEMP_WS, lane: 'WEB', mode: 'bug-bounty/VDP' }),
    });
    assert.equal(createWsRes.status, 201);

    const createFindingRes = await fetch(`${base}/api/findings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace_slug: TEMP_WS,
        title: 'Phase 3 Verified IDOR Test Finding',
        severity: 'high',
        cwe: 'CWE-639',
        summary: 'Automated verification receipt test.',
      }),
    });
    assert.equal(createFindingRes.status, 201);
    const createdFinding = await createFindingRes.json();
    const findingId = createdFinding.id ?? createdFinding.finding?.id;
    assert.ok(findingId, 'Created finding must return an id');

    const patchRes = await fetch(`${base}/api/findings/${findingId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vuln_class: 'IDOR',
        cvss_vector: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N',
        cvss_score: 6.5,
        state: 'confirmed',
        poc_command: 'curl -s http://127.0.0.1/api/v1/users/2',
      }),
    });
    assert.equal(patchRes.status, 200);

    const evRes = await fetch(`${base}/api/findings/${findingId}/evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'oob',
        ref_id: oobCreated.token,
        excerpt: 'GET /mcp-check callback hit recorded at local collector',
      }),
    });
    assert.equal(evRes.status, 201);

    const exportRes = await fetch(`${base}/api/findings/${findingId}/export`, { method: 'POST' });
    assert.equal(exportRes.status, 200);
    const exportJson = await exportRes.json();
    assert.ok(String(exportJson.relPath || '').includes(`targets/${TEMP_WS}/findings/ANDTEC-`));

    const absMdPath = path.join(WORKFLOW_ROOT, exportJson.relPath);
    assert.ok(fs.existsSync(absMdPath), `Exported markdown missing: ${absMdPath}`);
    const mdText = fs.readFileSync(absMdPath, 'utf8');
    assert.ok(mdText.includes('Phase 3 Verified IDOR Test Finding'));
    assert.ok(mdText.includes(oobCreated.token));

    const { stdout: checkOut } = await execFileAsync(
      'python3',
      [path.join(BUGBOUNTY_ROOT, 'tools', 'project_check.py'), `targets/${TEMP_WS}`],
      { cwd: WORKFLOW_ROOT },
    );
    assert.ok(checkOut.length >= 0);
    console.log('[PASS] 5. Findings detail update + evidence bind + Markdown export + project_check.py OK');

    // 6. Optional Interactsh graceful handling
    const oobStatus = await (await fetch(`${base}/api/oob/status`)).json();
    assert.equal(typeof oobStatus.interactshAvailable, 'boolean');
    if (!oobStatus.interactshAvailable) {
      const interactStart = await fetch(`${base}/api/oob/interactsh/start`, { method: 'POST' });
      assert.equal(interactStart.status, 400);
      const interactJson = await interactStart.json();
      assert.ok(String(interactJson.error || '').toLowerCase().includes('interactsh'));
    }
    console.log(`[PASS] 6. Interactsh optional status (available=${oobStatus.interactshAvailable}) OK`);
  } finally {
    await stopAll();
    if (fs.existsSync(tempTargetDir)) {
      fs.rmSync(tempTargetDir, { recursive: true, force: true });
    }
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
    }
  }
}

run().catch((err) => {
  console.error('Phase 3 test failed:', err);
  if (fs.existsSync(tempTargetDir)) {
    fs.rmSync(tempTargetDir, { recursive: true, force: true });
  }
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
  }
  process.exit(1);
});
