import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

const TEST_DB = process.env.ANDTEC_DB_PATH || `/tmp/andtec-phase2-test-${Date.now()}.db`;
process.env.ANDTEC_DB_PATH = TEST_DB;
process.env.ANDTEC_PORT ||= '19787';
process.env.ANDTEC_PROXY_PORT ||= '19788';
process.env.ANDTEC_OOB_PORT ||= '19789';

const { dbRun } = await import('./db.mjs');
const { startAll, stopAll } = await import('./index.mjs');

const MOCK_LLM_PORT = 18799;

function startScenarioMockServer() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock/agent-v1' }] }));
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const msgs = body.messages || [];
        const lastMsg = msgs[msgs.length - 1] || {};
        const sysText = String(msgs[0]?.content || '');
        const allUserText = msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');

        let messagePayload = { role: 'assistant', content: 'Acknowledged.' };

        if (lastMsg.role === 'tool') {
          const toolResults = msgs.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
          messagePayload = {
            role: 'assistant',
            content: `## Summary\nTool output observed:\n\`\`\`json\n${toolResults.slice(0, 400)}\n\`\`\``,
          };
        } else if (String(lastMsg.content || '').includes('[TOOL_RESULT ')) {
          messagePayload = {
            role: 'assistant',
            content: `Fallback tool verified: ${String(lastMsg.content).slice(0, 120)}`,
          };
        } else if (allUserText.includes('RUN_NATIVE_TOOLS')) {
          messagePayload = {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_oob_1',
                type: 'function',
                function: {
                  name: 'create_oob_token',
                  arguments: JSON.stringify({ label: 'native-test', workspaceSlug: 'example-reference' }),
                },
              },
              {
                id: 'call_cvss_2',
                type: 'function',
                function: {
                  name: 'calculate_cvss',
                  arguments: JSON.stringify({ vector: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N' }),
                },
              },
            ],
          };
        } else if (allUserText.includes('RUN_TEXT_FALLBACK')) {
          messagePayload = {
            role: 'assistant',
            content:
              'Inspecting workspace now:\n```andtec_tool\n{"tool": "get_workspace_info", "args": {"slug": "example-reference"}}\n```',
          };
        } else if (allUserText.includes('RUN_SCOPE_BLOCK')) {
          messagePayload = {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_block_1',
                type: 'function',
                function: {
                  name: 'run_tool',
                  arguments: JSON.stringify({
                    toolName: 'nuclei',
                    args: ['-u', 'https://app.demo-target.test/'],
                    workspaceSlug: 'demo-scope',
                  }),
                },
              },
            ],
          };
        } else if (sysText.includes('goal-decomposer')) {
          messagePayload = {
            role: 'assistant',
            content: '- Verify example-reference scope rules\n- Review captured HTTP traffic for IDOR endpoints',
          };
        } else if (sysText.includes('planner')) {
          messagePayload = {
            role: 'assistant',
            content: 'Inspect example-reference workspace metadata and list findings.',
          };
        } else if (sysText.includes('main-agent')) {
          messagePayload = {
            role: 'assistant',
            content: 'Inspected scope and confirmed template workspace boundaries.',
          };
        } else if (sysText.includes('poc-validator')) {
          messagePayload = {
            role: 'assistant',
            content: 'Validation review complete: 1 reproduced reference finding.',
          };
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-p2',
            model: body.model,
            choices: [{ index: 0, message: messagePayload, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 20 }, completion_tokens: 30 },
          }),
        );
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(MOCK_LLM_PORT, '127.0.0.1', () => resolve(server));
  });
}

async function run() {
  const mockLlm = await startScenarioMockServer();
  let urls;
  try {
    urls = await startAll();
    const base = urls.uiUrl;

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

    const pRes = await fetch(`${base}/api/llm/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Scenario Mock',
        kind: '9router',
        base_url: `http://127.0.0.1:${MOCK_LLM_PORT}/v1`,
        model: 'mock/agent-v1',
        is_default: true,
      }),
    });
    assert.equal(pRes.status, 201);

    // a. Native tool_calls scenario
    const nativeChat = await (
      await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_slug: 'example-reference', content: 'RUN_NATIVE_TOOLS' }),
      })
    ).json();
    assert.equal(nativeChat.reply.sender, 'agent');
    assert.equal(nativeChat.steps.length, 2);
    assert.equal(nativeChat.steps[0].tool, 'create_oob_token');
    assert.equal(nativeChat.steps[1].tool, 'calculate_cvss');
    assert.ok(nativeChat.steps[1].summary.includes('6.5'));
    console.log('[PASS] a. Native tool_calls (create_oob_token + calculate_cvss = 6.5) OK');

    // Clear chat between scenarios so prior history triggers cleanly
    await fetch(`${base}/api/chat`, { method: 'DELETE' });

    // b. Text fallback ```andtec_tool``` scenario
    const fbChat = await (
      await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_slug: 'example-reference', content: 'RUN_TEXT_FALLBACK' }),
      })
    ).json();
    assert.equal(fbChat.reply.sender, 'agent');
    assert.equal(fbChat.steps.length, 1);
    assert.equal(fbChat.steps[0].tool, 'get_workspace_info');
    assert.equal(fbChat.steps[0].status, 'done');
    assert.ok(fbChat.steps[0].resultPreview.includes('example-reference'));
    console.log('[PASS] b. Text-fallback ```andtec_tool``` (get_workspace_info) OK');

    await fetch(`${base}/api/chat`, { method: 'DELETE' });

    // c. Scope Guard enforcement via LLM tool call
    const scopeChat = await (
      await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_slug: 'demo-scope', content: 'RUN_SCOPE_BLOCK' }),
      })
    ).json();
    assert.equal(scopeChat.steps.length, 1);
    assert.equal(scopeChat.steps[0].tool, 'run_tool');
    assert.equal(scopeChat.steps[0].status, 'blocked');
    assert.ok(scopeChat.steps[0].resultPreview.includes('forbidden'));
    console.log('[PASS] c. Scope Guard blocked forbidden nuclei call from LLM cleanly');

    // d. Full Swarm Autopilot Loop
    const startRes = await (
      await fetch(`${base}/api/autopilot/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceSlug: 'example-reference',
          goal: 'Map example-reference surface cleanly',
          tokenBudget: 50000,
          maxIterations: 1,
          allowActiveTools: false,
        }),
      })
    ).json();
    assert.equal(startRes.active, true);

    let ap = startRes;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      ap = await (await fetch(`${base}/api/autopilot/status`)).json();
      if (!ap.active && ap.status !== 'active') break;
    }
    assert.equal(ap.status, 'completed', `Expected completed autopilot status, got ${ap.status}`);
    assert.ok(ap.tokensUsed > 0, `Expected tokensUsed > 0, got ${ap.tokensUsed}`);
    assert.ok(ap.trace.length >= 4, `Expected >=4 trace entries, got ${ap.trace.length}`);

    const tasksJson = await (await fetch(`${base}/api/tasks`)).json();
    assert.ok(tasksJson.tasks.length >= 2, `Expected decomposed tasks, got ${tasksJson.tasks.length}`);
    console.log(`[PASS] d. Full Swarm Autopilot loop completed (tokens=${ap.tokensUsed}, trace=${ap.trace.length}, tasks=${tasksJson.tasks.length})`);

    console.log('\nALL 4 PHASE-2 TOOL-CALLING & AUTOPILOT TESTS PASSED!');
  } finally {
    await stopAll();
    await new Promise((r) => mockLlm.close(r));
    if (TEST_DB.startsWith('/tmp/andtec-')) {
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix, { force: true });
      }
    }
  }
}

run().catch((err) => {
  console.error('PHASE 2 TOOLS TEST FAILED:', err);
  process.exit(1);
});
