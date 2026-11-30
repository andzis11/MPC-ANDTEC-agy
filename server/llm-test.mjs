import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

const TEST_DB = process.env.ANDTEC_DB_PATH || `/tmp/andtec-llm-test-${Date.now()}.db`;
process.env.ANDTEC_DB_PATH = TEST_DB;
process.env.ANDTEC_PORT ||= '19787';
process.env.ANDTEC_PROXY_PORT ||= '19788';
process.env.ANDTEC_OOB_PORT ||= '19789';

const { startAll, stopAll } = await import('./index.mjs');

const MOCK_LLM_PORT = 18799;

function startMockLlmServer() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mock/fast-v1', object: 'model' },
            { id: 'mock/strong-v2', object: 'model' },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-mock-1',
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: `Verified response using model ${body.model}`,
                },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 120,
              prompt_tokens_details: { cached_tokens: 48 },
              completion_tokens: 24,
              total_tokens: 144,
            },
          }),
        );
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(MOCK_LLM_PORT, '127.0.0.1', () => resolve(server));
  });
}

async function run() {
  const mockLlm = await startMockLlmServer();
  let urls;
  try {
    urls = await startAll();
    const base = urls.uiUrl;

    // 1. Create provider with mock OpenAI-compatible URL & test key
    const createRes = await fetch(`${base}/api/llm/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock 9router',
        kind: '9router',
        base_url: `http://127.0.0.1:${MOCK_LLM_PORT}/v1`,
        model: 'mock/fast-v1',
        role_tier: 'fast',
        api_key: 'sk-test-secret-9999',
        is_default: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const { provider } = await createRes.json();
    assert.ok(provider.id);

    // 2. Verify secret masking
    const listText = await (await fetch(`${base}/api/llm/providers`)).text();
    assert.equal(listText.includes('sk-test-secret-9999'), false, 'Plaintext API key leaked!');
    assert.ok(listText.includes('****9999'), 'Expected masked ****9999 marker');
    console.log('[PASS] 1. Provider CRUD & API key masking OK');

    // 3. Discover models for saved provider
    const discRes = await fetch(`${base}/api/llm/providers/${provider.id}/models`, { method: 'POST' });
    assert.equal(discRes.status, 200);
    const disc = await discRes.json();
    assert.equal(disc.ok, true);
    assert.deepEqual(disc.models, ['mock/fast-v1', 'mock/strong-v2']);
    console.log('[PASS] 2. Model discovery & DB cache OK:', disc.models.join(', '));

    // 4. Assign provider + strong model override to planner agent
    const patchRes = await fetch(`${base}/api/agents/planner`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_id: provider.id,
        model_override: 'mock/strong-v2',
      }),
    });
    assert.equal(patchRes.status, 200);
    const { agents } = await (await fetch(`${base}/api/agents`)).json();
    const planner = agents.find((a) => a.id === 'planner');
    assert.equal(planner.provider_id, provider.id);
    assert.equal(planner.model_override, 'mock/strong-v2');
    console.log('[PASS] 3. Per-agent provider & model selection persisted cleanly');

    // 5. Send live Chat message to planner and verify assistant reply + token telemetry
    const chatRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace_slug: 'example-reference',
        agent_id: 'planner',
        content: 'hello planner',
        sender: 'operator',
      }),
    });
    assert.equal(chatRes.status, 201);
    const chat = await chatRes.json();
    assert.equal(chat.reply.sender, 'agent');
    assert.ok(chat.reply.content.includes('mock/strong-v2'));
    assert.equal(chat.usage.input_tokens, 120);
    assert.equal(chat.usage.cached_tokens, 48);
    assert.equal(chat.usage.output_tokens, 24);

    const recJson = await (await fetch(`${base}/api/llm/recordings`)).json();
    assert.ok(recJson.recordings.length >= 1);
    assert.equal(recJson.recordings[0].model, 'mock/strong-v2');

    const usageJson = await (await fetch(`${base}/api/llm/usage?range=30d`)).json();
    assert.equal(usageJson.totalTokens, 192);
    assert.equal(usageJson.cachePct, 29); // 48 / (120 + 48) = 28.57% -> 29%
    console.log(`[PASS] 4. Live agent chat reply & token telemetry OK (total=${usageJson.totalTokens}, cache=${usageJson.cachePct}%)`);

    // 6. Test DELETE provider cleans agent reference
    const delRes = await fetch(`${base}/api/llm/providers/${provider.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const { agents: agentsAfter } = await (await fetch(`${base}/api/agents`)).json();
    const plannerAfter = agentsAfter.find((a) => a.id === 'planner');
    assert.equal(plannerAfter.provider_id, null);
    console.log('[PASS] 5. Provider delete & agent foreign reference cleanup OK');

    console.log('\nALL 5 LLM GATEWAY & AGENT SELECTION TESTS PASSED!');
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
  console.error('LLM TEST FAILED:', err);
  process.exit(1);
});
