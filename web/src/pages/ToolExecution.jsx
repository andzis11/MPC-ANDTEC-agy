import React, { useEffect, useState } from 'react';
import { Play, ShieldAlert, ShieldCheck, Square, Terminal } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

function splitArgs(input) {
  const tokens = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = regex.exec(input)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

export function ToolExecution({ workspaces = [], activeWorkspace, liveToolChunks, onClearToolChunks }) {
  const [catalog, setCatalog] = useState([]);
  const [runs, setRuns] = useState([]);
  const [selectedTool, setSelectedTool] = useState('httpx');
  const [wsSlug, setWsSlug] = useState(activeWorkspace || 'example-reference');
  const [argsText, setArgsText] = useState('-u http://127.0.0.1:9789/t/probe -status-code -silent');
  const [useProxy, setUseProxy] = useState(true);
  const [appendLedger, setAppendLedger] = useState(false);
  const [activeRunId, setActiveRunId] = useState(null);
  const [activeOutput, setActiveOutput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (activeWorkspace) setWsSlug(activeWorkspace);
  }, [activeWorkspace]);

  const load = async () => {
    const [cRes, rRes] = await Promise.all([api('/api/tools/catalog'), api('/api/tools/runs')]);
    setCatalog(cRes.tools || []);
    setRuns(rRes.runs || []);
  };

  useEffect(() => {
    load();
  }, []);

  const currentSpec = catalog.find((t) => t.name === selectedTool);
  const activeWsObj = workspaces.find((w) => w.slug === wsSlug);

  const handleSelectTool = (tool) => {
    setSelectedTool(tool.name);
    setArgsText(tool.hint || '');
    setErrorMsg('');
  };

  const handleRun = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    onClearToolChunks?.();
    try {
      const res = await api('/api/tools/run', {
        method: 'POST',
        body: {
          toolName: selectedTool,
          args: splitArgs(argsText),
          workspaceSlug: wsSlug || null,
          useProxy,
          appendLedger,
        },
      });
      setActiveRunId(res.run.id);
      setActiveOutput('');
      await load();
    } catch (err) {
      setErrorMsg(err.message);
      await load();
    }
  };

  const handleSelectRun = async (runId) => {
    setActiveRunId(runId);
    const res = await api(`/api/tools/runs/${runId}`);
    setActiveOutput(res.run?.output || '');
  };

  const handleKill = async () => {
    if (!activeRunId) return;
    await api(`/api/tools/runs/${activeRunId}/kill`, { method: 'POST' });
    await load();
  };

  const streamedText = activeRunId ? (liveToolChunks?.[activeRunId] ?? activeOutput) : activeOutput;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      {/* Left: Tool Catalog */}
      <div className="andtec-card xl:col-span-4 p-4 space-y-3">
        <h2 className="text-sm font-semibold text-white">Allowlisted Toolchain ({catalog.filter((t) => t.available).length} ready)</h2>
        <div className="space-y-1.5 max-h-[560px] overflow-y-auto pr-1">
          {catalog.map((t) => (
            <button
              key={t.name}
              type="button"
              onClick={() => handleSelectTool(t)}
              className={`andtec-subcard w-full px-3 py-2 text-left text-xs transition ${
                selectedTool === t.name ? 'border-sky-500/60 bg-sky-500/10' : 'hover:border-slate-600'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-slate-100">{t.name}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    t.available ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-500'
                  }`}
                >
                  {t.category}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400 truncate">{t.description}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Right: Runner & Output */}
      <div className="xl:col-span-8 space-y-4">
        <form onSubmit={handleRun} className="andtec-card p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-sky-400" />
              <span className="text-sm font-semibold text-white font-mono">{selectedTool}</span>
              {currentSpec && (
                <span className="text-xs text-slate-400">({currentSpec.description})</span>
              )}
            </div>
            {activeWsObj && (
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-300">
                {activeWsObj.no_automated_scans ? (
                  <><ShieldAlert className="h-3 w-3 text-amber-400" /> Automated scans restricted</>
                ) : (
                  <><ShieldCheck className="h-3 w-3 text-emerald-400" /> Scope Guard active</>
                )}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <select
              value={wsSlug}
              onChange={(e) => setWsSlug(e.target.value)}
              className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-xs text-slate-200"
            >
              <option value="">No workspace (loopback only)</option>
              {workspaces.map((w) => (
                <option key={w.slug} value={w.slug}>{w.slug}</option>
              ))}
            </select>
            <input
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              placeholder="CLI arguments (parsed safely without shell)"
              className="md:col-span-2 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 font-mono text-xs text-slate-100 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4 text-slate-300">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={useProxy} onChange={(e) => setUseProxy(e.target.checked)} />
                Route via Recording Proxy (:9788)
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={appendLedger} onChange={(e) => setAppendLedger(e.target.checked)} />
                Log to execution-ledger.md
              </label>
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
              >
                <Play className="h-3.5 w-3.5" /> Execute
              </button>
              {activeRunId && (
                <button
                  type="button"
                  onClick={handleKill}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200"
                >
                  <Square className="h-3.5 w-3.5" /> Kill
                </button>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          <pre className="h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200 whitespace-pre-wrap">
            {streamedText || '# Select a tool and click Execute to stream live stdout/stderr...'}
          </pre>
        </form>

        <div className="andtec-card p-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Recent Executions</h3>
          <div className="space-y-1.5 max-h-52 overflow-y-auto">
            {runs.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => handleSelectRun(r.id)}
                className="andtec-subcard flex w-full items-center justify-between px-3 py-2 text-left font-mono text-[11px] hover:border-sky-500/40"
              >
                <span className="truncate text-slate-200">
                  <span className="text-sky-300 font-semibold">{r.tool_name}</span>{' '}
                  {JSON.parse(r.args_json || '[]').join(' ')}
                </span>
                <span className="flex items-center gap-2 shrink-0 ml-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      r.status === 'done'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : r.status === 'blocked' || r.status === 'failed'
                        ? 'bg-rose-500/15 text-rose-300'
                        : 'bg-sky-500/15 text-sky-300'
                    }`}
                  >
                    {r.status}
                  </span>
                  <span className="text-slate-500">{formatTime(r.started_at)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
