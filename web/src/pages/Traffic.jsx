import React, { useEffect, useState } from 'react';
import { AlertTriangle, Download, Lock, RefreshCw, Search, Sparkles, Trash2 } from 'lucide-react';
import { api, formatBytes, formatTime } from '../api/client.js';

export function Traffic({ activeWorkspace, proxyStatus, onOpenTraffic, onRefresh }) {
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState('');
  const [method, setMethod] = useState('');
  const [statusClass, setStatusClass] = useState('');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '200' });
      if (q) params.set('q', q);
      if (method) params.set('method', method);
      if (statusClass) params.set('statusClass', statusClass);
      const res = await api(`/api/traffic?${params.toString()}`);
      setRows(res.traffic || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [method, statusClass]);

  const handleExtract = async () => {
    const res = await api('/api/traffic/extract', {
      method: 'POST',
      body: { workspaceSlug: activeWorkspace || null },
    });
    setNotice(`Extracted ${res.added} new assets (${res.total} total).`);
    onRefresh?.();
  };

  const handleClear = async () => {
    await api('/api/traffic', { method: 'DELETE' });
    setRows([]);
    onRefresh?.();
  };

  const handleResume = async () => {
    await api('/api/proxy/resume', { method: 'POST', body: {} });
    setNotice('Cleared WAF pause flags on recording proxy.');
    onRefresh?.();
  };

  const handleToggleMitm = async () => {
    const next = !proxyStatus?.mitmEnabled;
    await api('/api/proxy/config', { method: 'POST', body: { mitmEnabled: next } });
    setNotice(next ? 'In-scope HTTPS MITM interception enabled.' : 'HTTPS MITM disabled (transparent tunnel passthrough).');
    onRefresh?.();
  };

  return (
    <div className="space-y-4">
      {proxyStatus?.pausedHosts?.length > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <span>
              WAF/Rate-Limit burst triggered <strong>Paused</strong> state on:{' '}
              <code className="font-mono">{proxyStatus.pausedHosts.join(', ')}</code>
            </span>
          </div>
          <button
            type="button"
            onClick={handleResume}
            className="rounded-lg bg-amber-500/20 px-3 py-1 font-semibold hover:bg-amber-500/30"
          >
            Resume Hosts
          </button>
        </div>
      )}

      <div className="andtec-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Recording HTTP / HTTPS MITM Proxy (:{proxyStatus?.port || 9788})</h2>
            <p className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
              <span>
                Scope Guard:{' '}
                <span className="font-mono text-sky-300">{proxyStatus?.activeWorkspaceSlug || 'loopback/strict'}</span>
              </span>
              {proxyStatus?.activeMaxRps > 0 && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                  Rate Limit: {proxyStatus.activeMaxRps} req/s
                </span>
              )}
              {proxyStatus?.activeCustomHeadersCount > 0 && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                  Auto-Headers: {proxyStatus.activeCustomHeadersCount}
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleMitm}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                proxyStatus?.mitmEnabled
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              MITM In-Scope: {proxyStatus?.mitmEnabled ? 'ON' : 'OFF'}
            </button>
            <a
              href="/api/proxy/ca.pem"
              download="andtec-root-ca.pem"
              title={proxyStatus?.caFingerprint ? `Root CA SHA-256: ${proxyStatus.caFingerprint}` : 'Download Local Root CA'}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-500"
            >
              <Download className="h-3.5 w-3.5 text-sky-400" /> CA (.pem)
            </a>
            <button
              type="button"
              onClick={handleExtract}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
            >
              <Sparkles className="h-3.5 w-3.5" /> Extract Assets
            </button>
            <button
              type="button"
              onClick={load}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" /> Clear
            </button>
          </div>
        </div>

        {notice && <div className="mt-2 text-xs text-emerald-300 font-mono">{notice}</div>}

        <div className="mt-3 flex flex-wrap gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              load();
            }}
            className="flex flex-1 min-w-[220px] items-center gap-2 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5"
          >
            <Search className="h-3.5 w-3.5 text-slate-500" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search host, path, URL, ID and press Enter..."
              className="w-full bg-transparent text-xs text-slate-200 focus:outline-none"
            />
          </form>
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200"
          >
            <option value="">All Methods</option>
            {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT'].map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <select
            value={statusClass}
            onChange={(e) => setStatusClass(e.target.value)}
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5 text-xs text-slate-200"
          >
            <option value="">All Statuses</option>
            <option value="2xx">2xx</option>
            <option value="3xx">3xx</option>
            <option value="4xx">4xx</option>
            <option value="5xx">5xx</option>
          </select>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Method</th>
                <th className="py-2 pr-3">Host</th>
                <th className="py-2 pr-3">Path</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Size</th>
                <th className="py-2 pr-3">Flags</th>
                <th className="py-2">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-500">Loading traffic...</td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-500">
                    No traffic captured yet. Example: curl --cacert data/ca/andtec-root-ca.cert.pem --proxy http://127.0.0.1:9788 https://app.target.test/
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => onOpenTraffic(r.id)}
                    className="cursor-pointer hover:bg-sky-500/10 transition"
                  >
                    <td className="py-2 pr-3 text-slate-400">{r.id.slice(-10)}</td>
                    <td className="py-2 pr-3 font-semibold text-sky-300">{r.method}</td>
                    <td className="py-2 pr-3 text-slate-200">{r.host}</td>
                    <td className="py-2 pr-3 max-w-xs truncate text-slate-400">{r.path}</td>
                    <td className={`py-2 pr-3 ${r.status_code >= 400 ? 'text-rose-400' : 'text-emerald-400'}`}>
                      {r.status_code}
                    </td>
                    <td className="py-2 pr-3 text-slate-400">{formatBytes(r.res_bytes)}</td>
                    <td className="py-2 pr-3 space-x-1">
                      {r.mitm_flag === 1 && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">MITM</span>
                      )}
                      {r.method === 'CONNECT' && r.in_scope_flag === 1 && (
                        <span className="rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] text-slate-300">Tunnel</span>
                      )}
                      {r.paused_flag === 1 && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">Paused</span>
                      )}
                      {r.in_scope_flag === 0 && (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">Blocked</span>
                      )}
                      {r.replayed_from && (
                        <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">Replay</span>
                      )}
                    </td>
                    <td className="py-2 text-slate-500">{formatTime(r.created_at)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
