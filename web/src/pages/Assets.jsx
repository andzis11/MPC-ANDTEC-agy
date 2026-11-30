import React, { useEffect, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

export function Assets({ workspaces = [], activeWorkspace, onRefresh }) {
  const [assets, setAssets] = useState([]);
  const [ws, setWs] = useState('');
  const [type, setType] = useState('');
  const [newVal, setNewVal] = useState('');
  const [newType, setNewType] = useState('endpoint');

  const load = async () => {
    const params = new URLSearchParams();
    if (ws) params.set('workspace', ws);
    if (type) params.set('type', type);
    const res = await api(`/api/assets?${params.toString()}`);
    setAssets(res.assets || []);
  };

  useEffect(() => {
    load();
  }, [ws, type]);

  const handleAdd = async (e) => {
    e.preventDefault();
    await api('/api/assets', {
      method: 'POST',
      body: { workspace_slug: ws || activeWorkspace || 'example-reference', type: newType, value: newVal },
    });
    setNewVal('');
    await load();
    onRefresh?.();
  };

  const handleExtract = async () => {
    await api('/api/traffic/extract', { method: 'POST', body: { workspaceSlug: ws || null } });
    await load();
    onRefresh?.();
  };

  return (
    <div className="andtec-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">Discovered &amp; Scoped Assets ({assets.length})</h2>
          <p className="text-xs text-slate-400">Unified asset graph across scope files and captured proxy traffic</p>
        </div>
        <button
          type="button"
          onClick={handleExtract}
          className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
        >
          <Sparkles className="h-3.5 w-3.5" /> Extract from Traffic
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
        <select value={ws} onChange={(e) => setWs(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200">
          <option value="">All Workspaces</option>
          {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.slug}</option>)}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200">
          <option value="">All Types</option>
          {['root_domain', 'wildcard', 'subdomain', 'endpoint', 'ip', 'repo'].map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <form onSubmit={handleAdd} className="md:col-span-2 flex gap-2">
          <select value={newType} onChange={(e) => setNewType(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-xs text-slate-200">
            <option value="endpoint">endpoint</option>
            <option value="subdomain">subdomain</option>
            <option value="root_domain">root_domain</option>
          </select>
          <input required value={newVal} onChange={(e) => setNewVal(e.target.value)} placeholder="Add host or endpoint URL..." className="flex-1 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 font-mono text-xs text-slate-200" />
          <button type="submit" className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white">
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </form>
      </div>

      <div className="overflow-x-auto max-h-[540px]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
              <th className="py-2 pr-3">Workspace</th>
              <th className="py-2 pr-3">Type</th>
              <th className="py-2 pr-3">Value</th>
              <th className="py-2 pr-3">Source</th>
              <th className="py-2">Last Seen</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
            {assets.map((a) => (
              <tr key={a.id} className="hover:bg-slate-800/35">
                <td className="py-2 pr-3 text-sky-300">{a.workspace_slug}</td>
                <td className="py-2 pr-3 text-slate-400">{a.type}</td>
                <td className="py-2 pr-3 text-slate-100 break-all">{a.value}</td>
                <td className="py-2 pr-3 text-slate-400">{a.source}</td>
                <td className="py-2 text-slate-500">{formatTime(a.last_seen_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
