import { dbAll, dbGet } from './db.mjs';
import { broadcast } from './events.mjs';
import {
  calculateCvss,
  createFinding,
  listFindings,
  runReportGate,
} from './findings.mjs';
import { invokeLlmChat } from './llm.mjs';
import { createOobToken, listOobHits } from './oob.mjs';
import { replayTraffic } from './proxy.mjs';
import { getToolCatalog, getToolRun, killToolRun, runTool } from './runner.mjs';
import { AUTOMATED_SCAN_TOOLS, checkScope } from './scope.mjs';
import { getWorkspace } from './workspace.mjs';

const MAX_TOOL_OUTPUT_CHARS = 8192;
const MAX_CALLS_PER_STEP = 4;

export const AGENT_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_workspace_info',
      description: 'Read target workspace metadata, PROJECT.md, scope.md, in-scope/out-of-scope rules, forbidden tools, and counts.',
      parameters: {
        type: 'object',
        properties: { slug: { type: 'string', description: 'Workspace slug (defaults to active workspace)' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_scope',
      description: 'Verify whether a URL/host and optional tool are allowed by the deny-wins Scope Guard.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          toolName: { type: 'string' },
          workspaceSlug: { type: 'string' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_assets',
      description: 'List discovered or scoped assets (domains, subdomains, endpoints) for a workspace.',
      parameters: {
        type: 'object',
        properties: {
          workspaceSlug: { type: 'string' },
          type: { type: 'string' },
          classification: { type: 'string' },
          q: { type: 'string' },
          limit: { type: 'integer' },
          offset: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_traffic',
      description: 'Search captured proxy traffic or inspect a specific traffic entry by id.',
      parameters: {
        type: 'object',
        properties: {
          workspaceSlug: { type: 'string' },
          id: { type: 'string', description: 'Optional traffic ID for full headers & body' },
          host: { type: 'string' },
          q: { type: 'string' },
          limit: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'replay_request',
      description: 'Replay a previously captured traffic request through the Scope Guard with optional overrides.',
      parameters: {
        type: 'object',
        properties: {
          trafficId: { type: 'string' },
          method: { type: 'string' },
          url: { type: 'string' },
          headers: { type: 'object' },
          body: { type: 'string' },
        },
        required: ['trafficId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_oob_token',
      description: 'Generate a unique local OOB callback URL token for blind SSRF/XSS/callback probing.',
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          workspaceSlug: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'poll_oob_hits',
      description: 'Poll recorded HTTP callback hits on the local OOB collector.',
      parameters: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          limit: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_tool',
      description: 'Execute an allowlisted security CLI tool (subfinder, httpx, curl, intake_gate, project_check, dupe_check, check_dupes, etc.) safely through Scope Guard.',
      parameters: {
        type: 'object',
        properties: {
          toolName: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          workspaceSlug: { type: 'string' },
          useProxy: { type: 'boolean' },
          appendLedger: { type: 'boolean' },
        },
        required: ['toolName', 'args'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_findings',
      description: 'List candidate and confirmed findings synced from targets/*/findings/*.md and SQLite.',
      parameters: {
        type: 'object',
        properties: {
          workspaceSlug: { type: 'string' },
          severity: { type: 'string' },
          state: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'record_finding',
      description: 'Record a candidate or verified finding with optional traffic/OOB evidence reference.',
      parameters: {
        type: 'object',
        properties: {
          workspaceSlug: { type: 'string' },
          title: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
          vulnClass: { type: 'string' },
          cwe: { type: 'string' },
          state: { type: 'string', enum: ['candidate', 'confirmed', 'reproduced', 'duplicate', 'false_positive'] },
          summary: { type: 'string' },
          cvssVector: { type: 'string' },
          evidenceKind: { type: 'string' },
          evidenceRef: { type: 'string' },
        },
        required: ['title', 'severity', 'summary'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculate_cvss',
      description: 'Compute verified CVSS 3.1 or 4.0 base score using bugbounty/tools/cvss_calc.py.',
      parameters: {
        type: 'object',
        properties: { vector: { type: 'string' } },
        required: ['vector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_report_gate',
      description: 'Run bugbounty/tools/report_gate.py pre-submit quality gate for a workspace.',
      parameters: {
        type: 'object',
        properties: { workspaceSlug: { type: 'string' } },
        required: ['workspaceSlug'],
      },
    },
  },
];

export function buildToolSystemInstructions() {
  const names = AGENT_TOOL_DEFINITIONS.map((t) => `${t.function.name}`).join(', ');
  return [
    'ANDTEC Tool Execution Capability:',
    `You have access to these safe, scope-enforced tools: ${names}.`,
    'If native tool calling is enabled by your model, call tools directly. If not, emit a fenced JSON block like:',
    '```andtec_tool\n{"tool": "get_workspace_info", "args": {"slug": "example-reference"}}\n```',
    'Never fabricate tool outputs, HTTP traffic, OOB hits, or CVSS scores; call the tool first and cite observed output.',
  ].join('\n');
}

function truncateText(str, maxChars = MAX_TOOL_OUTPUT_CHARS) {
  const s = typeof str === 'string' ? str : JSON.stringify(str);
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars)}\n...[truncated ${s.length - maxChars} chars]`;
}

export function extractToolCalls(llmResult) {
  if (Array.isArray(llmResult?.toolCalls) && llmResult.toolCalls.length > 0) {
    return { mode: 'native', calls: llmResult.toolCalls };
  }
  const text = String(llmResult?.content || '');
  const regex = /```(?:andtec_tool|tool_call)\s*\r?\n([\s\S]*?)```/gi;
  const calls = [];
  let idx = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1].trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const name = item?.tool || item?.name;
        if (!name) continue;
        calls.push({
          id: `txt_${Date.now()}_${++idx}`,
          name: String(name).trim(),
          args: item.args && typeof item.args === 'object' ? item.args : {},
        });
      }
    } catch {
      // ignore malformed fallback block
    }
  }
  return { mode: 'text', calls };
}

async function waitForToolRun(runId, timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const run = getToolRun(runId);
    if (!run) break;
    if (run.status !== 'running') {
      return {
        runId: run.id,
        status: run.status,
        exitCode: run.exit_code,
        output: truncateText(run.output || run.error_message || '', 6000),
      };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  killToolRun(runId);
  const run = getToolRun(runId);
  return {
    runId,
    status: 'timeout',
    exitCode: run?.exit_code ?? null,
    output: truncateText(run?.output || 'Tool execution timed out and was terminated.', 6000),
  };
}

export async function executeAgentTool(name, args = {}, ctx = {}) {
  const wsSlug = args.workspaceSlug || args.slug || ctx.workspaceSlug || null;

  switch (name) {
    case 'get_workspace_info': {
      if (!wsSlug) return { error: 'No workspace slug provided or active.' };
      const ws = getWorkspace(wsSlug);
      if (!ws) return { error: `Workspace "${wsSlug}" not found.` };
      return {
        slug: ws.slug,
        lane: ws.lane,
        mode: ws.mode,
        authorization: ws.authorization,
        lifecycle_status: ws.lifecycle_status,
        in_scope: ws.in_scope,
        out_of_scope: ws.out_of_scope,
        forbidden_tools: ws.forbidden_tools,
        no_automated_scans: Boolean(ws.no_automated_scans),
        counts: {
          ledger_rows: ws.ledger_rows,
          recon_files: ws.recon_files,
          poc_files: ws.poc_files,
          report_files: ws.report_files,
        },
        project_md: truncateText(ws.project_md || '', 1500),
        scope_md: truncateText(ws.scope_md || '', 2000),
      };
    }

    case 'check_scope': {
      const wsRow = wsSlug ? dbGet('SELECT * FROM workspaces WHERE slug = ?', wsSlug) : null;
      return checkScope(wsRow, args.target || '', args.toolName || null);
    }

    case 'list_assets': {
      const limit = Math.min(Math.max(1, Number(args.limit || 50)), 200);
      const offset = Math.max(0, Number(args.offset || 0));
      const clauses = [];
      const params = [];
      if (wsSlug) { clauses.push('workspace_slug = ?'); params.push(wsSlug); }
      if (args.type) { clauses.push('type = ?'); params.push(args.type); }
      if (args.classification) { clauses.push('classification = ?'); params.push(args.classification); }
      if (args.q) {
        const pat = `%${String(args.q).toLowerCase()}%`;
        clauses.push('(LOWER(value) LIKE ? OR LOWER(cname) LIKE ? OR LOWER(tech_json) LIKE ? OR LOWER(tags_json) LIKE ?)');
        params.push(pat, pat, pat, pat);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const total = Number(dbGet(`SELECT COUNT(*) AS count FROM assets ${where}`, ...params)?.count || 0);
      const assets = dbAll(
        `SELECT id, workspace_slug, type, value, source, status_code, tech_json, classification, cname, tags_json, notes, last_seen_at
         FROM assets ${where} ORDER BY last_seen_at DESC, id DESC LIMIT ? OFFSET ?`,
        ...params,
        limit,
        offset,
      );
      return { count: assets.length, total, limit, offset, assets };
    }

    case 'query_traffic': {
      if (args.id) {
        const row = dbGet('SELECT * FROM traffic_logs WHERE id = ?', String(args.id));
        if (!row) return { error: `Traffic ID "${args.id}" not found.` };
        return {
          ...row,
          req_body: truncateText(row.req_body || '', 2000),
          res_body: truncateText(row.res_body || '', 3000),
        };
      }
      const limit = Math.min(Number(args.limit || 25), 100);
      const preClauses = [];
      const preParams = [];
      if (wsSlug) { preClauses.push('workspace_slug = ?'); preParams.push(wsSlug); }
      if (args.host) { preClauses.push('LOWER(host) LIKE ?'); preParams.push(`%${String(args.host).toLowerCase()}%`); }
      const preWhere = preClauses.length ? `WHERE ${preClauses.join(' AND ')}` : '';

      let rows;
      if (args.q) {
        // Bound res_body scan to recent indexed window (15k rows) to avoid full-table 155MB NTFS scans
        const pat = `%${String(args.q).toLowerCase()}%`;
        rows = dbAll(
          `SELECT id, method, url, status_code, res_bytes, duration_ms, paused_flag, in_scope_flag, created_at
           FROM (
             SELECT id, method, url, path, res_body, status_code, res_bytes, duration_ms, paused_flag, in_scope_flag, created_at
             FROM traffic_logs ${preWhere}
             ORDER BY created_at DESC
             LIMIT 15000
           )
           WHERE LOWER(url) LIKE ? OR LOWER(path) LIKE ? OR LOWER(res_body) LIKE ?
           ORDER BY created_at DESC
           LIMIT ?`,
          ...preParams,
          pat,
          pat,
          pat,
          limit,
        );
      } else {
        rows = dbAll(
          `SELECT id, method, url, status_code, res_bytes, duration_ms, paused_flag, in_scope_flag, created_at
           FROM traffic_logs ${preWhere} ORDER BY created_at DESC LIMIT ?`,
          ...preParams,
          limit,
        );
      }
      return { count: rows.length, traffic: rows };
    }

    case 'replay_request': {
      try {
        const replayed = await replayTraffic(String(args.trafficId || ''), {
          method: args.method,
          url: args.url,
          headers: args.headers,
          body: args.body,
          workspace_slug: wsSlug,
        });
        return {
          id: replayed.id,
          method: replayed.method,
          url: replayed.url,
          status_code: replayed.status_code,
          res_bytes: replayed.res_bytes,
          res_body: truncateText(replayed.res_body || '', 3000),
        };
      } catch (err) {
        return { blocked: err.statusCode === 403, error: err.message };
      }
    }

    case 'create_oob_token': {
      return createOobToken({
        workspace_slug: wsSlug,
        task_id: ctx.taskId || null,
        label: args.label || 'agent-probe',
      });
    }

    case 'poll_oob_hits': {
      const hits = listOobHits(args.token || null, Math.min(Number(args.limit || 30), 100));
      return {
        count: hits.length,
        hits: hits.map((h) => ({ ...h, body: truncateText(h.body || '', 1500) })),
      };
    }

    case 'run_tool': {
      const toolName = String(args.toolName || '').trim();
      const catalog = getToolCatalog();
      const spec = catalog.find((t) => t.name === toolName);
      if (
        ctx.allowActiveTools === false &&
        (AUTOMATED_SCAN_TOOLS.has(toolName.toLowerCase()) || spec?.category === 'active_scan')
      ) {
        return {
          blocked: true,
          error: `Active scan tool "${toolName}" is disabled for this run; enable Allow Active Scanners or run manually.`,
        };
      }
      try {
        const run = runTool({
          toolName,
          args: Array.isArray(args.args) ? args.args : [],
          workspaceSlug: wsSlug,
          taskId: ctx.taskId || null,
          agentId: ctx.agentId || 'main-agent',
          useProxy: args.useProxy !== false,
          appendLedger: Boolean(args.appendLedger),
        });
        return await waitForToolRun(run.id, 45000);
      } catch (err) {
        return {
          blocked: err.statusCode === 403,
          error: err.message,
        };
      }
    }

    case 'list_findings': {
      const rows = listFindings({
        workspaceSlug: wsSlug,
        severity: args.severity || null,
        state: args.state || null,
      }).slice(0, 40);
      return {
        count: rows.length,
        findings: rows.map((f) => ({
          id: f.id,
          workspace_slug: f.workspace_slug,
          title: f.title,
          severity: f.severity,
          cvss_score: f.cvss_score,
          cwe: f.cwe,
          state: f.state,
          gate_status: f.gate_status,
        })),
      };
    }

    case 'record_finding': {
      return createFinding({
        workspace_slug: wsSlug || 'example-reference',
        task_id: ctx.taskId || null,
        title: args.title,
        severity: args.severity,
        vuln_class: args.vulnClass || '',
        cwe: args.cwe || '',
        state: args.state || 'candidate',
        summary: args.summary || '',
        cvss_vector: args.cvssVector || '',
        evidence_kind: args.evidenceKind || null,
        evidence_ref: args.evidenceRef || null,
      });
    }

    case 'calculate_cvss': {
      return await calculateCvss(args.vector);
    }

    case 'run_report_gate': {
      if (!wsSlug) return { error: 'workspaceSlug is required.' };
      return await runReportGate(wsSlug);
    }

    default:
      return { error: `Unknown tool "${name}".` };
  }
}

function summarizeResult(res) {
  if (!res || typeof res !== 'object') return String(res ?? '');
  if (res.blocked) return `Blocked: ${res.error}`;
  if (res.error) return `Error: ${res.error}`;
  if (res.runId) return `exit=${res.exitCode} (${res.status})`;
  if (res.base_score !== undefined || res.score !== undefined) {
    return `Score ${res.base_score ?? res.score} (${res.severity || ''})`;
  }
  if (res.token && res.callback_url) return `${res.token}`;
  if (typeof res.count === 'number') return `${res.count} item(s)`;
  if (typeof res.passed === 'boolean') return res.passed ? 'PASS' : 'FAIL';
  return 'OK';
}

export async function runAgentTurn({
  agentId = 'main-agent',
  workspaceSlug = null,
  taskId = null,
  providerId = null,
  model = null,
  messages = [],
  maxSteps = 6,
  tokenBudget = 120000,
  allowTools = true,
  allowActiveTools = true,
  shouldAbort = () => false,
  onStep = null,
} = {}) {
  const conv = messages.map((m) => ({ ...m }));
  if (allowTools) {
    const toolGuide = buildToolSystemInstructions();
    if (conv[0]?.role === 'system') {
      conv[0] = { ...conv[0], content: `${conv[0].content}\n\n${toolGuide}` };
    } else {
      conv.unshift({ role: 'system', content: toolGuide });
    }
  }

  const steps = [];
  const totalUsage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0 };
  let totalLatency = 0;
  let lastResult = null;
  let aborted = false;
  let budgetExceeded = false;

  for (let step = 0; step < maxSteps; step += 1) {
    const usedSoFar = totalUsage.input_tokens + totalUsage.cached_tokens + totalUsage.output_tokens;
    if (shouldAbort()) {
      aborted = true;
      break;
    }
    if (usedSoFar >= tokenBudget) {
      budgetExceeded = true;
      break;
    }

    const res = await invokeLlmChat({
      messages: conv,
      providerId,
      model,
      agentId,
      workspaceSlug,
      taskId,
      tools: allowTools ? AGENT_TOOL_DEFINITIONS : null,
    });
    lastResult = res;
    totalUsage.input_tokens += Number(res.usage?.input_tokens || 0);
    totalUsage.cached_tokens += Number(res.usage?.cached_tokens || 0);
    totalUsage.output_tokens += Number(res.usage?.output_tokens || 0);
    totalLatency += Number(res.latencyMs || 0);

    if (!allowTools) {
      return {
        content: res.content,
        steps,
        usage: totalUsage,
        model: res.model,
        provider: res.provider,
        latencyMs: totalLatency,
        recordingId: res.recordingId,
        budgetExceeded: false,
        aborted: false,
      };
    }

    const { mode, calls } = extractToolCalls(res);
    if (calls.length === 0) {
      return {
        content: res.content,
        steps,
        usage: totalUsage,
        model: res.model,
        provider: res.provider,
        latencyMs: totalLatency,
        recordingId: res.recordingId,
        budgetExceeded: false,
        aborted: false,
      };
    }

    if (mode === 'native' && res.rawAssistantMessage) {
      conv.push({
        role: 'assistant',
        content: res.rawAssistantMessage.content ?? null,
        tool_calls: res.rawAssistantMessage.tool_calls,
      });
    } else {
      conv.push({ role: 'assistant', content: res.content });
    }

    for (const call of calls.slice(0, MAX_CALLS_PER_STEP)) {
      if (shouldAbort()) {
        aborted = true;
        break;
      }
      const stepStart = Date.now();
      const runningEvt = {
        status: 'running',
        agentId,
        workspaceSlug,
        tool: call.name,
        args: call.args,
        ts: new Date().toISOString(),
      };
      broadcast('agent_step', runningEvt);
      onStep?.(runningEvt);

      let resultObj;
      let status = 'done';
      try {
        resultObj = await executeAgentTool(call.name, call.args || {}, {
          workspaceSlug,
          agentId,
          taskId,
          allowActiveTools,
        });
        if (resultObj?.blocked) status = 'blocked';
        else if (resultObj?.error) status = 'error';
      } catch (err) {
        status = 'error';
        resultObj = { error: err.message };
      }

      const serialized = truncateText(JSON.stringify(resultObj, null, 2), MAX_TOOL_OUTPUT_CHARS);
      const stepEntry = {
        id: call.id,
        tool: call.name,
        args: call.args,
        status,
        ok: status === 'done',
        summary: summarizeResult(resultObj),
        resultPreview: serialized.slice(0, 1500),
        durationMs: Date.now() - stepStart,
      };
      steps.push(stepEntry);

      const doneEvt = {
        ...stepEntry,
        agentId,
        workspaceSlug,
        ts: new Date().toISOString(),
      };
      broadcast('agent_step', doneEvt);
      onStep?.(doneEvt);

      if (mode === 'native') {
        conv.push({
          role: 'tool',
          tool_call_id: call.id,
          content: serialized,
        });
      } else {
        conv.push({
          role: 'user',
          content: `[TOOL_RESULT ${call.name}]\n${serialized}\nUse these tool results to continue or provide your final answer.`,
        });
      }
    }
  }

  if (!aborted && !budgetExceeded && steps.length > 0 && lastResult) {
    conv.push({
      role: 'user',
      content: 'Provide a concise final summary based only on the observed tool results above.',
    });
    const finalRes = await invokeLlmChat({
      messages: conv,
      providerId,
      model,
      agentId,
      workspaceSlug,
      taskId,
      tools: null,
    });
    lastResult = finalRes;
    totalUsage.input_tokens += Number(finalRes.usage?.input_tokens || 0);
    totalUsage.cached_tokens += Number(finalRes.usage?.cached_tokens || 0);
    totalUsage.output_tokens += Number(finalRes.usage?.output_tokens || 0);
    totalLatency += Number(finalRes.latencyMs || 0);
  }

  return {
    content: lastResult?.content || (aborted ? 'Agent run aborted.' : budgetExceeded ? 'Stopped at token budget limit.' : 'Done.'),
    steps,
    usage: totalUsage,
    model: lastResult?.model || model || '',
    provider: lastResult?.provider || null,
    latencyMs: totalLatency,
    recordingId: lastResult?.recordingId || null,
    budgetExceeded,
    aborted,
  };
}
