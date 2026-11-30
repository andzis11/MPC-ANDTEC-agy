import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api/client.js';
import { CommandPalette } from './components/CommandPalette.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { Topbar } from './components/Topbar.jsx';
import { TrafficDrawer } from './components/TrafficDrawer.jsx';
import { useEventStream } from './hooks/useEventStream.js';
import { Agents } from './pages/Agents.jsx';
import { Assets } from './pages/Assets.jsx';
import { AssetSync } from './pages/AssetSync.jsx';
import { Chat } from './pages/Chat.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { Findings } from './pages/Findings.jsx';
import { LlmProviders } from './pages/LlmProviders.jsx';
import { LlmRecordings } from './pages/LlmRecordings.jsx';
import { McpServers } from './pages/McpServers.jsx';
import { SwarmOOB } from './pages/SwarmOOB.jsx';
import { Tasks } from './pages/Tasks.jsx';
import { ToolExecution } from './pages/ToolExecution.jsx';
import { Traffic } from './pages/Traffic.jsx';
import { Workspace } from './pages/Workspace.jsx';

export default function App() {
  const [activePage, setActivePage] = useState('dashboard');
  const [collapsed, setCollapsed] = useState(false);
  const [overview, setOverview] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [range, setRange] = useState('30d');
  const [llmUsage, setLlmUsage] = useState(null);
  const [pingMs, setPingMs] = useState(12);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedTrafficId, setSelectedTrafficId] = useState(null);
  const [findingSevFilter, setFindingSevFilter] = useState('');
  const [alertBanner, setAlertBanner] = useState(null);
  const [liveToolChunks, setLiveToolChunks] = useState({});
  const [agentSteps, setAgentSteps] = useState([]);
  const [mcpCalls, setMcpCalls] = useState([]);

  const refreshAll = useCallback(async () => {
    const t0 = performance.now();
    try {
      const [ov, ws] = await Promise.all([api('/api/overview'), api('/api/workspaces')]);
      setPingMs(Math.max(1, Math.round(performance.now() - t0)));
      setOverview(ov);
      setWorkspaces(ws.workspaces || []);
    } catch {
      // keep existing state on transient error
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    api(`/api/llm/usage?range=${encodeURIComponent(range)}`)
      .then(setLlmUsage)
      .catch(() => {});
  }, [range]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEventStream({
    metrics: (m) => {
      setOverview((prev) => (prev ? { ...prev, metrics: m } : prev));
    },
    traffic: (row) => {
      setOverview((prev) => {
        if (!prev) return prev;
        const nextTraffic = [row, ...(prev.traffic || []).filter((x) => x.id !== row.id)].slice(0, 25);
        return { ...prev, traffic: nextTraffic };
      });
    },
    traffic_cleared: () => {
      setOverview((prev) => (prev ? { ...prev, traffic: [] } : prev));
    },
    proxy_state: (p) => {
      setOverview((prev) => (prev ? { ...prev, proxy: p } : prev));
    },
    oob_token: () => refreshAll(),
    oob_hit: (payload) => {
      if (payload?.status) {
        setOverview((prev) => (prev ? { ...prev, oob: payload.status } : prev));
      }
    },
    autopilot: (ap) => {
      setOverview((prev) => (prev ? { ...prev, autopilot: ap } : prev));
    },
    autopilot_trace: (payload) => {
      if (payload?.trace) {
        setOverview((prev) =>
          prev ? { ...prev, autopilot: { ...(prev.autopilot || {}), trace: payload.trace } } : prev,
        );
      }
    },
    agents_updated: (agents) => {
      setOverview((prev) => (prev ? { ...prev, agents } : prev));
    },
    agent_step: (stepEvt) => {
      if (!stepEvt) return;
      setAgentSteps((prev) => [...prev.slice(-11), stepEvt]);
    },
    mcp_call: (entry) => {
      if (!entry) return;
      setMcpCalls((prev) => [entry, ...prev].slice(0, 25));
    },
    findings_updated: (stats) => {
      setOverview((prev) =>
        prev ? { ...prev, findingsStats: stats, counts: { ...prev.counts, confirmedFindings: stats.total } } : prev,
      );
    },
    assets_updated: (data) => {
      setOverview((prev) =>
        prev ? { ...prev, counts: { ...prev.counts, assetsCount: data.total } } : prev,
      );
    },
    workspaces_synced: () => refreshAll(),
    tasks_updated: () => refreshAll(),
    chat_message: () => refreshAll(),
    llm_usage: () => {
      api(`/api/llm/usage?range=${encodeURIComponent(range)}`)
        .then(setLlmUsage)
        .catch(() => {});
    },
    tool_output: ({ runId, chunk }) => {
      setLiveToolChunks((prev) => ({
        ...prev,
        [runId]: ((prev[runId] || '') + chunk).slice(-64000),
      }));
    },
    alert: (a) => {
      setAlertBanner(a?.message || 'Security alert triggered');
      setTimeout(() => setAlertBanner(null), 8000);
    },
  });

  const activeWorkspace = overview?.proxy?.activeWorkspaceSlug || '';

  const handleSelectWorkspace = async (slug) => {
    await api('/api/workspaces/active', { method: 'POST', body: { slug: slug || null } });
    await refreshAll();
  };

  const handleToggleAutopilot = async () => {
    if (overview?.autopilot?.active) {
      await api('/api/autopilot/stop', { method: 'POST' });
    } else {
      await api('/api/autopilot/start', {
        method: 'POST',
        body: { workspaceSlug: activeWorkspace || null },
      });
    }
    await refreshAll();
  };

  const handleExtractTraffic = async () => {
    const res = await api('/api/traffic/extract', {
      method: 'POST',
      body: { workspaceSlug: activeWorkspace || null },
    });
    await refreshAll();
    return res;
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0B0D14] text-slate-100">
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((c) => !c)}
        counts={overview?.counts}
        metrics={overview?.metrics}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar
          activePage={activePage}
          version={overview?.version}
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={handleSelectWorkspace}
          metrics={overview?.metrics}
          pingMs={pingMs}
          onOpenSearch={() => setSearchOpen(true)}
          onRefresh={refreshAll}
          onNavigate={setActivePage}
        />

        {alertBanner && (
          <div className="border-b border-amber-500/40 bg-amber-500/15 px-5 py-2 text-xs text-amber-200 font-mono">
            {alertBanner}
          </div>
        )}

        <main className="flex-1 overflow-y-auto p-5">
          {activePage === 'dashboard' && (
            <Dashboard
              overview={overview}
              llmUsage={llmUsage}
              range={range}
              onChangeRange={setRange}
              onRefresh={refreshAll}
              onOpenTraffic={setSelectedTrafficId}
              onToggleAutopilot={handleToggleAutopilot}
              onExtractTraffic={handleExtractTraffic}
              onNavigate={setActivePage}
              onFilterFindings={(sev) => setFindingSevFilter(sev)}
            />
          )}
          {activePage === 'traffic' && (
            <Traffic
              activeWorkspace={activeWorkspace}
              proxyStatus={overview?.proxy}
              onOpenTraffic={setSelectedTrafficId}
              onRefresh={refreshAll}
            />
          )}
          {activePage === 'swarm' && (
            <SwarmOOB
              activeWorkspace={activeWorkspace}
              overview={overview}
              onToggleAutopilot={handleToggleAutopilot}
              onStartAutopilot={async (opts) => {
                await api('/api/autopilot/start', {
                  method: 'POST',
                  body: { workspaceSlug: activeWorkspace || null, ...opts },
                });
                await refreshAll();
              }}
              onRefresh={refreshAll}
            />
          )}
          {activePage === 'tools' && (
            <ToolExecution
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              liveToolChunks={liveToolChunks}
              onClearToolChunks={() => setLiveToolChunks({})}
            />
          )}
          {activePage === 'workspace' && (
            <Workspace
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              onSelectWorkspace={handleSelectWorkspace}
              onRefresh={refreshAll}
            />
          )}
          {activePage === 'findings' && (
            <Findings
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              initialSeverity={findingSevFilter}
              onRefresh={refreshAll}
            />
          )}
          {activePage === 'assets' && (
            <Assets
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              onRefresh={refreshAll}
            />
          )}
          {activePage === 'agents' && <Agents onRefresh={refreshAll} />}
          {activePage === 'mcp' && <McpServers liveCalls={mcpCalls} />}
          {activePage === 'tasks' && (
            <Tasks workspaces={workspaces} activeWorkspace={activeWorkspace} onRefresh={refreshAll} />
          )}
          {activePage === 'chat' && (
            <Chat
              activeWorkspace={activeWorkspace}
              agents={overview?.agents || []}
              agentSteps={agentSteps}
              onClearSteps={() => setAgentSteps([])}
              onRefresh={refreshAll}
            />
          )}
          {activePage === 'llm' && <LlmProviders />}
          {activePage === 'recordings' && <LlmRecordings />}
          {activePage === 'sync' && (
            <AssetSync workspaces={workspaces} activeWorkspace={activeWorkspace} onRefresh={refreshAll} />
          )}
        </main>
      </div>

      <CommandPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        workspaces={workspaces}
        agents={overview?.agents || []}
        onNavigate={setActivePage}
        onSelectWorkspace={handleSelectWorkspace}
      />

      <TrafficDrawer
        trafficId={selectedTrafficId}
        activeWorkspace={activeWorkspace}
        onClose={() => setSelectedTrafficId(null)}
        onReplayed={() => refreshAll()}
        onCreatedFinding={() => refreshAll()}
      />
    </div>
  );
}
