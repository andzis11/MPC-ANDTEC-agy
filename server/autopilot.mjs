import crypto from 'node:crypto';
import { runAgentTurn } from './agent-loop.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { extractAssetsFromTraffic } from './proxy.mjs';

let loopTimer = null;
let currentRunId = null;
let abortRequested = false;

function listAgentsFormatted() {
  return dbAll('SELECT * FROM agents ORDER BY is_builtin DESC, name ASC').map((a) => ({
    ...a,
    tools: JSON.parse(a.tools_json || '[]'),
    skills: JSON.parse(a.skills_json || '[]'),
  }));
}

function setAgentStates(activeIds = [], status = 'idle', progressMap = {}) {
  try {
    const now = new Date().toISOString();
    dbRun("UPDATE agents SET status = 'idle', updated_at = ?", now);
    for (const id of activeIds) {
      if (progressMap[id] !== undefined) {
        dbRun('UPDATE agents SET status = ?, progress_pct = ?, updated_at = ? WHERE id = ?', status, progressMap[id], now, id);
      } else {
        dbRun('UPDATE agents SET status = ?, updated_at = ? WHERE id = ?', status, now, id);
      }
    }
    broadcast('agents_updated', listAgentsFormatted());
  } catch {
    // ignore if DB closed during shutdown
  }
}

function safeParseJson(raw, fallback) {
  try {
    return JSON.parse(raw || '');
  } catch {
    return fallback;
  }
}

export function getAutopilotStatus() {
  const latest = currentRunId
    ? dbGet('SELECT * FROM autopilot_runs WHERE id = ?', currentRunId)
    : dbGet('SELECT * FROM autopilot_runs ORDER BY started_at DESC LIMIT 1');

  const runsRow = dbGet('SELECT COUNT(*) AS count FROM autopilot_runs');
  const endpointsRow = dbGet("SELECT COUNT(*) AS count FROM assets WHERE type = 'endpoint'");
  const hasProvidersRow = dbGet('SELECT COUNT(*) AS count FROM llm_providers WHERE enabled = 1');

  const sparkline = dbAll(
    `SELECT substr(created_at, 1, 16) AS bucket,
            COUNT(*) AS reqs,
            SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS alerts
     FROM traffic_logs
     GROUP BY bucket
     ORDER BY bucket DESC
     LIMIT 12`,
  ).reverse();

  const trace = safeParseJson(latest?.trace_json, []);
  const formattedRun = latest
    ? {
        ...latest,
        trace: Array.isArray(trace) ? trace : [],
      }
    : null;

  return {
    active: Boolean(latest && latest.status === 'active'),
    status: latest?.status || 'idle',
    currentStage: latest?.current_stage || 'idle',
    tokenBudget: Number(latest?.token_budget || 150000),
    tokensUsed: Number(latest?.tokens_used || 0),
    currentRun: formattedRun,
    trace: Array.isArray(trace) ? trace : [],
    totalRuns: Number(runsRow?.count || 0),
    endpointsDiscovered: Number(endpointsRow?.count || 0),
    llmConfigured: Number(hasProvidersRow?.count || 0) > 0,
    modeNote: Number(hasProvidersRow?.count || 0) > 0
      ? 'Autonomous Swarm Loop (Decomposer → Planner → Executor → Validator)'
      : 'Passive/MCP monitor mode (configure an LLM Provider to enable autonomous reasoning)',
    sparkline,
  };
}

function appendTrace(runId, entry) {
  try {
    const run = dbGet('SELECT trace_json FROM autopilot_runs WHERE id = ?', runId);
    if (!run) return;
    const prev = safeParseJson(run.trace_json, []);
    const next = [...(Array.isArray(prev) ? prev : []), { ...entry, ts: new Date().toISOString() }].slice(-100);
    dbRun('UPDATE autopilot_runs SET trace_json = ? WHERE id = ?', JSON.stringify(next), runId);
    broadcast('autopilot_trace', { runId, entry: next[next.length - 1], trace: next });
  } catch {
    // ignore if shutdown
  }
}

function updateRunMetrics(runId, { stage, iteration, tokensDelta = 0, workspaceSlug = null }) {
  try {
    const ext = extractAssetsFromTraffic(workspaceSlug || null);
    const fCount = workspaceSlug
      ? dbGet("SELECT COUNT(*) AS c FROM findings WHERE workspace_slug = ? AND state IN ('confirmed','reproduced')", workspaceSlug)?.c || 0
      : dbGet("SELECT COUNT(*) AS c FROM findings WHERE state IN ('confirmed','reproduced')")?.c || 0;
    const current = dbGet('SELECT tokens_used FROM autopilot_runs WHERE id = ?', runId);
    const nextTokens = Number(current?.tokens_used || 0) + Number(tokensDelta || 0);
    dbRun(
      `UPDATE autopilot_runs
       SET current_stage = COALESCE(?, current_stage),
           iteration = COALESCE(?, iteration),
           tokens_used = ?,
           endpoints_discovered = ?,
           findings_count = ?
       WHERE id = ?`,
      stage ?? null,
      iteration ?? null,
      nextTokens,
      ext.total,
      fCount,
      runId,
    );
    broadcast('autopilot', getAutopilotStatus());
    return nextTokens;
  } catch {
    return 0;
  }
}

function shouldStop(runId, tokenBudget) {
  if (abortRequested || currentRunId !== runId) return true;
  try {
    const row = dbGet('SELECT status, tokens_used FROM autopilot_runs WHERE id = ?', runId);
    if (!row || row.status !== 'active') return true;
    if (Number(row.tokens_used || 0) >= tokenBudget) return true;
    return false;
  } catch {
    return true;
  }
}

function createDecomposedTasks(workspaceSlug, decomposerText) {
  const lines = String(decomposerText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^([-*]|\d+\.)\s+/.test(l))
    .map((l) => l.replace(/^([-*]|\d+\.)\s+/, '').replace(/\*\*/g, '').trim())
    .filter((l) => l.length > 6)
    .slice(0, 4);

  const items = lines.length > 0 ? lines : ['Map target scope and verify passive/captured surface'];
  const now = new Date().toISOString();
  for (const title of items) {
    const id = `tsk_${crypto.randomBytes(5).toString('hex')}`;
    dbRun(
      `INSERT INTO tasks (id, workspace_slug, title, goal, status, mode, token_budget, tokens_used, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'queued', 'autopilot', 50000, 0, ?, ?)`,
      id,
      workspaceSlug || 'example-reference',
      title.slice(0, 120),
      'Created by Autopilot Goal Decomposer',
      now,
      now,
    );
  }
  broadcast('tasks_updated', { workspaceSlug, created: items.length });
}

async function runAutonomousSwarm(runId, { workspaceSlug, goal, tokenBudget, maxIterations, allowActiveTools }) {
  const wsLabel = workspaceSlug || 'none';
  const effectiveGoal = goal || 'Map authorized attack surface, inspect captured traffic and assets, and identify testable security hypotheses within scope.';

  const runStage = async ({ stage, agentId, prompt, maxSteps }) => {
    if (shouldStop(runId, tokenBudget)) return null;
    const row = dbGet('SELECT tokens_used FROM autopilot_runs WHERE id = ?', runId);
    const remaining = Math.max(1000, tokenBudget - Number(row?.tokens_used || 0));

    setAgentStates([agentId], 'active');
    updateRunMetrics(runId, { stage, workspaceSlug });
    appendTrace(runId, { stage, agentId, status: 'started', summary: `Starting ${stage}` });

    const res = await runAgentTurn({
      agentId,
      workspaceSlug,
      messages: [
        {
          role: 'system',
          content: `You are ${agentId} in an autonomous ANDTEC Swarm loop on workspace "${wsLabel}". Always respect deny-wins Scope Guard rules.`,
        },
        { role: 'user', content: prompt },
      ],
      maxSteps,
      tokenBudget: remaining,
      allowTools: true,
      allowActiveTools,
      shouldAbort: () => shouldStop(runId, tokenBudget),
      onStep: (stepEvt) => {
        if (stepEvt.status !== 'running') {
          appendTrace(runId, {
            stage,
            agentId,
            tool: stepEvt.tool,
            status: stepEvt.status,
            summary: stepEvt.summary || stepEvt.tool,
          });
        }
      },
    });

    const stepTokens =
      Number(res.usage?.input_tokens || 0) +
      Number(res.usage?.cached_tokens || 0) +
      Number(res.usage?.output_tokens || 0);
    updateRunMetrics(runId, { stage, tokensDelta: stepTokens, workspaceSlug });
    appendTrace(runId, {
      stage,
      agentId,
      status: res.budgetExceeded ? 'budget_limit' : 'completed',
      summary: (res.content || '').slice(0, 280),
      tokens: stepTokens,
    });
    return res;
  };

  try {
    // Stage 1: Goal Decomposer
    const decomp = await runStage({
      stage: 'goal-decomposer',
      agentId: 'goal-decomposer',
      maxSteps: 3,
      prompt: `Objective: ${effectiveGoal}\nUse get_workspace_info and list_assets/list_findings for "${wsLabel}", then list 2-4 concrete, in-scope bullet tasks.`,
    });
    if (!decomp || shouldStop(runId, tokenBudget)) return;
    createDecomposedTasks(workspaceSlug, decomp.content);

    let lastOutcome = decomp.content;
    for (let iter = 1; iter <= maxIterations; iter += 1) {
      if (shouldStop(runId, tokenBudget)) break;
      updateRunMetrics(runId, { stage: 'planner', iteration: iter, workspaceSlug });

      // Stage 2: Planner
      const planRes = await runStage({
        stage: 'planner',
        agentId: 'planner',
        maxSteps: 2,
        prompt: `Iteration ${iter}/${maxIterations}. Objective: ${effectiveGoal}\nPrevious summary:\n${lastOutcome}\nInspect current traffic/assets/findings and choose ONE concrete next in-scope investigation step for Main Agent. If sufficient evidence was gathered or scope blocks active tests, reply starting with GOAL_COMPLETE.`,
      });
      if (!planRes || shouldStop(runId, tokenBudget)) break;
      if (/^GOAL_COMPLETE\b/im.test(planRes.content || '')) {
        appendTrace(runId, { stage: 'planner', agentId: 'planner', status: 'completed', summary: 'Planner declared GOAL_COMPLETE.' });
        break;
      }

      // Stage 3: Main Agent
      const execRes = await runStage({
        stage: 'main-agent',
        agentId: 'main-agent',
        maxSteps: 4,
        prompt: `Execute this planned step for workspace "${wsLabel}":\n${planRes.content}\nOnly run allowed tools within scope. Summarize exact observed results.`,
      });
      if (!execRes || shouldStop(runId, tokenBudget)) break;

      // Stage 4: PoC Validator
      const valRes = await runStage({
        stage: 'poc-validator',
        agentId: 'poc-validator',
        maxSteps: 2,
        prompt: `Review findings and OOB hits for "${wsLabel}" after Main Agent execution:\n${execRes.content}\nRun list_findings / poll_oob_hits / calculate_cvss if relevant, and report verification status concisely.`,
      });
      lastOutcome = valRes?.content || execRes.content;
    }

    if (!abortRequested && currentRunId === runId) {
      const row = dbGet('SELECT status, tokens_used FROM autopilot_runs WHERE id = ?', runId);
      if (row && row.status === 'active') {
        const reason = Number(row.tokens_used || 0) >= tokenBudget
          ? `Completed at token budget cap (${row.tokens_used}/${tokenBudget})`
          : 'Completed autonomous swarm cycle';
        dbRun(
          "UPDATE autopilot_runs SET status = 'completed', current_stage = 'completed', pause_reason = ?, ended_at = ? WHERE id = ?",
          reason,
          new Date().toISOString(),
          runId,
        );
        setAgentStates([], 'idle');
        broadcast('autopilot', getAutopilotStatus());
      }
    }
  } catch (err) {
    try {
      dbRun(
        "UPDATE autopilot_runs SET status = 'failed', current_stage = 'failed', pause_reason = ?, ended_at = ? WHERE id = ?",
        err.message || 'Autopilot error',
        new Date().toISOString(),
        runId,
      );
      appendTrace(runId, { stage: 'error', agentId: 'system', status: 'error', summary: err.message });
      setAgentStates([], 'idle');
      broadcast('autopilot', getAutopilotStatus());
    } catch {
      // ignore if shutdown
    }
  }
}

export function startAutopilot({
  workspaceSlug = null,
  goal = '',
  tokenBudget = 150000,
  maxIterations = 4,
  allowActiveTools = false,
} = {}) {
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  abortRequested = false;

  const id = `ap_${crypto.randomBytes(5).toString('hex')}`;
  const now = new Date().toISOString();
  const hasLlm = Boolean(dbGet('SELECT id FROM llm_providers WHERE enabled = 1 LIMIT 1'));
  const note = hasLlm
    ? 'Autonomous Swarm Loop running'
    : 'Passive/MCP monitor mode (configure an LLM Provider to enable autonomous reasoning)';

  dbRun(
    `INSERT INTO autopilot_runs
      (id, workspace_slug, task_id, status, iteration, endpoints_discovered, findings_count, pause_reason,
       goal, token_budget, tokens_used, current_stage, trace_json, started_at, ended_at)
     VALUES (?, ?, NULL, 'active', 1, 0, 0, ?, ?, ?, 0, ?, '[]', ?, NULL)`,
    id,
    workspaceSlug,
    note,
    goal,
    Number(tokenBudget || 150000),
    hasLlm ? 'goal-decomposer' : 'passive-monitor',
    now,
  );
  currentRunId = id;

  if (hasLlm) {
    setAgentStates(['goal-decomposer'], 'active');
    const status = getAutopilotStatus();
    broadcast('autopilot', status);
    // Fire async loop cleanly in background
    setImmediate(() => {
      runAutonomousSwarm(id, {
        workspaceSlug,
        goal,
        tokenBudget: Number(tokenBudget || 150000),
        maxIterations: Math.max(1, Math.min(10, Number(maxIterations || 4))),
        allowActiveTools: Boolean(allowActiveTools),
      });
    });
    return status;
  }

  // Fallback passive monitor loop when no LLM provider is configured
  setAgentStates(['goal-decomposer', 'planner', 'main-agent', 'oob-watcher'], 'active');
  const tick = () => {
    if (!currentRunId || currentRunId !== id) return;
    const run = dbGet('SELECT * FROM autopilot_runs WHERE id = ?', id);
    if (!run || run.status !== 'active') return;
    updateRunMetrics(id, { stage: 'passive-monitor', iteration: Number(run.iteration || 0) + 1, workspaceSlug });
  };
  tick();
  loopTimer = setInterval(tick, 5000);
  const status = getAutopilotStatus();
  broadcast('autopilot', status);
  return status;
}

export function stopAutopilot(reason = 'Stopped by operator') {
  abortRequested = true;
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  const now = new Date().toISOString();
  try {
    if (currentRunId) {
      dbRun(
        "UPDATE autopilot_runs SET status = 'stopped', current_stage = 'stopped', pause_reason = ?, ended_at = ? WHERE id = ?",
        reason,
        now,
        currentRunId,
      );
    }
    dbRun("UPDATE autopilot_runs SET status = 'stopped', current_stage = 'stopped', ended_at = ? WHERE status = 'active'", now);
  } catch {
    // ignore if shutdown
  }
  currentRunId = null;
  setAgentStates([], 'idle');
  try {
    const status = getAutopilotStatus();
    broadcast('autopilot', status);
    return status;
  } catch {
    return { active: false, status: 'stopped' };
  }
}

export function pauseAutopilot(reason = 'Paused by WAF/rate-limit circuit breaker') {
  abortRequested = true;
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  try {
    if (currentRunId) {
      dbRun(
        "UPDATE autopilot_runs SET status = 'paused', current_stage = 'paused', pause_reason = ? WHERE id = ?",
        reason,
        currentRunId,
      );
    }
  } catch {
    // ignore
  }
  setAgentStates(['goal-decomposer', 'planner', 'main-agent'], 'paused');
  const status = getAutopilotStatus();
  broadcast('autopilot', status);
  return status;
}
