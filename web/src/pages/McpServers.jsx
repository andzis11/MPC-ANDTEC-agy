import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Lock, Plug, RefreshCw, Terminal } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

export function McpServers({ liveCalls = [] }) {
  const [cfg, setCfg] = useState({ path: '.mcp.json', servers: [], andtecMcpReady: '', andtecMcp: null });
  const [snippetMode, setSnippetMode] = useState('http');
  const [copied, setCopied] = useState(false);
  const [showTools, setShowTools] = useState(true);

  const load = () => {
    api('/api/mcp/config').then(setCfg).catch(() => {});
  };

  useEffect(() => {
    load();
  }, [liveCalls.length]);

  const mcp = cfg.andtecMcp;
  const recentCalls = liveCalls.length > 0 ? liveCalls : mcp?.recentCalls || [];
  const snippetText = snippetMode === 'http' ? mcp?.snippets?.http || '' : mcp?.snippets?.stdio || '';

  const handleCopy = async () => {
    if (!snippetText) return;
    try {
      await navigator.clipboard.writeText(snippetText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-4">
      {/* ANDTEC Local MCP Bridge */}
      <div className="andtec-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">ANDTEC Local MCP Server (Antigravity Zero-Cost Brain)</h2>
              <p className="text-xs text-slate-400">
                Streamable HTTP &amp; Stdio JSON-RPC 2.0 endpoint exposing {mcp?.toolsCount || 14} scope-enforced tools directly to Antigravity.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {cfg.andtecMcpReady || 'LIVE'}
            </span>
            <button
              type="button"
              onClick={load}
              className="rounded-lg border border-slate-800 bg-[#0B0E17] p-1.5 text-slate-400 hover:text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {mcp && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
            {/* Endpoints & Snippets */}
            <div className="lg:col-span-6 space-y-3">
              <div className="andtec-subcard p-3 space-y-1.5 font-mono text-[11px]">
                <div className="text-slate-400">
                  HTTP Endpoint: <span className="text-sky-300">{mcp.httpUrl}</span>
                </div>
                <div className="text-slate-400">
                  Stdio Command:
                  <code className="mt-1 block overflow-x-auto whitespace-nowrap rounded bg-slate-950/70 px-2 py-1 text-emerald-300">
                    {mcp.stdioCommand}
                  </code>
                </div>
              </div>

              <div className="andtec-subcard p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSnippetMode('http')}
                      className={`rounded-lg px-2.5 py-1 font-medium ${
                        snippetMode === 'http' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400'
                      }`}
                    >
                      .mcp.json (HTTP)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSnippetMode('stdio')}
                      className={`rounded-lg px-2.5 py-1 font-medium ${
                        snippetMode === 'stdio' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400'
                      }`}
                    >
                      .mcp.json (Stdio)
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-500"
                  >
                    {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-emerald-200">
                  {snippetText}
                </pre>
              </div>
            </div>

            {/* Tool Catalog & Live MCP Calls */}
            <div className="lg:col-span-6 space-y-3">
              <div className="andtec-subcard p-3 space-y-2">
                <button
                  type="button"
                  onClick={() => setShowTools((v) => !v)}
                  className="flex w-full items-center justify-between text-xs font-semibold text-slate-200"
                >
                  <span className="flex items-center gap-1.5">
                    {showTools ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    Exposed MCP Tools ({mcp.toolsCount})
                  </span>
                </button>
                {showTools && (
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                    {(mcp.tools || []).map((t) => (
                      <div key={t.name} className="rounded bg-slate-950/90 px-2.5 py-1.5 font-mono text-[11px]">
                        <span className="text-sky-300 font-semibold">{t.name}</span>
                        <div className="text-slate-400 font-sans text-[11px]">{t.description}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="andtec-subcard p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Terminal className="h-3.5 w-3.5 text-sky-400" />
                  <span>Recent MCP Tool Calls ({recentCalls.length})</span>
                </div>
                {recentCalls.length === 0 ? (
                  <div className="text-[11px] text-slate-500">
                    No external MCP calls received yet. Connect Antigravity to <code className="text-sky-300">{mcp.httpUrl}</code>.
                  </div>
                ) : (
                  <div className="max-h-36 overflow-y-auto space-y-1 font-mono text-[11px]">
                    {recentCalls.map((c, idx) => (
                      <div key={idx} className="flex items-center justify-between rounded bg-slate-950/90 px-2.5 py-1">
                        <span className={c.isError ? 'text-rose-300' : 'text-sky-300'}>{c.tool}</span>
                        <span className="text-slate-500">{c.durationMs}ms · {formatTime(c.ts)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Workspace .mcp.json */}
      <div className="andtec-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Workspace MCP Servers ({cfg.path})</h3>
          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
            <Lock className="h-3 w-3" /> Credentials masked at server boundary
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {(cfg.servers || []).map((s) => (
            <div key={s.name} className="andtec-subcard p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-sky-300">{s.name}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">{s.type}</span>
              </div>
              {s.url && <div className="font-mono text-[11px] text-slate-300 truncate">{s.url}</div>}
              {s.headers && Object.keys(s.headers).length > 0 && (
                <pre className="rounded bg-slate-950 p-2 font-mono text-[10px] text-slate-400">
                  {JSON.stringify(s.headers, null, 2)}
                </pre>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
