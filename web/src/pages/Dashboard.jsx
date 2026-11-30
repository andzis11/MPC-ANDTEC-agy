import React, { useMemo, useState } from 'react';
import {
  Activity,
  Bot,
  Filter,
  Info,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import {
  formatBytes,
  formatNumberCompact,
  formatTime,
} from '../api/client.js';
import {
  FindingsDonutChart,
  SwarmSparkline,
  TokenSplineChart,
} from '../components/Charts.jsx';

export function Dashboard({
  overview,
  llmUsage,
  range,
  onChangeRange,
  onRefresh,
  onOpenTraffic,
  onToggleAutopilot,
  onExtractTraffic,
  onNavigate,
  onFilterFindings,
}) {
  const [trafficSearch, setTrafficSearch] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const [methodFilter, setMethodFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [agentSearch, setAgentSearch] = useState('');
  const [showAgentSearch, setShowAgentSearch] = useState(false);
  const [extractNote, setExtractNote] = useState('');

  const traffic = overview?.traffic || [];
  const agents = overview?.agents || [];
  const autopilot = overview?.autopilot || {};
  const oob = overview?.oob || {};
  const findingsStats = overview?.findingsStats || {};
  const usage = llmUsage || overview?.llmUsage || {};

  const filteredTraffic = useMemo(() => {
    const q = trafficSearch.trim().toLowerCase();
    return traffic.filter((t) => {
      if (methodFilter && t.method !== methodFilter) return false;
      if (statusFilter === '2xx' && (t.status_code < 200 || t.status_code >= 300)) return false;
      if (statusFilter === '4xx' && (t.status_code < 400 || t.status_code >= 500)) return false;
      if (statusFilter === '5xx' && t.status_code < 500) return false;
      if (!q) return true;
      return (
        String(t.id).toLowerCase().includes(q) ||
        String(t.host).toLowerCase().includes(q) ||
        String(t.path).toLowerCase().includes(q) ||
        String(t.method).toLowerCase().includes(q)
      );
    });
  }, [traffic, trafficSearch, methodFilter, statusFilter]);

  const filteredAgents = useMemo(() => {
    const q = agentSearch.trim().toLowerCase();
    const list = q ? agents.filter((a) => a.name.toLowerCase().includes(q) || a.role.toLowerCase().includes(q)) : agents;
    return list;
  }, [agents, agentSearch]);

  const handleExtract = async () => {
    const res = await onExtractTraffic();
    if (res) {
      setExtractNote(`+${res.added} assets (${res.total} total)`);
      setTimeout(() => setExtractNote(''), 3500);
    }
  };

  const statusColor = (code) => {
    if (!code) return 'text-slate-400';
    if (code >= 200 && code < 300) return 'text-emerald-400';
    if (code >= 300 && code < 400) return 'text-sky-400';
    if (code >= 400 && code < 500) return 'text-rose-400';
    return 'text-amber-400';
  };

  return (
    <div className="space-y-4">
      {/* Row 1: LLM Token Usage (Wide) + Live Activity & Traffic */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Top-Left: LLM Token Usage */}
        <div className="andtec-card xl:col-span-8 p-5 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
                  <Zap className="h-3.5 w-3.5 text-sky-400" />
                  <span>LLM Token Usage</span>
                </div>
                <div className="mt-2 flex items-baseline gap-2.5">
                  <span className="text-3xl font-bold tracking-tight text-white">
                    {formatNumberCompact(usage.totalTokens || 0)}
                  </span>
                  <span className="rounded-full border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
                    {usage.cachePct || 0}% Cache
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {usage.taskCount || 0} tasks · Input + Cache + Output
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex rounded-xl border border-slate-800 bg-[#0B0E17] p-0.5 text-[11px]">
                  {['7d', '30d', '3m', '1y'].map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => onChangeRange(r)}
                      className={`rounded-lg px-2.5 py-1 font-medium transition ${
                        range === r
                          ? 'bg-sky-500/20 text-sky-200 border border-sky-500/35'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('recordings')}
                  title="Inspect LLM recordings"
                  className="rounded-lg border border-slate-800 bg-[#0B0E17] p-1.5 text-slate-400 hover:text-slate-100"
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onRefresh}
                  title="Refresh usage"
                  className="rounded-lg border border-slate-800 bg-[#0B0E17] p-1.5 text-slate-400 hover:text-slate-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('recordings')}
                  title="Expand recordings"
                  className="rounded-lg border border-slate-800 bg-[#0B0E17] p-1.5 text-slate-400 hover:text-slate-100"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mt-4">
              <TokenSplineChart series={usage.series || []} />
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between border-t border-slate-800/70 pt-2.5 text-[11px] text-slate-500">
            <span>24h usage average · Grid interval: Auto</span>
            <span className="font-mono text-slate-400">
              In: {(usage.inputTokens || 0).toLocaleString()} · Cache: {(usage.cachedTokens || 0).toLocaleString()} · Out: {(usage.outputTokens || 0).toLocaleString()}
            </span>
          </div>
        </div>

        {/* Top-Right: Live Activity & Traffic */}
        <div className="andtec-card xl:col-span-4 p-4 flex flex-col max-h-[370px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Activity className="h-3.5 w-3.5 text-sky-400" />
              <span>Live Activity &amp; Traffic</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('traffic')}
              className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-300"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
              Live
            </button>
          </div>

          <div className="mt-3 flex items-center gap-2 relative">
            <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5">
              <Search className="h-3.5 w-3.5 text-slate-500" />
              <input
                value={trafficSearch}
                onChange={(e) => setTrafficSearch(e.target.value)}
                placeholder="Search host, path, ID..."
                className="w-full bg-transparent text-xs text-slate-200 placeholder-slate-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowFilter((s) => !s)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition ${
                methodFilter || statusFilter
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                  : 'border-slate-800 bg-[#0B0E17] text-slate-300 hover:border-slate-700'
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              Filter
            </button>

            {showFilter && (
              <div className="absolute right-0 top-10 z-20 w-52 rounded-xl border border-slate-700 bg-[#101423] p-3 shadow-2xl space-y-2 text-xs">
                <select
                  value={methodFilter}
                  onChange={(e) => setMethodFilter(e.target.value)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-slate-200"
                >
                  <option value="">All methods</option>
                  {['GET', 'POST', 'PUT', 'DELETE', 'CONNECT'].map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-slate-200"
                >
                  <option value="">All statuses</option>
                  <option value="2xx">2xx Success</option>
                  <option value="4xx">4xx Client / WAF</option>
                  <option value="5xx">5xx Server Error</option>
                </select>
              </div>
            )}
          </div>

          <div className="mt-3 flex-1 space-y-2 overflow-y-auto pr-1">
            {filteredTraffic.length === 0 ? (
              <div className="andtec-subcard p-4 text-center text-xs text-slate-400">
                No captured traffic yet. Send requests through proxy{' '}
                <code className="text-sky-300">127.0.0.1:{overview?.ports?.proxy || 9788}</code> or launch a tool.
              </div>
            ) : (
              filteredTraffic.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onOpenTraffic(item.id)}
                  className="andtec-subcard w-full px-3 py-2 text-left hover:border-sky-500/45 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] font-medium text-slate-200">
                      ID {item.id.slice(-9)} <span className="text-slate-600">|</span> {item.host}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.paused_flag === 1 && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          Paused
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-slate-500">{formatTime(item.created_at)}</span>
                    </div>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] font-mono">
                    <span className="truncate text-slate-400">
                      <span className="font-semibold text-sky-300">{item.method}</span> {item.path}
                    </span>
                    <span className="shrink-0 ml-2">
                      <span className={statusColor(item.status_code)}>{item.status_code || '--'}</span>
                      <span className="text-slate-600"> | </span>
                      <span className="text-slate-400">{formatBytes(item.res_bytes)}</span>
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Swarm & OOB + Confirmed Findings + Active Agents */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Bottom-Left: Swarm & OOB */}
        <div className="andtec-card lg:col-span-4 p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Zap className="h-3.5 w-3.5 text-sky-400" />
                <span>Swarm &amp; OOB</span>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  autopilot.active
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : autopilot.status === 'paused'
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : 'border-slate-700 bg-slate-800/70 text-slate-300'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    autopilot.active ? 'bg-emerald-400 animate-pulse' : autopilot.status === 'paused' ? 'bg-amber-400' : 'bg-slate-400'
                  }`}
                />
                {autopilot.active ? 'Active' : autopilot.status === 'paused' ? 'Paused' : 'Idle'}
              </span>
            </div>

            <div className="mt-3.5 grid grid-cols-2 gap-3">
              <div className="andtec-subcard p-3">
                <div className="text-[11px] text-slate-400">Autopilot Loop</div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-2xl font-bold text-white">{autopilot.totalRuns || 0}</span>
                  <span className="text-xs text-slate-400">runs</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {autopilot.endpointsDiscovered || 0} endpoints discovered
                </div>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('swarm')}
                className="andtec-subcard p-3 text-left hover:border-sky-500/40 transition"
              >
                <div className="text-[11px] text-slate-400">OOB Collector</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-emerald-300">
                  <span className={`h-2 w-2 rounded-full ${oob.active ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                  {oob.active ? 'Active' : 'Stopped'}
                </div>
                <div className="mt-2 font-mono text-[11px] text-slate-400">
                  {oob.hitsCount || 0} hits · {oob.tokensCount || 0} tokens
                </div>
              </button>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleAutopilot}
                className={`flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                  autopilot.active
                    ? 'border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                    : 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                }`}
              >
                {autopilot.active ? <Square className="h-3.5 w-3.5 shrink-0" /> : <Play className="h-3.5 w-3.5 shrink-0" />}
                {autopilot.active ? 'Stop Autopilot' : 'Start Autopilot'}
              </button>

              <button
                type="button"
                onClick={handleExtract}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700 bg-[#0B0E17] px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/40 transition"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                Extract
              </button>

              <button
                type="button"
                onClick={onRefresh}
                className="shrink-0 rounded-xl border border-slate-800 bg-[#0B0E17] p-2 text-slate-400 hover:text-slate-100"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            {extractNote && <div className="mt-1.5 text-[11px] text-emerald-300 font-mono">{extractNote}</div>}
          </div>

          <div className="mt-3 pt-2 border-t border-slate-800/70">
            <SwarmSparkline points={autopilot.sparkline || []} />
          </div>
        </div>

        {/* Bottom-Center: Confirmed Findings */}
        <div className="andtec-card lg:col-span-4 p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">Confirmed Findings</span>
            <button
              type="button"
              onClick={() => onNavigate('findings')}
              className="rounded-lg border border-slate-800 bg-[#0B0E17] px-2 py-1 text-[11px] text-slate-400 hover:text-sky-300"
            >
              View all
            </button>
          </div>

          <div className="my-auto py-3">
            <FindingsDonutChart
              stats={findingsStats}
              onSelectSeverity={(sev) => {
                onFilterFindings(sev);
                onNavigate('findings');
              }}
            />
          </div>

          <div className="border-t border-slate-800/70 pt-2.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>Synced from targets/*/findings</span>
            <span className="font-mono text-slate-400">{findingsStats.total || 0} confirmed</span>
          </div>
        </div>

        {/* Bottom-Right: Active Agents */}
        <div className="andtec-card lg:col-span-4 p-5 flex flex-col">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold text-slate-200">Active Agents</h3>
              <div className="text-[11px] text-slate-400">
                Registered Agents ({agents.length} Total)
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowAgentSearch((v) => !v)}
                className="rounded-lg border border-slate-800 bg-[#0B0E17] p-1.5 text-slate-400 hover:text-slate-100"
              >
                <Search className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('agents')}
                title="Create custom agent"
                className="rounded-lg border border-slate-800 bg-[#0B0E17] p-1.5 text-slate-400 hover:text-sky-300"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {showAgentSearch && (
            <input
              value={agentSearch}
              onChange={(e) => setAgentSearch(e.target.value)}
              placeholder="Filter agents..."
              className="mt-2.5 w-full rounded-lg border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none"
            />
          )}

          <div className="mt-3 space-y-2.5 overflow-y-auto max-h-[215px] pr-1">
            {filteredAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                onClick={() => onNavigate('agents')}
                className="andtec-subcard w-full p-2.5 text-left hover:border-sky-500/40 transition"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-300">
                      <Bot className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-slate-100">{agent.name}</span>
                        {agent.is_builtin === 1 && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            Built-in
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {(agent.tools || []).length} Tools · {agent.status}
                      </div>
                    </div>
                  </div>
                  <span className="font-mono text-xs font-semibold text-sky-300">{agent.progress_pct}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-blue-600 via-sky-400 to-violet-500 transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, agent.progress_pct || 0))}%` }}
                  />
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
