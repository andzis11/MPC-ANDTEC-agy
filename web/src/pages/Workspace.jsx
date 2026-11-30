import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderPlus, RefreshCw, Search, ShieldCheck, X, XCircle } from 'lucide-react';
import { api } from '../api/client.js';

export function Workspace({ workspaces = [], activeWorkspace, onSelectWorkspace, onRefresh }) {
  const [tab, setTab] = useState('targets');
  const [q, setQ] = useState('');
  const [registry, setRegistry] = useState([]);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [validationResult, setValidationResult] = useState(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLane, setNewLane] = useState('WEB');
  const [newMode, setNewMode] = useState('bug-bounty/VDP');
  const [createErr, setCreateErr] = useState('');

  useEffect(() => {
    api('/api/registry').then((r) => setRegistry(r.entries || [])).catch(() => {});
  }, []);

  const filteredWs = workspaces.filter((w) =>
    !q.trim() ||
    w.slug.toLowerCase().includes(q.toLowerCase()) ||
    (w.lane || '').toLowerCase().includes(q.toLowerCase()),
  );

  const handleInspect = async (slug) => {
    setValidationResult(null);
    const res = await api(`/api/workspaces/${slug}`);
    setSelectedDetail(res.workspace);
  };

  const handleValidate = async (slug) => {
    const res = await api(`/api/workspaces/${slug}/validate`, { method: 'POST' });
    setValidationResult(res);
  };

  const handleSync = async () => {
    await api('/api/workspaces/sync', { method: 'POST' });
    onRefresh?.();
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setCreateErr('');
    try {
      await api('/api/workspaces', {
        method: 'POST',
        body: { name: newName, lane: newLane, mode: newMode },
      });
      setShowCreate(false);
      setNewName('');
      onRefresh?.();
    } catch (err) {
      setCreateErr(err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="andtec-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Canonical Targets &amp; Hunt Registry</h2>
            <p className="text-xs text-slate-400">
              Synced directly from <code className="font-mono text-sky-300">&lt;WORKFLOW_ROOT&gt;/targets/</code> &amp;{' '}
              <code className="font-mono text-sky-300">bugbounty/hunt-registry.jsonl</code>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSync}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-500"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Rescan All
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <FolderPlus className="h-3.5 w-3.5" /> New Workspace
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setTab('targets')}
              className={`rounded-xl px-3 py-1.5 font-medium ${tab === 'targets' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400'}`}
            >
              Targets ({workspaces.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('registry')}
              className={`rounded-xl px-3 py-1.5 font-medium ${tab === 'registry' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400'}`}
            >
              Hunt Registry ({registry.length})
            </button>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 w-64">
            <Search className="h-3.5 w-3.5 text-slate-500" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter workspaces..."
              className="w-full bg-transparent text-xs text-slate-200 focus:outline-none"
            />
          </div>
        </div>

        {tab === 'targets' ? (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Slug</th>
                  <th className="py-2 pr-3">Lane</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">In-Scope</th>
                  <th className="py-2 pr-3">Ledger / PoC</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredWs.map((w) => (
                  <tr key={w.slug} className="hover:bg-slate-800/35">
                    <td className="py-2.5 pr-3 font-mono font-semibold text-slate-100">
                      {w.slug}
                      {activeWorkspace === w.slug && (
                        <span className="ml-2 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">Active</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-slate-300">{w.lane}</td>
                    <td className="py-2.5 pr-3">
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-slate-300">
                        {w.lifecycle_status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-400">
                      {(w.in_scope || []).slice(0, 2).join(', ') || '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-400">
                      {w.ledger_rows} rows · {w.poc_files} poc
                    </td>
                    <td className="py-2.5 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => onSelectWorkspace(w.slug)}
                        className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-500"
                      >
                        Set Active
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInspect(w.slug)}
                        className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-sky-300 hover:border-sky-500"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-4 space-y-2 max-h-[520px] overflow-y-auto">
            {registry.map((entry, idx) => (
              <div key={idx} className="andtec-subcard p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-sky-300">{entry.domain}</span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    {entry.status} · {entry.tanggal}
                  </span>
                </div>
                <p className="text-slate-400">{entry.verdict}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Inspect Workspace Modal */}
      {selectedDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setSelectedDetail(null)}>
          <div className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-700 bg-[#0F1322] p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white font-mono">{selectedDetail.slug}</h3>
                <div className="text-xs text-slate-400">{selectedDetail.path} · {selectedDetail.authorization}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleValidate(selectedDetail.slug)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <ShieldCheck className="h-3.5 w-3.5" /> Validate (project_check.py)
                </button>
                <button type="button" onClick={() => setSelectedDetail(null)} className="text-slate-400 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {validationResult && (
              <div className={`rounded-xl border p-3 text-xs font-mono ${validationResult.passed ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-rose-500/40 bg-rose-500/10 text-rose-200'}`}>
                <div className="flex items-center gap-1.5 font-semibold">
                  {validationResult.passed ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {validationResult.output}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase text-slate-400">PROJECT.md</div>
                <pre className="h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300 whitespace-pre-wrap">
                  {selectedDetail.project_md || '(missing PROJECT.md)'}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase text-slate-400">scope.md</div>
                <pre className="h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300 whitespace-pre-wrap">
                  {selectedDetail.scope_md || '(no scope.md)'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* New Workspace Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setShowCreate(false)}>
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0F1322] p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Scaffold Canonical Target (new-target.py)</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Program slug (e.g. acme-bounty)"
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <select value={newLane} onChange={(e) => setNewLane(e.target.value)} className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100">
                {['WEB', 'BLOCKCHAIN', 'MOBILE', 'CLOUD', 'PENTEST'].map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
              <select value={newMode} onChange={(e) => setNewMode(e.target.value)} className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100">
                {['bug-bounty/VDP', 'pentest/red-team', 'source-only/pre-production'].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            {createErr && <div className="text-xs text-rose-400">{createErr}</div>}
            <button type="submit" className="w-full rounded-xl bg-sky-600 py-2 text-xs font-semibold text-white hover:bg-sky-500">
              Create &amp; Validate
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
