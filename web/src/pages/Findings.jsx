import React, { useEffect, useState } from 'react';
import { Calculator, CheckCircle2, FileDown, Link2, Plus, Save, ShieldCheck, Trash2, X } from 'lucide-react';
import { api } from '../api/client.js';

const SEV_BADGE = {
  critical: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  high: 'bg-orange-500/20 text-orange-300 border-orange-500/40',
  medium: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  low: 'bg-slate-600/30 text-slate-300 border-slate-600/50',
  info: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
};

export function Findings({ workspaces = [], activeWorkspace, initialSeverity = '', onRefresh }) {
  const [findings, setFindings] = useState([]);
  const [severity, setSeverity] = useState(initialSeverity);
  const [stateFilter, setStateFilter] = useState('');
  const [wsFilter, setWsFilter] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSev, setNewSev] = useState('medium');
  const [newCwe, setNewCwe] = useState('');
  const [newSummary, setNewSummary] = useState('');

  const [cvssVector, setCvssVector] = useState('CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N');
  const [cvssRes, setCvssRes] = useState(null);
  const [gateWs, setGateWs] = useState(activeWorkspace || 'example-reference');
  const [gateOut, setGateOut] = useState(null);

  // Detail & Evidence Workbench Drawer
  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [recentTraffic, setRecentTraffic] = useState([]);
  const [recentOob, setRecentOob] = useState([]);
  const [evKind, setEvKind] = useState('traffic');
  const [evRef, setEvRef] = useState('');
  const [evExcerpt, setEvExcerpt] = useState('');
  const [drawerMsg, setDrawerMsg] = useState('');

  useEffect(() => {
    setSeverity(initialSeverity || '');
  }, [initialSeverity]);

  useEffect(() => {
    if (activeWorkspace) setGateWs(activeWorkspace);
  }, [activeWorkspace]);

  const load = async () => {
    const params = new URLSearchParams();
    if (severity) params.set('severity', severity);
    if (stateFilter) params.set('state', stateFilter);
    if (wsFilter) params.set('workspace', wsFilter);
    const res = await api(`/api/findings?${params.toString()}`);
    const list = res.findings || [];
    setFindings(list);
    if (selectedId) {
      const match = list.find((f) => f.id === selectedId);
      if (match) {
        setEditForm({ ...match });
      }
    }
  };

  useEffect(() => {
    load();
  }, [severity, stateFilter, wsFilter]);

  const openDetail = async (finding) => {
    setSelectedId(finding.id);
    setEditForm({ ...finding });
    setDrawerMsg('');
    try {
      const [tRes, oRes] = await Promise.all([api('/api/traffic?limit=25'), api('/api/oob/hits')]);
      setRecentTraffic(tRes.traffic || []);
      setRecentOob(oRes.hits || []);
    } catch {
      // ignore
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    await api('/api/findings', {
      method: 'POST',
      body: {
        workspace_slug: wsFilter || activeWorkspace || 'example-reference',
        title: newTitle,
        severity: newSev,
        cwe: newCwe,
        summary: newSummary,
      },
    });
    setShowAdd(false);
    setNewTitle('');
    setNewSummary('');
    await load();
    onRefresh?.();
  };

  const handleSaveDetail = async () => {
    if (!editForm) return;
    setDrawerMsg('');
    await api(`/api/findings/${editForm.id}`, {
      method: 'PATCH',
      body: {
        title: editForm.title,
        vuln_class: editForm.vuln_class,
        cwe: editForm.cwe,
        severity: editForm.severity,
        cvss_vector: editForm.cvss_vector,
        cvss_score: editForm.cvss_score ? Number(editForm.cvss_score) : null,
        state: editForm.state,
        summary: editForm.summary,
        poc_command: editForm.poc_command,
      },
    });
    setDrawerMsg('Saved finding changes.');
    await load();
    onRefresh?.();
  };

  const handleAutoScoreDetail = async () => {
    if (!editForm?.cvss_vector) return;
    try {
      const res = await api('/api/findings/cvss', { method: 'POST', body: { vector: editForm.cvss_vector } });
      const score = Number(res.base_score ?? res.score);
      const sev = String(res.severity || editForm.severity).toLowerCase();
      setEditForm((prev) => ({
        ...prev,
        cvss_score: score,
        severity: sev === 'informational' ? 'info' : sev,
      }));
      setDrawerMsg(`CVSS computed: ${score} (${res.severity})`);
    } catch (err) {
      setDrawerMsg(`CVSS error: ${err.message}`);
    }
  };

  const handleBindEvidence = async (e) => {
    e.preventDefault();
    if (!editForm || !evRef) return;
    await api(`/api/findings/${editForm.id}/evidence`, {
      method: 'POST',
      body: { kind: evKind, ref_id: evRef, excerpt: evExcerpt },
    });
    setEvRef('');
    setEvExcerpt('');
    setDrawerMsg('Bound evidence receipt.');
    await load();
    onRefresh?.();
  };

  const handleDeleteEvidence = async (evId) => {
    if (!editForm) return;
    await api(`/api/findings/${editForm.id}/evidence/${evId}`, { method: 'DELETE' });
    await load();
    onRefresh?.();
  };

  const handleExportMarkdown = async () => {
    if (!editForm) return;
    try {
      const res = await api(`/api/findings/${editForm.id}/export`, { method: 'POST' });
      setDrawerMsg(`Exported to ${res.relPath}`);
      await load();
      onRefresh?.();
    } catch (err) {
      setDrawerMsg(`Export failed: ${err.message}`);
    }
  };

  const handleCvss = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/findings/cvss', { method: 'POST', body: { vector: cvssVector } });
      setCvssRes(res);
    } catch (err) {
      setCvssRes({ error: err.message });
    }
  };

  const handleReportGate = async () => {
    try {
      const res = await api('/api/findings/report-gate', { method: 'POST', body: { workspaceSlug: gateWs } });
      setGateOut(res);
      await load();
      onRefresh?.();
    } catch (err) {
      setGateOut({ passed: false, output: err.message });
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Tools Row: CVSS & Report Gate */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form onSubmit={handleCvss} className="andtec-card p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Calculator className="h-4 w-4 text-sky-400" />
            <span>CVSS Calculator (cvss_calc.py)</span>
          </div>
          <div className="flex gap-2">
            <input
              value={cvssVector}
              onChange={(e) => setCvssVector(e.target.value)}
              className="flex-1 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 font-mono text-xs text-slate-200"
            />
            <button type="submit" className="rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500">
              Calculate
            </button>
          </div>
          {cvssRes && (
            <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-300">
              {cvssRes.error ? cvssRes.error : `Score: ${cvssRes.base_score ?? cvssRes.score} · Severity: ${cvssRes.severity}`}
            </div>
          )}
        </form>

        <div className="andtec-card p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Pre-Submit Report Gate (report_gate.py)</span>
          </div>
          <div className="flex gap-2">
            <select
              value={gateWs}
              onChange={(e) => setGateWs(e.target.value)}
              className="flex-1 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200"
            >
              {workspaces.map((w) => (
                <option key={w.slug} value={w.slug}>{w.slug}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleReportGate}
              className="rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Run Report Gate
            </button>
          </div>
          {gateOut && (
            <div className={`rounded-lg border px-3 py-2 font-mono text-xs max-h-28 overflow-auto whitespace-pre-wrap ${gateOut.passed ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-rose-500/40 bg-rose-500/10 text-rose-200'}`}>
              {gateOut.passed && <CheckCircle2 className="h-3.5 w-3.5 inline mr-1.5" />}
              {gateOut.output}
            </div>
          )}
        </div>
      </div>

      {/* Findings List */}
      <div className="andtec-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">Findings Workbench ({findings.length})</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select value={wsFilter} onChange={(e) => setWsFilter(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-slate-200">
              <option value="">All Workspaces</option>
              {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.slug}</option>)}
            </select>
            <select value={severity} onChange={(e) => setSeverity(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-slate-200">
              <option value="">All Severities</option>
              {['critical', 'high', 'medium', 'low', 'info'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-slate-200">
              <option value="">All States</option>
              {['confirmed', 'reproduced', 'candidate', 'duplicate', 'false_positive'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <button
              type="button"
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-500"
            >
              <Plus className="h-3.5 w-3.5" /> Add Finding
            </button>
          </div>
        </div>

        <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
          {findings.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => openDetail(f)}
              className="andtec-subcard w-full p-3.5 text-left text-xs space-y-1.5 hover:border-sky-500/50 transition"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${SEV_BADGE[f.severity] || SEV_BADGE.info}`}>
                    {f.severity}{f.cvss_score ? ` · ${f.cvss_score}` : ''}
                  </span>
                  <span className="font-semibold text-slate-100 truncate">{f.title}</span>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  {f.cwe && <span className="text-sky-300">{f.cwe}</span>}
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">{f.state}</span>
                  <span className="text-slate-500">{f.workspace_slug}</span>
                </div>
              </div>
              {f.summary && <p className="text-slate-400 line-clamp-2">{f.summary}</p>}
              <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-500">
                {f.file_path && <span>File: {f.file_path}</span>}
                {f.gate_status && <span className="text-emerald-300">{f.gate_status}</span>}
                {f.evidence?.length > 0 && <span className="text-sky-300">{f.evidence.length} bound receipt(s)</span>}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Add Finding Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setShowAdd(false)}>
          <form onSubmit={handleCreate} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0F1322] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Record Candidate Finding</h3>
              <button type="button" onClick={() => setShowAdd(false)} className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>
            <input required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Finding title" className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100" />
            <div className="grid grid-cols-2 gap-2">
              <select value={newSev} onChange={(e) => setNewSev(e.target.value)} className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100">
                {['critical', 'high', 'medium', 'low', 'info'].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <input value={newCwe} onChange={(e) => setNewCwe(e.target.value)} placeholder="CWE-639" className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100" />
            </div>
            <textarea rows={4} value={newSummary} onChange={(e) => setNewSummary(e.target.value)} placeholder="Summary & PoC notes..." className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-100" />
            <button type="submit" className="w-full rounded-xl bg-sky-600 py-2 text-xs font-semibold text-white hover:bg-sky-500">Save Finding</button>
          </form>
        </div>
      )}

      {/* Finding Detail & Evidence Drawer */}
      {selectedId && editForm && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs" onClick={() => setSelectedId(null)}>
          <div
            className="flex h-full w-full max-w-2xl flex-col border-l border-slate-800 bg-[#0E1220] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="min-w-0">
                <div className="font-mono text-xs font-semibold text-sky-300">
                  {editForm.id} · {editForm.workspace_slug}
                </div>
                <div className="truncate text-sm font-semibold text-white">{editForm.title}</div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportMarkdown}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
                >
                  <FileDown className="h-3.5 w-3.5 shrink-0" /> Export MD
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {drawerMsg && (
              <div className="mx-5 mt-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 font-mono text-xs text-emerald-200">
                {drawerMsg}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="space-y-2.5">
                <input
                  value={editForm.title}
                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <select
                    value={editForm.severity}
                    onChange={(e) => setEditForm({ ...editForm, severity: e.target.value })}
                    className="rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  >
                    {['critical', 'high', 'medium', 'low', 'info'].map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <select
                    value={editForm.state}
                    onChange={(e) => setEditForm({ ...editForm, state: e.target.value })}
                    className="rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  >
                    {['candidate', 'confirmed', 'reproduced', 'duplicate', 'false_positive'].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <input
                    value={editForm.cwe || ''}
                    onChange={(e) => setEditForm({ ...editForm, cwe: e.target.value })}
                    placeholder="CWE-639"
                    className="rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-slate-100"
                  />
                  <input
                    value={editForm.vuln_class || ''}
                    onChange={(e) => setEditForm({ ...editForm, vuln_class: e.target.value })}
                    placeholder="Class (e.g. IDOR)"
                    className="rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                </div>

                <div className="flex gap-2">
                  <input
                    value={editForm.cvss_vector || ''}
                    onChange={(e) => setEditForm({ ...editForm, cvss_vector: e.target.value })}
                    placeholder="CVSS:3.1/AV:N/AC:L/..."
                    className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={handleAutoScoreDetail}
                    className="rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-500/25"
                  >
                    Auto-Score
                  </button>
                </div>

                <textarea
                  rows={4}
                  value={editForm.summary || ''}
                  onChange={(e) => setEditForm({ ...editForm, summary: e.target.value })}
                  placeholder="Root cause, impact, and verification summary..."
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-slate-100"
                />

                <input
                  value={editForm.poc_command || ''}
                  onChange={(e) => setEditForm({ ...editForm, poc_command: e.target.value })}
                  placeholder="PoC command (e.g. python3 poc/poc_idor.py)"
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
                />

                <button
                  type="button"
                  onClick={handleSaveDetail}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500"
                >
                  <Save className="h-3.5 w-3.5" /> Save Changes
                </button>
              </div>

              {/* Evidence Receipts */}
              <div className="border-t border-slate-800 pt-4 space-y-3">
                <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                  <Link2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>Bound Evidence Receipts ({editForm.evidence?.length || 0})</span>
                </div>

                <form onSubmit={handleBindEvidence} className="andtec-subcard p-3 space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={evKind}
                      onChange={(e) => {
                        setEvKind(e.target.value);
                        setEvRef('');
                      }}
                      className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-slate-200"
                    >
                      <option value="traffic">Traffic ID</option>
                      <option value="oob">OOB Hit ID</option>
                      <option value="file">Artifact Path</option>
                      <option value="note">Note</option>
                    </select>
                    {evKind === 'traffic' && recentTraffic.length > 0 ? (
                      <select
                        value={evRef}
                        onChange={(e) => setEvRef(e.target.value)}
                        className="col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 font-mono text-slate-200"
                      >
                        <option value="">Pick captured traffic request...</option>
                        {recentTraffic.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.id} · {t.method} {t.host}{t.path} ({t.status_code})
                          </option>
                        ))}
                      </select>
                    ) : evKind === 'oob' && recentOob.length > 0 ? (
                      <select
                        value={evRef}
                        onChange={(e) => setEvRef(e.target.value)}
                        className="col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 font-mono text-slate-200"
                      >
                        <option value="">Pick OOB hit...</option>
                        {recentOob.map((h) => (
                          <option key={h.id} value={String(h.id)}>
                            #{h.id} · {h.method} /t/{h.token} ({h.remote_ip})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={evRef}
                        onChange={(e) => setEvRef(e.target.value)}
                        placeholder="Reference ID or file path..."
                        className="col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-slate-200"
                      />
                    )}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={evExcerpt}
                      onChange={(e) => setEvExcerpt(e.target.value)}
                      placeholder="Optional excerpt note (auto-filled for traffic/OOB if blank)"
                      className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-slate-200"
                    />
                    <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 font-semibold text-white">
                      Bind
                    </button>
                  </div>
                </form>

                <div className="space-y-2">
                  {(editForm.evidence || []).map((ev) => (
                    <div key={ev.id} className="andtec-subcard p-2.5 font-mono text-[11px] space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-sky-300 font-semibold">[{ev.kind}] {ev.ref_id}</span>
                        <button
                          type="button"
                          onClick={() => handleDeleteEvidence(ev.id)}
                          className="text-rose-400 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {ev.excerpt && (
                        <pre className="rounded bg-slate-950 p-2 text-[10px] text-slate-300 whitespace-pre-wrap break-all">
                          {ev.excerpt}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
