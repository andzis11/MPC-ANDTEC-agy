import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const execFileAsync = promisify(execFile);

const STAMP = Date.now();
const TEST_DB = `/tmp/andtec-phase4-test-${STAMP}.db`;
const TEST_CA_DIR = `/tmp/andtec-ca-phase4-${STAMP}`;
const TMP_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'andtec-p4-work-'));

process.env.ANDTEC_DB_PATH = TEST_DB;
process.env.ANDTEC_CA_DIR = TEST_CA_DIR;
process.env.ANDTEC_PORT = '19787';
process.env.ANDTEC_PROXY_PORT = '19788';
process.env.ANDTEC_OOB_PORT = '19789';

const { dbRun } = await import('./db.mjs');
const { startAll, stopAll } = await import('./index.mjs');
const { checkScope, parseScopeMarkdown } = await import('./scope.mjs');

const MOCK_HTTPS_PORT = 18443;

function createMockHttpsServer() {
  const keyPath = path.join(TMP_WORK, 'mock.key.pem');
  const certPath = path.join(TMP_WORK, 'mock.cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'pipe' },
  );

  const receivedHeaders = [];
  const server = https.createServer(
    {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    },
    (req, res) => {
      receivedHeaders.push({ url: req.url, headers: { ...req.headers } });
      const payload = JSON.stringify({
        secret_check: 'ok',
        echo_research: req.headers['x-research-id'] || null,
        access_token: 'tok_live_secret_999',
        path: req.url,
      });
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (acceptEnc.includes('gzip')) {
        const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'));
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          Server: 'cloudflare',
          'X-Powered-By': 'Next.js',
          'Content-Length': gz.length,
        });
        res.end(gz);
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          Server: 'cloudflare',
          'X-Powered-By': 'Next.js',
        });
        res.end(payload);
      }
    },
  );

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(MOCK_HTTPS_PORT, '127.0.0.1', () => {
      resolve({ server, receivedHeaders });
    });
  });
}

async function rpc(base, method, params = {}, id = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function run() {
  const { server: mockHttps, receivedHeaders } = await createMockHttpsServer();
  let urls;
  try {
    urls = await startAll();
    const base = urls.uiUrl;

    // Seed workspace with auto-headers and 4 RPS rate limit
    dbRun(
      `INSERT OR REPLACE INTO workspaces
        (slug, path, lane, mode, authorization, lifecycle_status, target_summary,
         in_scope_json, out_of_scope_json, forbidden_tools_json, no_automated_scans,
         custom_headers_json, max_rps, mitm_enabled, last_synced_at)
       VALUES (?, ?, 'WEB', 'bug-bounty/VDP', 'authorized', 'ACTIVE', 'localhost', ?, ?, ?, 1, ?, 4, 1, ?)`,
      'demo-mitm',
      'targets/demo-mitm',
      JSON.stringify(['localhost', '127.0.0.1']),
      JSON.stringify([]),
      JSON.stringify(['nuclei']),
      JSON.stringify({ 'X-Research-Id': 'researcher@example.com' }),
      new Date().toISOString(),
    );

    // 1. HTTPS MITM + CA download + Gzip decode + Auto-Headers + Rate Limiter + Replay
    const caRes = await fetch(`${base}/api/proxy/ca.pem`);
    assert.equal(caRes.status, 200);
    const caPem = await caRes.text();
    assert.ok(caPem.includes('BEGIN CERTIFICATE'), 'Root CA PEM must be valid');
    const caFile = path.join(TMP_WORK, 'andtec-root-ca.pem');
    fs.writeFileSync(caFile, caPem, 'utf8');

    const caDerRes = await fetch(`${base}/api/proxy/ca.crt`);
    assert.equal(caDerRes.status, 200);
    const caDerBuf = Buffer.from(await caDerRes.arrayBuffer());
    assert.ok(caDerBuf.length > 200, 'Root CA DER must be non-empty');

    const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyMSJ9.signature1234567890';
    const fakeApiKey = ['sk', 'live', '1234567890abcdefghijklmnop'].join('-');
    const t0 = Date.now();
    for (let i = 1; i <= 3; i += 1) {
      const { stdout } = await execFileAsync(
        'curl',
        [
          '-sS',
          '--max-time',
          '5',
          '--compressed',
          '--cacert',
          caFile,
          '--proxy',
          urls.proxyUrl,
          '-H',
          'X-Andtec-Workspace: demo-mitm',
          '-H',
          'X-Andtec-Enrich: 1',
          '-H',
          `Authorization: Bearer ${fakeJwt}`,
          '-H',
          'Cookie: sid=mysecretcookie; theme=dark',
          '-H',
          `X-Api-Key: ${fakeApiKey}`,
          `https://localhost:${MOCK_HTTPS_PORT}/v1/profile?api_key=rawkey123&n=${i}`,
        ],
        { encoding: 'utf8' },
      );
      const body = JSON.parse(stdout);
      assert.equal(body.secret_check, 'ok');
      assert.equal(body.echo_research, 'researcher@example.com', 'Proxy must auto-inject X-Research-Id header');
    }
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs >= 450, `Expected 3 requests at 4 RPS to take >=450ms, got ${elapsedMs}ms`);
    assert.equal(receivedHeaders.length, 3);

    await new Promise((r) => setTimeout(r, 150));
    const trafficJson = await (await fetch(`${base}/api/traffic?workspace=demo-mitm&limit=10`)).json();
    const captured = trafficJson.traffic.find((t) => t.method === 'GET' && t.path.includes('/v1/profile'));
    assert.ok(captured, 'Decrypted HTTPS GET request must be recorded in traffic_logs');
    assert.equal(captured.mitm_flag, 1, 'Captured MITM row must have mitm_flag=1');
    assert.equal(captured.status_code, 200);

    const detailJson = await (await fetch(`${base}/api/traffic/${encodeURIComponent(captured.id)}`)).json();
    assert.ok(detailJson.traffic.res_body.includes('"secret_check":"ok"'), 'Gzip response body must be decompressed cleanly');

    // Replay decrypted HTTPS request
    const replayRes = await fetch(`${base}/api/traffic/${encodeURIComponent(captured.id)}/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(replayRes.status, 201);
    const replayed = await replayRes.json();
    assert.equal(replayed.traffic.status_code, 200);
    assert.ok(replayed.traffic.res_body.includes('"secret_check":"ok"'));

    // Auto-enrichment verification on demo-mitm assets
    const enrichedAssets = await (await fetch(`${base}/api/assets?workspace=demo-mitm`)).json();
    const enrichedEp = enrichedAssets.assets.find((a) => a.value === 'https://localhost/v1/profile');
    assert.ok(enrichedEp, 'Auto-enrichment must register endpoint from MITM proxy');
    assert.equal(enrichedEp.status_code, 200);
    assert.ok(enrichedEp.tech_json.includes('Cloudflare'));
    assert.ok(enrichedEp.tech_json.includes('Next.js'));
    console.log(`[PASS] 1. HTTPS MITM + gzip decode + auto-header + rate limiter (${elapsedMs}ms for 3 reqs @4rps) + replay + enrichment OK`);

    // 2. scope.md Parser Fixes (Forbidden tools, path-scoped URLs, exact apex OOS vs wildcard passive enum)
    const sampleScope = `
# Scope & Policy - acme-demo
- Mandatory Operational Rules:
  - Stay under 5 requests per second (target <= 1 req/s read-only).
  - Identify every HTTP request with header: \`X-Research-Id: test@example.com\`
- No automated scans: true
- Forbidden tools: nuclei, sqlmap, ffuf, naabu, dalfox, katana

## In-Scope Assets
- https://app.acme-demo.test
- *.acme-demo.test
- https://github.com/acme-org

## Out-of-Scope Assets & Exclusions
- Marketing website (\`acme-demo.test\` WordPress) plugins or theme issues
`;
    const parsedScope = parseScopeMarkdown(sampleScope, '');
    assert.deepEqual(parsedScope.forbiddenTools.sort(), ['dalfox', 'ffuf', 'katana', 'naabu', 'nuclei', 'sqlmap']);
    assert.equal(parsedScope.noAutomatedScanners, true);
    assert.equal(parsedScope.customHeaders['X-Research-Id'], 'test@example.com');
    assert.equal(parsedScope.maxRps, 5);
    assert.ok(parsedScope.inScope.includes('github.com/acme-org'), 'Path-scoped URL must preserve /acme-org');
    assert.ok(!parsedScope.inScope.includes('github.com'), 'Must NOT broaden https://github.com/acme-org to github.com');

    const mockWsRow = {
      slug: 'acme-demo-test',
      authorization: 'authorized',
      in_scope_json: JSON.stringify(parsedScope.inScope),
      out_of_scope_json: JSON.stringify(parsedScope.outOfScope),
      forbidden_tools_json: JSON.stringify(parsedScope.forbiddenTools),
      no_automated_scans: 1,
    };
    assert.equal(checkScope(mockWsRow, 'https://github.com/acme-org/core-service').allowed, true);
    assert.equal(checkScope(mockWsRow, 'https://github.com/other-org/linux').allowed, false);
    assert.equal(checkScope(mockWsRow, 'https://acme-demo.test/', 'curl').allowed, false);
    assert.equal(checkScope(mockWsRow, 'acme-demo.test', 'subfinder').allowed, true);
    assert.equal(checkScope(mockWsRow, 'https://app.acme-demo.test/', 'nuclei').allowed, false);
    console.log('[PASS] 2. scope.md parser (forbidden tools, custom headers, max_rps, path scope, passive wildcard) OK');

    // 3. MCP andtec_check_scope latency < 50ms + Single-Workspace Sync
    const latTimes = [];
    for (let i = 0; i < 5; i += 1) {
      const s0 = performance.now();
      const resp = await rpc(base, 'tools/call', {
        name: 'andtec_check_scope',
        arguments: { target: 'https://localhost:18443/v1/profile', workspaceSlug: 'demo-mitm' },
      }, 100 + i);
      latTimes.push(performance.now() - s0);
      assert.equal(resp.result?.isError, false);
    }
    const avgMs = latTimes.reduce((a, b) => a + b, 0) / latTimes.length;
    assert.ok(avgMs < 50, `Expected andtec_check_scope avg < 50ms, got ${avgMs.toFixed(1)}ms`);

    const syncStart = performance.now();
    const syncOneRes = await fetch(`${base}/api/workspaces/example-reference/sync`, { method: 'POST' });
    const syncMs = performance.now() - syncStart;
    assert.equal(syncOneRes.status, 200);
    const syncOneJson = await syncOneRes.json();
    assert.equal(syncOneJson.workspace.slug, 'example-reference');
    assert.ok(syncMs < 300, `Single-workspace sync should be fast, got ${syncMs.toFixed(1)}ms`);
    console.log(`[PASS] 3. MCP andtec_check_scope avg=${avgMs.toFixed(1)}ms (<50ms) & single-workspace sync=${syncMs.toFixed(1)}ms OK`);

    // 4. Asset pagination + PATCH /api/assets/:id + Workspace proxy policy PATCH
    const bulkLines = Array.from({ length: 12 }, (_, idx) => `https://ep.demo-p4.test/item/${idx + 1}`).join('\n');
    await fetch(`${base}/api/assets/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceSlug: 'demo-mitm', content: bulkLines, format: 'text' }),
    });
    const page1 = await (await fetch(`${base}/api/assets?workspace=demo-mitm&limit=5&offset=0`)).json();
    const page2 = await (await fetch(`${base}/api/assets?workspace=demo-mitm&limit=5&offset=5`)).json();
    assert.equal(page1.assets.length, 5);
    assert.equal(page2.assets.length, 5);
    assert.ok(page1.total >= 12);
    assert.notEqual(page1.assets[0].id, page2.assets[0].id);

    const patchAssetRes = await fetch(`${base}/api/assets/${page1.assets[0].id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classification: 'first-party',
        cname: 'd111.cloudfront.net',
        tags: ['verified', 'api'],
      }),
    });
    assert.equal(patchAssetRes.status, 200);
    const patchedAsset = (await patchAssetRes.json()).asset;
    assert.equal(patchedAsset.classification, 'first-party');
    assert.equal(patchedAsset.cname, 'd111.cloudfront.net');
    assert.ok(patchedAsset.tags_json.includes('verified'));

    const wsPatchRes = await fetch(`${base}/api/workspaces/demo-mitm`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ max_rps: 2.5, custom_headers: { 'X-Custom-Test': 'abc' }, mitm_enabled: true }),
    });
    assert.equal(wsPatchRes.status, 200);
    const wsPatched = (await wsPatchRes.json()).workspace;
    assert.equal(wsPatched.max_rps, 2.5);
    assert.equal(wsPatched.custom_headers['X-Custom-Test'], 'abc');
    console.log('[PASS] 4. Asset pagination (limit/offset/total), PATCH /api/assets/:id, & PATCH /api/workspaces/:slug OK');

    // 5. P2 Specialized Importers: OpenAPI 3, Next.js _buildManifest.js, GraphQL operations
    const openApiPayload = JSON.stringify({
      openapi: '3.0.3',
      servers: [{ url: 'https://api.demo-p4.test/v1' }],
      security: [{ apiKeyAuth: [] }],
      paths: {
        '/users/{id}': {
          get: { operationId: 'getUser', parameters: [{ name: 'id', in: 'path' }] },
          delete: { operationId: 'deleteUser' },
        },
        '/public/health': {
          get: { operationId: 'healthCheck', security: [] },
        },
      },
    });
    const oaRes = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceSlug: 'demo-mitm', content: openApiPayload, format: 'auto' }),
      })
    ).json();
    assert.equal(oaRes.formatUsed, 'openapi');
    assert.ok(oaRes.added >= 3);

    const nextManifest = `self.__BUILD_MANIFEST = {
      "/_app": ["static/chunks/app.js"],
      "/account/api-keys": ["static/chunks/keys.js"],
      "/ops/cases/[id]": ["static/chunks/case.js"],
      "/next-api/graphqlProxy": ["static/chunks/gql.js"],
      sortedPages: ["/_app", "/account/api-keys", "/ops/cases/[id]", "/next-api/graphqlProxy"]
    };`;
    const nextRes = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'demo-mitm',
          content: nextManifest,
          format: 'auto',
          baseUrl: 'https://app.demo-p4.test',
        }),
      })
    ).json();
    assert.equal(nextRes.formatUsed, 'nextjs');
    assert.ok(nextRes.added >= 3);

    const gqlChunk = `
      const op1 = { kind: "OperationDefinition", operation: "mutation", name: { kind: "Name", value: "TestPlaybookApiCall" } };
      query GetAccountRoles($id: ID!) { account(id: $id) { id } }
    `;
    const gqlRes = await (
      await fetch(`${base}/api/assets/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'demo-mitm',
          content: gqlChunk,
          format: 'auto',
          baseUrl: 'https://app.demo-p4.test/next-api/graphqlProxy',
        }),
      })
    ).json();
    assert.equal(gqlRes.formatUsed, 'graphql');
    assert.equal(gqlRes.added, 2);

    const gqlAssets = await (await fetch(`${base}/api/assets?workspace=demo-mitm&type=graphql_op`)).json();
    assert.equal(gqlAssets.total, 2);
    console.log('[PASS] 5. Specialized importers (OpenAPI 3, Next.js _buildManifest.js, GraphQL ops) OK');

    // 6. P2 Auto-Redaction on Finding Evidence & Export
    const fRes = await (
      await fetch(`${base}/api/findings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_slug: 'example-reference',
          title: 'Phase 4 Redaction Check',
          severity: 'high',
          summary: 'Verify automatic credential redaction on traffic receipt.',
          poc_command: `curl -H "Authorization: Bearer ${fakeJwt}" https://localhost/v1/profile?api_key=rawkey123`,
        }),
      })
    ).json();
    const findingId = fRes.finding.id;

    const bindRes = await fetch(`${base}/api/findings/${findingId}/evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'traffic', ref_id: captured.id }),
    });
    assert.equal(bindRes.status, 201);
    const bound = await bindRes.json();
    const excerpt = bound.added.excerpt;
    assert.ok(excerpt.includes('[REDACTED'), `Expected [REDACTED marker in excerpt:\n${excerpt}`);
    assert.equal(excerpt.includes('mysecretcookie'), false, 'Cookie value must be redacted!');
    assert.equal(excerpt.includes('rawkey123'), false, 'Query api_key must be redacted!');
    assert.equal(excerpt.includes('tok_live_secret_999'), false, 'JSON access_token must be redacted!');
    assert.equal(excerpt.includes(fakeApiKey), false, 'X-Api-Key secret must be redacted!');
    assert.equal(excerpt.includes(fakeJwt), false, 'Bearer JWT must be redacted!');
    console.log('[PASS] 6. Credential auto-redaction on bound traffic receipts OK');

    console.log('\nALL 6 PHASE-4 UPGRADE TESTS PASSED!');
  } finally {
    await stopAll();
    await new Promise((r) => mockHttps.close(r));
    fs.rmSync(TMP_WORK, { recursive: true, force: true });
    fs.rmSync(TEST_CA_DIR, { recursive: true, force: true });
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
    }
  }
}

run().catch((err) => {
  console.error('PHASE 4 UPGRADE TEST FAILED:', err);
  fs.rmSync(TMP_WORK, { recursive: true, force: true });
  fs.rmSync(TEST_CA_DIR, { recursive: true, force: true });
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
  }
  process.exit(1);
});
