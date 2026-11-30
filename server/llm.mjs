import crypto from 'node:crypto';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';

const PUBLIC_COLS =
  'id, name, kind, base_url, model, api_key_masked, is_default, role_tier, enabled, models_cache_json, created_at';

const ANTHROPIC_FALLBACK_MODELS = ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'];
const GEMINI_FALLBACK_MODELS = ['gemini-2.5-pro', 'gemini-2.5-flash'];

function maskApiKey(rawKey) {
  const raw = String(rawKey || '').trim();
  if (!raw) return '';
  return raw.length <= 6 ? '****' : `****${raw.slice(-4)}`;
}

function safeJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatPublicProvider(row) {
  if (!row) return null;
  const { models_cache_json, ...rest } = row;
  return {
    ...rest,
    models: safeJsonArray(models_cache_json),
  };
}

function normalizeBaseUrl(rawUrl, fallback = '') {
  const u = String(rawUrl || fallback || '').trim();
  return u.replace(/\/+$/, '');
}

export function listProviders() {
  return dbAll(`SELECT ${PUBLIC_COLS} FROM llm_providers ORDER BY is_default DESC, created_at DESC`).map(
    formatPublicProvider,
  );
}

export function getProviderPublic(id) {
  return formatPublicProvider(dbGet(`SELECT ${PUBLIC_COLS} FROM llm_providers WHERE id = ?`, id));
}

function getProviderInternal(id) {
  return dbGet('SELECT * FROM llm_providers WHERE id = ?', id) || null;
}

export function createProvider(body = {}) {
  const id = `llm_${crypto.randomBytes(4).toString('hex')}`;
  const rawKey = String(body.api_key || '');
  const masked = maskApiKey(rawKey);
  const enabled = body.enabled === false ? 0 : 1;
  const existingCount = Number(dbGet('SELECT COUNT(*) AS count FROM llm_providers WHERE enabled = 1')?.count || 0);
  const isDefault = body.is_default || (enabled === 1 && existingCount === 0) ? 1 : 0;

  if (isDefault === 1) {
    dbRun('UPDATE llm_providers SET is_default = 0');
  }

  dbRun(
    `INSERT INTO llm_providers
      (id, name, kind, base_url, model, api_key_masked, api_key_secret, is_default, role_tier, enabled, models_cache_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    String(body.name || 'Custom Provider').trim(),
    body.kind || 'openai-compatible',
    normalizeBaseUrl(body.base_url),
    String(body.model || '').trim(),
    masked,
    rawKey,
    isDefault,
    body.role_tier || 'fast',
    enabled,
    JSON.stringify(Array.isArray(body.models) ? body.models : []),
    new Date().toISOString(),
  );

  return getProviderPublic(id);
}

export function updateProvider(id, patch = {}) {
  const existing = getProviderInternal(id);
  if (!existing) return null;

  if (patch.is_default === true || patch.is_default === 1) {
    dbRun('UPDATE llm_providers SET is_default = 0 WHERE id != ?', id);
  }

  const nextKey = typeof patch.api_key === 'string' && patch.api_key.length > 0
    ? patch.api_key
    : existing.api_key_secret;
  const nextMasked = typeof patch.api_key === 'string' && patch.api_key.length > 0
    ? maskApiKey(patch.api_key)
    : existing.api_key_masked;

  dbRun(
    `UPDATE llm_providers
     SET name = ?, kind = ?, base_url = ?, model = ?, api_key_masked = ?, api_key_secret = ?,
         is_default = ?, role_tier = ?, enabled = ?
     WHERE id = ?`,
    patch.name !== undefined ? String(patch.name).trim() : existing.name,
    patch.kind ?? existing.kind,
    patch.base_url !== undefined ? normalizeBaseUrl(patch.base_url) : existing.base_url,
    patch.model !== undefined ? String(patch.model).trim() : existing.model,
    nextMasked,
    nextKey,
    patch.is_default !== undefined ? (patch.is_default ? 1 : 0) : existing.is_default,
    patch.role_tier ?? existing.role_tier,
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled,
    id,
  );

  return getProviderPublic(id);
}

export function deleteProvider(id) {
  const existing = getProviderInternal(id);
  if (!existing) return false;
  dbRun('UPDATE agents SET provider_id = NULL WHERE provider_id = ?', id);
  dbRun('DELETE FROM llm_providers WHERE id = ?', id);
  if (existing.is_default === 1) {
    const fallback = dbGet('SELECT id FROM llm_providers WHERE enabled = 1 ORDER BY created_at DESC LIMIT 1');
    if (fallback) {
      dbRun('UPDATE llm_providers SET is_default = 1 WHERE id = ?', fallback.id);
    }
  }
  return true;
}

export function resolveProviderAndModel({ providerId = null, modelOverride = null, agentRow = null } = {}) {
  let provider = null;
  if (providerId) {
    provider = getProviderInternal(providerId);
  }
  if (!provider && agentRow?.provider_id) {
    provider = dbGet('SELECT * FROM llm_providers WHERE id = ? AND enabled = 1', agentRow.provider_id) || null;
  }
  if (!provider) {
    provider = dbGet('SELECT * FROM llm_providers WHERE enabled = 1 AND is_default = 1 ORDER BY created_at DESC LIMIT 1') || null;
  }
  if (!provider && agentRow?.model_tier) {
    provider =
      dbGet(
        "SELECT * FROM llm_providers WHERE enabled = 1 AND role_tier = ? ORDER BY (CASE WHEN api_key_secret != '' THEN 0 ELSE 1 END), created_at DESC LIMIT 1",
        agentRow.model_tier,
      ) || null;
  }
  if (!provider) {
    provider =
      dbGet(
        "SELECT * FROM llm_providers WHERE enabled = 1 AND api_key_secret != '' ORDER BY created_at DESC LIMIT 1",
      ) ||
      dbGet('SELECT * FROM llm_providers WHERE enabled = 1 ORDER BY created_at DESC LIMIT 1') ||
      null;
  }

  const resolvedModel = String(modelOverride || agentRow?.model_override || provider?.model || '').trim();
  return { provider, model: resolvedModel };
}

export async function fetchProviderModels(input = {}) {
  let providerRow = null;
  if (input.providerId) {
    providerRow = getProviderInternal(input.providerId);
    if (!providerRow) {
      return { ok: false, models: [], error: `Provider "${input.providerId}" not found.`, sourceUrl: '' };
    }
  }

  const kind = input.kind || providerRow?.kind || 'openai-compatible';
  const baseUrl = normalizeBaseUrl(
    input.base_url !== undefined ? input.base_url : providerRow?.base_url,
    kind === 'anthropic'
      ? 'https://api.anthropic.com/v1'
      : kind === 'gemini'
      ? 'https://generativelanguage.googleapis.com/v1beta'
      : kind === 'ollama'
      ? 'http://127.0.0.1:11434/v1'
      : 'http://127.0.0.1:20128/v1',
  );
  const apiKey = typeof input.api_key === 'string' && input.api_key.length > 0
    ? input.api_key
    : providerRow?.api_key_secret || '';

  const saveModels = (models) => {
    const clean = [...new Set(models.filter(Boolean).map((m) => String(m).trim()))].sort((a, b) =>
      a.localeCompare(b),
    );
    if (providerRow?.id) {
      dbRun('UPDATE llm_providers SET models_cache_json = ? WHERE id = ?', JSON.stringify(clean), providerRow.id);
    }
    return clean;
  };

  try {
    if (kind === 'anthropic') {
      const url = `${baseUrl}/models`;
      const res = await fetch(url, {
        headers: {
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
          'anthropic-version': '2023-06-01',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = (data.data || []).map((m) => m.id || m.name);
        if (parsed.length > 0) {
          return { ok: true, models: saveModels(parsed), error: null, sourceUrl: url };
        }
      }
      return {
        ok: true,
        models: saveModels(ANTHROPIC_FALLBACK_MODELS),
        error: null,
        sourceUrl: `${url} (fallback catalog)`,
      };
    }

    if (kind === 'gemini') {
      const url = apiKey ? `${baseUrl}/models?key=${encodeURIComponent(apiKey)}` : `${baseUrl}/models`;
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const data = await res.json();
        const parsed = (data.models || []).map((m) => String(m.name || '').replace(/^models\//, ''));
        if (parsed.length > 0) {
          return { ok: true, models: saveModels(parsed), error: null, sourceUrl: `${baseUrl}/models` };
        }
      }
      return {
        ok: true,
        models: saveModels(GEMINI_FALLBACK_MODELS),
        error: null,
        sourceUrl: `${baseUrl}/models (fallback catalog)`,
      };
    }

    if (kind === 'ollama') {
      const origin = baseUrl.replace(/\/v1$/i, '');
      const tagsUrl = `${origin}/api/tags`;
      try {
        const tagsRes = await fetch(tagsUrl, { signal: AbortSignal.timeout(15000) });
        if (tagsRes.ok) {
          const data = await tagsRes.json();
          const parsed = (data.models || []).map((m) => m.name || m.model);
          if (parsed.length > 0) {
            return { ok: true, models: saveModels(parsed), error: null, sourceUrl: tagsUrl };
          }
        }
      } catch {
        // fall back to OpenAI-compatible /models below
      }
    }

    const modelsUrl = baseUrl.endsWith('/models') ? baseUrl : `${baseUrl}/models`;
    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetch(modelsUrl, {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }

    if (!res.ok) {
      const msg = json?.error?.message || json?.error || text.slice(0, 200) || `HTTP ${res.status}`;
      return { ok: false, models: [], error: `HTTP ${res.status}: ${msg}`, sourceUrl: modelsUrl };
    }

    const list = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
      ? json.models
      : Array.isArray(json)
      ? json
      : [];
    const extracted = list.map((item) => (typeof item === 'string' ? item : item?.id || item?.name || item?.model));
    return {
      ok: true,
      models: saveModels(extracted),
      error: null,
      sourceUrl: modelsUrl,
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err.message || 'Failed to fetch models',
      sourceUrl: baseUrl,
    };
  }
}

export function getLlmUsageSummary(range = '30d') {
  const days = range === '7d' ? 7 : range === '3m' ? 90 : range === '1y' ? 365 : 30;
  const since = new Date(Date.now() - days * 86400 * 1000).toISOString();

  const totals = dbGet(
    `SELECT COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COUNT(DISTINCT COALESCE(task_id, id)) AS task_count,
            COUNT(*) AS call_count
     FROM llm_recordings
     WHERE created_at >= ?`,
    since,
  );

  const input = Number(totals?.input_tokens || 0);
  const cached = Number(totals?.cached_tokens || 0);
  const output = Number(totals?.output_tokens || 0);
  const totalTokens = input + cached + output;
  const cachePct = input + cached > 0 ? Math.round((cached / (input + cached)) * 100) : 0;

  const series = dbAll(
    `SELECT substr(created_at, 1, 10) AS day,
            SUM(input_tokens + cached_tokens + output_tokens) AS total_tokens,
            SUM(cached_tokens) AS cached_tokens
     FROM llm_recordings
     WHERE created_at >= ?
     GROUP BY day
     ORDER BY day ASC`,
    since,
  );

  return {
    range,
    totalTokens,
    inputTokens: input,
    cachedTokens: cached,
    outputTokens: output,
    cachePct,
    taskCount: Number(totals?.task_count || 0),
    callCount: Number(totals?.call_count || 0),
    series,
  };
}

function recordLlmCall({
  workspaceSlug = null,
  taskId = null,
  agentId = null,
  providerId = null,
  model = '',
  inputTokens = 0,
  cachedTokens = 0,
  outputTokens = 0,
  latencyMs = 0,
  promptMessages = [],
  responsePayload = {},
  status = 'ok',
}) {
  const recId = `rec_${crypto.randomBytes(5).toString('hex')}`;
  dbRun(
    `INSERT INTO llm_recordings
      (id, workspace_slug, task_id, agent_id, provider_id, model, input_tokens, cached_tokens, output_tokens,
       latency_ms, cost_usd, prompt_json, response_json, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    recId,
    workspaceSlug,
    taskId,
    agentId,
    providerId,
    model,
    Number(inputTokens || 0),
    Number(cachedTokens || 0),
    Number(outputTokens || 0),
    Number(latencyMs || 0),
    JSON.stringify(promptMessages),
    JSON.stringify(responsePayload),
    status,
    new Date().toISOString(),
  );
  broadcast('llm_usage', getLlmUsageSummary('30d'));
  return recId;
}

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join('\n');
  }
  return String(content ?? '');
}

function normalizeOpenAiToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls
    .map((tc, idx) => {
      const name = tc?.function?.name || tc?.name || '';
      const rawArgs = tc?.function?.arguments ?? tc?.arguments ?? '{}';
      let args = {};
      if (typeof rawArgs === 'string') {
        try {
          args = JSON.parse(rawArgs || '{}');
        } catch {
          args = {};
        }
      } else if (rawArgs && typeof rawArgs === 'object') {
        args = rawArgs;
      }
      return {
        id: tc?.id || `call_${idx}_${Date.now()}`,
        name: String(name).trim(),
        args,
        rawArguments: typeof rawArgs === 'string' ? rawArgs : JSON.stringify(args),
      };
    })
    .filter((c) => Boolean(c.name));
}

function flattenMessagesForTextApi(messages) {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'user', content: `[TOOL_RESULT ${m.tool_call_id || ''}]\n${m.content || ''}` };
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && !m.content) {
      return {
        role: 'assistant',
        content: m.tool_calls.map((t) => `${t.function?.name}(${t.function?.arguments || '{}'})`).join('\n'),
      };
    }
    return { role: m.role, content: String(m.content || '') };
  });
}

export async function invokeLlmChat({
  messages = [],
  providerId = null,
  model = null,
  agentId = null,
  workspaceSlug = null,
  taskId = null,
  maxTokens = 1400,
  temperature = 0.2,
  tools = null,
  nativeTools = true,
} = {}) {
  const agentRow = agentId ? dbGet('SELECT * FROM agents WHERE id = ?', agentId) : null;
  const resolved = resolveProviderAndModel({
    providerId,
    modelOverride: model,
    agentRow,
  });

  if (!resolved.provider) {
    const err = new Error('No enabled LLM provider configured. Add one in System -> LLM Providers.');
    err.statusCode = 400;
    throw err;
  }
  if (!resolved.model) {
    const err = new Error(`No model selected for provider "${resolved.provider.name}" or agent "${agentId || 'default'}".`);
    err.statusCode = 400;
    throw err;
  }

  const provider = resolved.provider;
  const targetModel = resolved.model;
  const kind = provider.kind || 'openai-compatible';
  const baseUrl = normalizeBaseUrl(
    provider.base_url,
    kind === 'anthropic'
      ? 'https://api.anthropic.com/v1'
      : kind === 'gemini'
      ? 'https://generativelanguage.googleapis.com/v1beta'
      : kind === 'ollama'
      ? 'http://127.0.0.1:11434/v1'
      : 'http://127.0.0.1:20128/v1',
  );
  const apiKey = provider.api_key_secret || '';
  const started = Date.now();

  try {
    let url = '';
    let headers = { 'Content-Type': 'application/json' };
    let payload = {};
    const isOpenAiMode = !(kind === 'anthropic' || kind === 'gemini' || (kind === 'ollama' && !baseUrl.endsWith('/v1')));
    const flatMessages = isOpenAiMode ? messages : flattenMessagesForTextApi(messages);

    if (kind === 'anthropic') {
      url = `${baseUrl}/messages`;
      if (apiKey) headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
      const systemMsgs = flatMessages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const nonSystem = flatMessages.filter((m) => m.role !== 'system');
      payload = {
        model: targetModel,
        max_tokens: maxTokens,
        temperature,
        ...(systemMsgs ? { system: systemMsgs } : {}),
        messages: nonSystem,
      };
    } else if (kind === 'gemini') {
      url = apiKey
        ? `${baseUrl}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`
        : `${baseUrl}/models/${encodeURIComponent(targetModel)}:generateContent`;
      const systemMsgs = flatMessages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const contents = flatMessages
        .filter((m) => m.role !== 'system')
        .map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(m.content || '') }],
        }));
      payload = {
        ...(systemMsgs ? { systemInstruction: { parts: [{ text: systemMsgs }] } } : {}),
        contents,
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      };
    } else if (kind === 'ollama' && !baseUrl.endsWith('/v1')) {
      url = `${baseUrl}/api/chat`;
      payload = { model: targetModel, messages: flatMessages, stream: false };
    } else {
      url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      payload = {
        model: targetModel,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
      };
      if (Array.isArray(tools) && tools.length > 0 && nativeTools) {
        payload.tools = tools;
        payload.tool_choice = 'auto';
      }
    }

    let res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000),
    });

    let rawText = await res.text();
    let json = {};
    try {
      json = rawText ? JSON.parse(rawText) : {};
    } catch {
      json = { raw: rawText };
    }

    // Retry once without native tools if an upstream OpenAI-compatible bridge rejects tool schemas
    if (
      isOpenAiMode &&
      payload.tools &&
      (res.status === 400 || res.status === 422) &&
      /tool|function|unsupported|not supported/i.test(rawText)
    ) {
      const retryPayload = { ...payload };
      delete retryPayload.tools;
      delete retryPayload.tool_choice;
      retryPayload.messages = flattenMessagesForTextApi(messages);
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(retryPayload),
        signal: AbortSignal.timeout(120000),
      });
      rawText = await res.text();
      try {
        json = rawText ? JSON.parse(rawText) : {};
      } catch {
        json = { raw: rawText };
      }
    }

    const latencyMs = Date.now() - started;

    if (!res.ok) {
      const errDetail =
        json?.error?.message ||
        (typeof json?.error === 'string' ? json.error : '') ||
        rawText.slice(0, 300) ||
        `HTTP ${res.status}`;
      recordLlmCall({
        workspaceSlug,
        taskId,
        agentId,
        providerId: provider.id,
        model: targetModel,
        latencyMs,
        promptMessages: messages,
        responsePayload: { status: res.status, error: errDetail, body: json },
        status: 'error',
      });
      const err = new Error(`Upstream ${provider.name} (${res.status}): ${errDetail}`);
      err.statusCode = 502;
      throw err;
    }

    let content = '';
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    let toolCalls = [];
    let rawAssistantMessage = null;

    if (kind === 'anthropic') {
      content = extractTextContent(json.content);
      inputTokens = json?.usage?.input_tokens ?? 0;
      cachedTokens = json?.usage?.cache_read_input_tokens ?? 0;
      outputTokens = json?.usage?.output_tokens ?? 0;
    } else if (kind === 'gemini') {
      content = (json?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('\n');
      inputTokens = json?.usageMetadata?.promptTokenCount ?? 0;
      cachedTokens = json?.usageMetadata?.cachedContentTokenCount ?? 0;
      outputTokens = json?.usageMetadata?.candidatesTokenCount ?? 0;
    } else if (kind === 'ollama' && !baseUrl.endsWith('/v1')) {
      content = json?.message?.content || '';
      inputTokens = json?.prompt_eval_count ?? 0;
      outputTokens = json?.eval_count ?? 0;
    } else {
      rawAssistantMessage = json?.choices?.[0]?.message || null;
      content = extractTextContent(rawAssistantMessage?.content ?? json?.choices?.[0]?.text ?? '');
      toolCalls = normalizeOpenAiToolCalls(rawAssistantMessage?.tool_calls);
      const u = json?.usage || {};
      inputTokens = u.prompt_tokens ?? u.input_tokens ?? 0;
      cachedTokens = u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? 0;
      outputTokens = u.completion_tokens ?? u.output_tokens ?? 0;
    }

    const recordingId = recordLlmCall({
      workspaceSlug,
      taskId,
      agentId,
      providerId: provider.id,
      model: targetModel,
      inputTokens,
      cachedTokens,
      outputTokens,
      latencyMs,
      promptMessages: messages,
      responsePayload: json,
      status: 'ok',
    });

    return {
      content: content.trim(),
      toolCalls,
      rawAssistantMessage,
      model: targetModel,
      provider: { id: provider.id, name: provider.name, kind: provider.kind },
      usage: { input_tokens: inputTokens, cached_tokens: cachedTokens, output_tokens: outputTokens },
      latencyMs,
      recordingId,
    };
  } catch (err) {
    if (!err.statusCode) {
      const latencyMs = Date.now() - started;
      recordLlmCall({
        workspaceSlug,
        taskId,
        agentId,
        providerId: provider.id,
        model: targetModel,
        latencyMs,
        promptMessages: messages,
        responsePayload: { error: err.message },
        status: 'error',
      });
    }
    throw err;
  }
}

export async function testProviderConnection(id, { probeChat = false, model = null } = {}) {
  const started = Date.now();
  const discovery = await fetchProviderModels({ providerId: id });
  const provider = getProviderPublic(id);
  if (!discovery.ok) {
    return {
      ok: false,
      provider,
      modelsCount: 0,
      models: [],
      latencyMs: Date.now() - started,
      error: discovery.error,
    };
  }

  let sampleReply = null;
  let chatError = null;
  if (probeChat) {
    const targetModel = model || provider?.model || discovery.models[0];
    if (targetModel) {
      try {
        const res = await invokeLlmChat({
          providerId: id,
          model: targetModel,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          maxTokens: 16,
          temperature: 0,
        });
        sampleReply = res.content;
      } catch (err) {
        chatError = err.message;
      }
    }
  }

  return {
    ok: !chatError,
    provider: getProviderPublic(id),
    modelsCount: discovery.models.length,
    models: discovery.models,
    latencyMs: Date.now() - started,
    sampleReply,
    error: chatError,
  };
}
