import React from 'react';
import { Bell, Command, FolderGit2, RefreshCw, Search, Settings } from 'lucide-react';
import { formatTime, formatUptime } from '../api/client.js';

const PAGE_TITLES = {
  dashboard: ['Overview', 'Swarm'],
  chat: ['Operations', 'Chat'],
  tasks: ['Operations', 'Tasks'],
  swarm: ['Operations', 'Swarm & OOB'],
  findings: ['Operations', 'Confirmed Findings'],
  traffic: ['Operations', 'Live Traffic'],
  tools: ['Operations', 'Tool Execution'],
  recordings: ['Operations', 'LLM Recordings'],
  assets: ['Operations', 'Assets'],
  sync: ['Operations', 'Asset Sync'],
  workspace: ['Operations', 'Workspace'],
  llm: ['System', 'LLM Providers'],
  agents: ['System', 'Agents'],
  mcp: ['System', 'MCP Servers'],
};

function formatLaneBadge(lane) {
  const raw = String(lane || '').trim();
  if (!raw) return '';
  if (raw.includes('/')) return 'MULTI';
  return raw.slice(0, 10);
}

export function Topbar({
  activePage,
  version,
  workspaces = [],
  activeWorkspace,
  onSelectWorkspace,
  metrics = {},
  pingMs = 12,
  onOpenSearch,
  onRefresh,
  onNavigate,
}) {
  const [section, leaf] = PAGE_TITLES[activePage] || ['Overview', 'Swarm'];
  const selectedWs = workspaces.find((w) => w.slug === activeWorkspace);

  return (
    <header className="border-b border-slate-800/80 bg-[#0D101B]/95 backdrop-blur">
      <div className="flex h-14 items-center justify-between gap-3 px-5">
        {/* Left: View Title & Breadcrumb */}
        <div className="min-w-[130px] shrink-0">
          <h1 className="text-sm font-semibold text-white leading-tight whitespace-nowrap">
            {section === 'Overview' ? 'Overview' : leaf}
          </h1>
          <div className="text-[11px] text-slate-400 truncate">
            ANDTEC System <span className="mx-1 text-slate-600">/</span> {section}{' '}
            <span className="mx-1 text-slate-600">/</span>{' '}
            <span className="text-sky-300 font-medium">{leaf}</span>
          </div>
        </div>

        {/* Center: Global Search */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="hidden md:flex flex-1 min-w-[160px] max-w-sm items-center justify-between gap-2 whitespace-nowrap rounded-xl border border-slate-800 bg-[#121626] px-3 py-1.5 text-xs text-slate-400 hover:border-sky-500/40 hover:text-slate-200 transition"
        >
          <span className="flex min-w-0 items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <span className="truncate">Search tasks, assets, agents...</span>
          </span>
          <span className="flex shrink-0 items-center gap-0.5 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            <Command className="h-2.5 w-2.5" />K
          </span>
        </button>

        {/* Right: Active Workspace + System Badge + Actions */}
        <div className="flex shrink-0 items-center gap-2">
          <div
            title={selectedWs ? `${selectedWs.slug} (${selectedWs.lane})` : 'No strict workspace'}
            className="hidden lg:flex h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-xl border border-slate-800 bg-[#121626] px-2.5"
          >
            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <select
              value={activeWorkspace || ''}
              onChange={(e) => onSelectWorkspace(e.target.value)}
              aria-label="Active workspace"
              className="h-7 w-[168px] truncate whitespace-nowrap bg-transparent text-xs font-medium text-slate-200 focus:outline-none"
            >
              <option value="" className="bg-slate-950">No strict workspace</option>
              {workspaces.map((w) => (
                <option key={w.slug} value={w.slug} className="bg-slate-950">
                  {w.slug} ({formatLaneBadge(w.lane)})
                </option>
              ))}
            </select>
          </div>

          <div className="hidden sm:flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-slate-800 bg-[#121626] px-2.5">
            <img src="/andtec-mark.png" alt="ANDTEC" className="h-5 w-5 shrink-0 object-contain" />
            <div className="leading-tight whitespace-nowrap">
              <div className="text-[11px] font-semibold text-slate-100 whitespace-nowrap">ANDTEC Swarm</div>
              <div className="text-[10px] font-mono text-sky-400 whitespace-nowrap">v{version || '1.0.0-flow'}</div>
            </div>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            title="Refresh data"
            className="shrink-0 rounded-lg border border-slate-800 bg-[#121626] p-1.5 text-slate-400 hover:border-sky-500/40 hover:text-slate-100 transition"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('llm')}
            title="LLM & System settings"
            className="shrink-0 rounded-lg border border-slate-800 bg-[#121626] p-1.5 text-slate-400 hover:border-sky-500/40 hover:text-slate-100 transition"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('swarm')}
            title="Alerts & OOB"
            className="shrink-0 rounded-lg border border-slate-800 bg-[#121626] p-1.5 text-slate-400 hover:border-sky-500/40 hover:text-slate-100 transition"
          >
            <Bell className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Live Status Strip */}
      <div className="flex items-center justify-end gap-3 overflow-x-auto whitespace-nowrap border-t border-slate-800/60 bg-[#0A0D16] px-5 py-1 text-[11px] font-mono text-slate-400">
        <span className="flex items-center gap-1.5 text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
          Online
        </span>
        <span className="text-slate-700">·</span>
        <span>Ping: {pingMs}ms</span>
        <span className="text-slate-700">·</span>
        <span>Up: {formatUptime(metrics.uptimeSec)}</span>
        <span className="text-slate-700">·</span>
        <span>RSS: {metrics.processRssMb ?? 0} MB</span>
        <span className="text-slate-700">·</span>
        <span>Last updated: {formatTime(metrics.updatedAt)}</span>
      </div>
    </header>
  );
}
