import React from 'react';
import {
  Activity,
  Bot,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  FolderKanban,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Plug,
  Radio,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  Terminal,
  Zap,
} from 'lucide-react';

export function Sidebar({
  activePage,
  onNavigate,
  collapsed,
  onToggleCollapse,
  counts = {},
  metrics = {},
}) {
  const operations = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'chat', label: 'Chat', icon: MessageSquare, badge: counts.chatCount || 0 },
    { id: 'tasks', label: 'Tasks', icon: ListChecks, badge: counts.activeTaskCount || 0 },
    { id: 'swarm', label: 'Swarm & OOB', icon: Zap },
    {
      id: 'findings',
      label: 'Findings',
      icon: ShieldAlert,
      pill: counts.confirmedFindings > 0 ? String(counts.confirmedFindings) : null,
      pillColor: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
    },
    {
      id: 'traffic',
      label: 'Traffic',
      icon: Activity,
      pill: 'New',
      pillColor: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    },
    { id: 'tools', label: 'Tool Execution', icon: Terminal },
    { id: 'recordings', label: 'LLM Recordings', icon: ScrollText },
    { id: 'assets', label: 'Assets', icon: Database, badge: counts.assetsCount || 0 },
    { id: 'sync', label: 'Asset Sync', icon: RefreshCw },
    { id: 'workspace', label: 'Workspace', icon: FolderKanban, badge: counts.workspacesCount || 0 },
  ];

  const system = [
    { id: 'llm', label: 'LLM Providers', icon: Cpu },
    { id: 'agents', label: 'Agents', icon: Bot },
    { id: 'mcp', label: 'MCP Servers', icon: Plug },
  ];

  const renderItem = (item) => {
    const Icon = item.icon;
    const isActive = activePage === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onNavigate(item.id)}
        title={collapsed ? item.label : undefined}
        className={`group flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium transition ${
          isActive
            ? 'bg-gradient-to-r from-sky-500/20 via-blue-600/15 to-transparent text-sky-200 border border-sky-500/35 shadow-sm'
            : 'text-slate-400 hover:bg-slate-800/55 hover:text-slate-100 border border-transparent'
        }`}
      >
        <span className="flex items-center gap-2.5 truncate">
          <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-sky-400' : 'text-slate-500 group-hover:text-slate-300'}`} />
          {!collapsed && <span className="truncate">{item.label}</span>}
        </span>

        {!collapsed && item.pill && (
          <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${item.pillColor}`}>
            {item.pill}
          </span>
        )}
        {!collapsed && !item.pill && item.badge > 0 && (
          <span className="font-mono text-[11px] text-slate-500">{item.badge}</span>
        )}
      </button>
    );
  };

  return (
    <aside
      className={`flex h-screen shrink-0 flex-col border-r border-slate-800/80 bg-[#0D101B] transition-all duration-200 ${
        collapsed ? 'w-[70px]' : 'w-[242px]'
      }`}
    >
      {/* Brand Header */}
      <div className="flex h-14 items-center justify-between border-b border-slate-800/80 px-3">
        <button
          type="button"
          onClick={() => onNavigate('dashboard')}
          className="flex items-center gap-2 overflow-hidden focus:outline-none"
        >
          {collapsed ? (
            <img src="/andtec-mark.png" alt="ANDTEC" className="h-8 w-8 object-contain" />
          ) : (
            <img src="/andtec-logo.png" alt="ANDTEC Innovative Technology" className="h-8 max-w-[172px] object-contain" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="Toggle sidebar"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800/70 hover:text-slate-100 transition"
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
      </div>

      {/* Navigation Lists */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
        <div>
          {!collapsed && (
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Operations
            </div>
          )}
          <div className="space-y-0.5">{operations.map(renderItem)}</div>
        </div>

        <div>
          {!collapsed && (
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              System
            </div>
          )}
          <div className="space-y-0.5">{system.map(renderItem)}</div>
        </div>
      </div>

      {/* Operator & Telemetry Footer */}
      <div className="border-t border-slate-800/80 p-2.5">
        <div className="andtec-subcard p-2.5">
          <div className="flex items-center gap-2.5">
            <img src="/andtec-mark.png" alt="ANDTEC" className="h-7 w-7 rounded-md bg-slate-900 p-0.5 object-contain" />
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between">
                  <span className="truncate text-xs font-semibold text-slate-100">ANDTEC</span>
                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                    Admin
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[10px] font-mono text-slate-400">
                  <Radio className="h-2.5 w-2.5 text-emerald-400" />
                  <span>
                    CPU:{metrics.cpuPct ?? 0}% · RAM:{metrics.ramPct ?? 0}% · Disk:{metrics.diskPct ?? 0}%
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
