import React, { useEffect, useState } from 'react';
import { Copy, Play, Plus, Radio, ShieldAlert, Square, Zap } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

export function SwarmOOB({
  activeWorkspace,
  overview,
  onToggleAutopilot,
  onStartAutopilot,
  onRefresh,
}) {
  const [tokens, setTokens] = useState([]);
  const [hits, setHits] = useState([]);
  const [label, setLabel] = useState('ssrf-probe');
  const [selectedHit, setSelectedHit] = useState(null);
  const [copied, setCopied] = useState('');

  const [goal, setGoal] = useState('Map authorized surface, inspect traffic & assets, and verify candidate hypotheses');
  const [tokenBudget, setTokenBudget] = useState(150000);
  const [maxIterations, setMaxIterations] = useState(4);
  const [allowActiveTools, setAllowActiveTools] = useState(false);
  const [oobNotice, setOobNotice] = useState('');

  const load = async () => {
    const [tRes, hRes] = await Promise.all([api('/api/oob/tokens'), api('/api/oob/hits')]);
    setTokens(tRes.tokens || []);
    setHits(hRes.hits || []);
  };

  useEffect(() => {
    load();
  }, [overview?.oob?.hitsCount, overview?.oob?.tokensCount]);

  const handleGenerate = async (e) => {
    e.preventDefault();
    await api('/api/oob/tokens', {
      method: 'POST',
      body: { workspace_slug: activeWorkspace || null, label },
    });
    await load();
    onRefresh?.();
  };

  const copyText = async (txt) => {
    try {
      await navigator.clipboard.writeText(txt);
      setCopied(txt);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      // ignore clipboard denial
    }
  };

  const autopilot = overview?.autopilot || {};
  const oob = overview?.oob || {};
  const trace = autopilot.trace || autopilot.currentRun?.trace || [];
  const used = Number(autopilot.tokensUsed || 0);
  const budget = Math.max(1, Number(autopilot.tokenBudget || 150000));
  const budgetPct = Math.min(100, Math.round((used / budget) * 100));

  const handleAction = async () => {
    if (autopilot.active) {
      await onToggleAutopilot();
    } else if (onStartAutopilot) {
      await onStartAutopilot({
        goal,
        tokenBudget: Number(tokenBudget || 150000),
        maxIterations: Number(maxIterations || 4),
        allowActiveTools,
      });
    } else {
      await onToggleAutopilot();
    }
  };

  return (
    <div className="space-y-4">
      {/* Autopilot Panel */}
      <div className="andtec-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-white">Swarm Autopilot Controller</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {autopilot.modeNote} · Active workspace:{' '}
              <span className="font-mono text-sky-300">{activeWorkspace || 'none'}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleAction}
            className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition ${
              autopilot.active
                ? 'border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                : 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
            }`}
          >
            {autopilot.active ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {autopilot.active ? 'Stop Autopilot' : 'Start Autopilot'}
          </button>
        </div>

        {/* Config row */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 text-xs">
          <div className="md:col-span-6">
            <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Goal / Objective</label>
            <input
              value={goal}
              disabled={autopilot.active}
              onChange={(e) => setGoal(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-slate-100 disabled:opacity-60"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Token Budget</label>
            <input
              type="number"
              min={5000}
              step={10000}
              disabled={autopilot.active}
              value={tokenBudget}
              onChange={(e) => setTokenBudget(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 font-mono text-slate-100 disabled:opacity-60"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Max Iterations</label>
            <input
              type="number"
              min={1}
              max={10}
              disabled={autopilot.active}
              value={maxIterations}
              onChange={(e) => setMaxIterations(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 font-mono text-slate-100 disabled:opacity-60"
            />
          </div>
          <div className="md:col-span-2 flex items-end">
            <label className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 cursor-pointer text-[11px] text-slate-300">
              <input
                type="checkbox"
                disabled={autopilot.active}
                checked={allowActiveTools}
                onChange={(e) => setAllowActiveTools(e.target.checked)}
              />
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
              Active Scans
            </label>
          </div>
        </div>

        {/* Status Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <div className="andtec-subcard p-3">
            <div className="text-slate-400">State / Stage</div>
            <div className="mt-1 font-mono text-sm font-semibold text-white uppercase">
              {autopilot.status || 'idle'} · {autopilot.currentStage || 'idle'}
            </div>
          </div>
          <div className="andtec-subcard p-3">
            <div className="text-slate-400">Runs / Iteration</div>
            <div className="mt-1 font-mono text-sm font-semibold text-sky-300">
              {autopilot.totalRuns || 0} runs · iter #{autopilot.currentRun?.iteration || 0}
            </div>
          </div>
          <div className="andtec-subcard p-3">
            <div className="text-slate-400">Endpoints Discovered</div>
            <div className="mt-1 font-mono text-sm font-semibold text-emerald-300">
              {autopilot.endpointsDiscovered || 0}
            </div>
          </div>
          <div className="andtec-subcard p-3">
            <div className="flex items-center justify-between text-slate-400">
              <span>Token Budget</span>
              <span className="font-mono text-[11px] text-sky-300">{used.toLocaleString()} / {budget.toLocaleString()}</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-sky-400 to-violet-500 transition-all"
                style={{ width: `${budgetPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Live Trace */}
        {trace.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Zap className="h-3.5 w-3.5 text-sky-400" />
              <span>Autopilot Execution Trace ({trace.length})</span>
            </div>
            <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
              {[...trace].reverse().map((entry, idx) => (
                <div key={idx} className="andtec-subcard px-3 py-2 font-mono text-[11px] flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-sky-300 font-semibold">[{entry.stage}]</span>{' '}
                    <span className="text-emerald-300">{entry.agentId}</span>
                    {entry.tool && <span className="text-amber-300"> → {entry.tool}</span>}
                    <div className="mt-0.5 text-slate-300 break-words">{entry.summary}</div>
                  </div>
                  <div className="shrink-0 text-right text-[10px] text-slate-500">
                    <div>{entry.status}</div>
                    <div>{formatTime(entry.ts)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* OOB Collector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="andtec-card lg:col-span-5 p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-white">OOB Callback Collector</h3>
              <div className="text-[11px] text-slate-400">
                Local HTTP listener on <code className="text-sky-300">127.0.0.1:{oob.port || 9789}</code> · interactsh-client:{' '}
                <span className={oob.interactshAvailable ? 'text-emerald-300' : 'text-slate-400'}>
                  {oob.interactshRunning
                    ? `running (${oob.interactshUrl || 'registering'})`
                    : oob.interactshAvailable
                    ? 'ready'
                    : 'not installed'}
                </span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  setOobNotice('');
                  try {
                    const ep = oob.interactshRunning ? '/api/oob/interactsh/stop' : '/api/oob/interactsh/start';
                    await api(ep, { method: 'POST', body: { workspaceSlug: activeWorkspace || null } });
                    await load();
                    onRefresh?.();
                  } catch (err) {
                    setOobNotice(err.message);
                  }
                }}
                className="shrink-0 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500"
              >
                {oob.interactshRunning ? 'Stop Public OOB' : 'Start Public OOB'}
              </button>
              <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] text-emerald-300">
                <Radio className="h-3 w-3 shrink-0" /> Active
              </span>
            </div>
          </div>
          {oobNotice && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              {oobNotice}
            </div>
          )}

          <form onSubmit={handleGenerate} className="flex gap-2">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Token label (e.g. ssrf-webhook)"
              className="flex-1 min-w-0 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" /> Generate Token
            </button>
          </form>

          <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
            {tokens.map((t) => (
              <div key={t.token} className="andtec-subcard p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-sky-300">{t.token}</span>
                  <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                    {t.hit_count || 0} hits
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <code className="truncate font-mono">{t.callback_url}</code>
                  <button
                    type="button"
                    onClick={() => copyText(t.callback_url)}
                    className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:border-sky-500"
                  >
                    <Copy className="h-3 w-3 inline mr-1" />
                    {copied === t.callback_url ? 'Copied' : 'Copy'}
                  </button>
                </div>
                {t.label && <div className="text-[11px] text-slate-500">Label: {t.label}</div>}
              </div>
            ))}
          </div>
        </div>

        <div className="andtec-card lg:col-span-7 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Live OOB Hits ({hits.length})</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
              {hits.length === 0 ? (
                <div className="andtec-subcard p-4 text-xs text-slate-500">
                  No OOB callbacks recorded yet. Generate a token and probe its callback URL.
                </div>
              ) : (
                hits.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setSelectedHit(h)}
                    className={`andtec-subcard w-full p-2.5 text-left text-xs transition ${
                      selectedHit?.id === h.id ? 'border-sky-500/60' : 'hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono">
                      <span className="text-sky-300 font-semibold">{h.method} {h.token}</span>
                      <span className="text-[10px] text-slate-500">{formatTime(h.created_at)}</span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-slate-400">
                      {h.remote_ip} → {h.path}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="andtec-subcard p-3 text-xs">
              {!selectedHit ? (
                <div className="text-slate-500">Select an OOB hit to inspect headers and payload.</div>
              ) : (
                <div className="space-y-2">
                  <div className="font-mono text-sky-300 font-semibold">
                    {selectedHit.method} {selectedHit.path}
                  </div>
                  <pre className="max-h-40 overflow-auto rounded bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
                    {JSON.stringify(JSON.parse(selectedHit.headers_json || '{}'), null, 2)}
                  </pre>
                  <pre className="max-h-40 overflow-auto rounded bg-slate-950 p-2 font-mono text-[11px] text-emerald-200 whitespace-pre-wrap">
                    {selectedHit.body || '(empty body)'}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
