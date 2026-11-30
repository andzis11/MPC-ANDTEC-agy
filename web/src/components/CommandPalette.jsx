import React, { useEffect, useMemo, useState } from 'react';
import { Bot, FolderKanban, LayoutDashboard, Search, Terminal, X } from 'lucide-react';

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Go to Dashboard', group: 'Page' },
  { id: 'traffic', label: 'Go to Live Traffic', group: 'Page' },
  { id: 'swarm', label: 'Go to Swarm & OOB', group: 'Page' },
  { id: 'tools', label: 'Go to Tool Execution', group: 'Page' },
  { id: 'findings', label: 'Go to Findings & Gates', group: 'Page' },
  { id: 'workspace', label: 'Go to Workspace', group: 'Page' },
  { id: 'assets', label: 'Go to Assets', group: 'Page' },
  { id: 'agents', label: 'Go to Agents & Skills', group: 'Page' },
  { id: 'mcp', label: 'Go to MCP Servers', group: 'Page' },
  { id: 'llm', label: 'Go to LLM Providers', group: 'Page' },
];

export function CommandPalette({
  open,
  onClose,
  workspaces = [],
  agents = [],
  onNavigate,
  onSelectWorkspace,
}) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = [
      ...NAV_ITEMS.map((n) => ({ ...n, kind: 'page', icon: LayoutDashboard })),
      ...workspaces.slice(0, 60).map((w) => ({
        id: w.slug,
        label: `Switch workspace: ${w.slug}`,
        sub: `${w.lane} · ${w.lifecycle_status}`,
        kind: 'workspace',
        icon: FolderKanban,
      })),
      ...agents.map((a) => ({
        id: a.id,
        label: `Agent: ${a.name}`,
        sub: `${a.role} · ${(a.tools || []).length} tools`,
        kind: 'agent',
        icon: Bot,
      })),
    ];
    if (!q) return list.slice(0, 14);
    return list
      .filter((item) => item.label.toLowerCase().includes(q) || (item.sub || '').toLowerCase().includes(q))
      .slice(0, 16);
  }, [query, workspaces, agents]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-20 px-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-700/80 bg-[#101423] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-4 py-3">
          <Search className="h-4 w-4 text-sky-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to workspace, agent, or view..."
            className="w-full bg-transparent text-sm text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-80 overflow-y-auto p-2">
          {results.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">No matches found</div>
          ) : (
            results.map((item) => {
              const Icon = item.icon || Terminal;
              return (
                <button
                  key={`${item.kind}-${item.id}`}
                  type="button"
                  onClick={() => {
                    if (item.kind === 'page') onNavigate(item.id);
                    if (item.kind === 'workspace') {
                      onSelectWorkspace(item.id);
                      onNavigate('workspace');
                    }
                    if (item.kind === 'agent') onNavigate('agents');
                    onClose();
                  }}
                  className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs hover:bg-sky-500/10 transition"
                >
                  <span className="flex items-center gap-2.5 text-slate-200">
                    <Icon className="h-3.5 w-3.5 text-sky-400" />
                    <span>{item.label}</span>
                  </span>
                  {item.sub && <span className="font-mono text-[11px] text-slate-500">{item.sub}</span>}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
