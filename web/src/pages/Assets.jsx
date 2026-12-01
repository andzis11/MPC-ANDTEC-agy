import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search, Sparkles } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

function parseArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function Assets({ workspaces = [], activeWorkspace, onRefresh }) {
  const [assets, setAssets] = useState([]);
  const [total, setTotal] = useState(0);
  const [ws, setWs] = useState('');
  const [type, setType] = useState('');
  const [classification, setClassification] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 50;

  const [newVal, setNewVal] = useState('');
  const [newType, setNewType] = useState('endpoint');

  const load = async (overrideOffset = offset) => {
    const params = new URLSearchParams({ limit: String(limit), offset: String(overrideOffset) });
    if (ws) params.set('workspace', ws);
    if (type) params.set('type', type);
    if (classification) params.set('classification', classification);
    if (q.trim()) params.set('q', q.trim());
    const res = await api(`/api/assets?${params.toString()}`);
    setAssets(res.assets || []);
    setTotal(Number(res.total ?? (res.assets || []).length));
  };

  useEffect(() => {
    setOffset(0);
    load(0);
  }, [ws, type, classification]);

  useEffect(() => {
    load(offset);
  }, [offset]);

  const handleSearch = (e) => {
    e.preventDefault();
    setOffset(0);
    load(0);
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    await api('/api/assets', {
      method: 'POST',
      body: { workspace_slug: ws || activeWorkspace || 'example-reference', type: newType, value: newVal },
    });
    setNewVal('');
    await load(0);
    onRefresh?.();
  };

  const handleExtract = async () => {
    await api('/api/traffic/extract', { method: 'POST', body: { workspaceSlug: ws || null } });
    await load(0);
    onRefresh?.();
  };

  const showingFrom = total === 0 ? 0 : offset + 1;
  const showingTo = Math.min(total, offset + assets.length);

  return (
    <div className="andtec-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">Discovered &amp; Scoped Assets ({total})</h2>
          <p className="text-xs text-slate-400">
            Unified asset inventory across scope files, OpenAPI/Next.js/GraphQL imports, and auto-enriched proxy traffic
          </p>
        </div>
        <button
          type="button"
          onClick={handleExtract}
          className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
        >
          <Sparkles className="h-3.5 w-3.5" /> Extract from Traffic
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-6 gap-2">
        <select value={ws} onChange={(e) => setWs(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200">
          <option value="">All Workspaces</option>
          {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.slug}</option>)}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200">
          <option value="">All Types</option>
          {['root_domain', 'wildcard', 'subdomain', 'endpoint', 'graphql_op', 'ip', 'repo'].map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <select value={classification} onChange={(e) => setClassification(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200">
          <option value="">All Classes</option>
          {['first-party', 'api', 'portal', 'graphql', 'repo', 'vendor-oos', 'marketing'].map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <form onSubmit={handleSearch} className="md:col-span-3 flex gap-2">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-slate-500" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search value, CNAME, tech, tags..."
              className="w-full bg-transparent text-xs text-slate-200 focus:outline-none"
            />
          </div>
          <button type="submit" className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-500">
            Filter
          </button>
        </form>
      </div>

      <form onSubmit={handleAdd} className="flex flex-wrap gap-2">
        <select value={newType} onChange={(e) => setNewType(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-xs text-slate-200">
          <option value="endpoint">endpoint</option>
          <option value="subdomain">subdomain</option>
          <option value="root_domain">root_domain</option>
          <option value="graphql_op">graphql_op</option>
          <option value="repo">repo</option>
        </select>
        <input
          required
          value={newVal}
          onChange={(e) => setNewVal(e.target.value)}
          placeholder="Add host, endpoint URL, or GraphQL op..."
          className="flex-1 min-w-[240px] rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 font-mono text-xs text-slate-200"
        />
        <button type="submit" className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white">
          <Plus className="h-3.5 w-3.5" /> Add
        </button>
      </form>

      <div className="overflow-x-auto max-h-[500px]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
              <th className="py-2 pr-3">Workspace</th>
              <th className="py-2 pr-3">Type</th>
              <th className="py-2 pr-3">Value</th>
              <th className="py-2 pr-3">Status</th>
              <th className="py-2 pr-3">Class / Tech / Tags</th>
              <th className="py-2 pr-3">Source</th>
              <th className="py-2">Last Seen</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
            {assets.map((a) => {
              const tech = parseArray(a.tech_json);
              const tags = parseArray(a.tags_json);
              return (
                <tr key={a.id} className="hover:bg-slate-800/35">
                  <td className="py-2 pr-3 text-sky-300">{a.workspace_slug}</td>
                  <td className="py-2 pr-3 text-slate-400">{a.type}</td>
                  <td className="py-2 pr-3 text-slate-100 break-all">
                    <div>{a.value}</div>
                    {a.cname && <div className="text-[10px] text-slate-500">CNAME: {a.cname}</div>}
                  </td>
                  <td className={`py-2 pr-3 ${!a.status_code ? 'text-slate-600' : a.status_code >= 400 ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {a.status_code || '--'}
                  </td>
                  <td className="py-2 pr-3">
                    <div className="flex flex-wrap gap-1">
                      {a.classification && (
                        <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                          {a.classification}
                        </span>
                      )}
                      {tech.slice(0, 3).map((t) => (
                        <span key={t} className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          {t}
                        </span>
                      ))}
                      {tags.slice(0, 4).map((t) => (
                        <span key={t} className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                          {t}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-slate-400">{a.source}</td>
                  <td className="py-2 text-slate-500">{formatTime(a.last_seen_at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination Bar */}
      <div className="flex items-center justify-between border-t border-slate-800 pt-3 text-xs text-slate-400">
        <span className="font-mono">
          Showing {showingFrom}-{showingTo} of {total}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - limit))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Prev
          </button>
          <button
            type="button"
            disabled={offset + limit >= total}
            onClick={() => setOffset(offset + limit)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 disabled:opacity-40"
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
