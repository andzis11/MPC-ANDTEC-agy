import React, { useEffect, useState } from 'react';
import { Play, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { api, formatBytes, formatTime } from '../api/client.js';

export function TrafficDrawer({
  trafficId,
  activeWorkspace,
  onClose,
  onReplayed,
  onCreatedFinding,
}) {
  const [detail, setDetail] = useState(null);
  const [tab, setTab] = useState('response');
  const [loading, setLoading] = useState(false);
  const [replayMethod, setReplayMethod] = useState('GET');
  const [replayUrl, setReplayUrl] = useState('');
  const [replayBody, setReplayBody] = useState('');
  const [replaying, setReplaying] = useState(false);
  const [binding, setBinding] = useState(false);
  const [findingTitle, setFindingTitle] = useState('');
  const [autoRedact, setAutoRedact] = useState(true);
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    if (!trafficId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    setFeedback('');
    api(`/api/traffic/${encodeURIComponent(trafficId)}`)
      .then((res) => {
        const t = res.traffic;
        setDetail(t);
        setReplayMethod(t.method || 'GET');
        setReplayUrl(t.url || '');
        setReplayBody(t.req_body || '');
        setFindingTitle(`Candidate issue on ${t.method} ${t.path}`);
      })
      .catch((err) => setFeedback(err.message))
      .finally(() => setLoading(false));
  }, [trafficId]);

  if (!trafficId) return null;

  const handleReplay = async () => {
    setReplaying(true);
    setFeedback('');
    try {
      const res = await api(`/api/traffic/${encodeURIComponent(trafficId)}/replay`, {
        method: 'POST',
        body: {
          method: replayMethod,
          url: replayUrl,
          body: replayBody,
        },
      });
      setDetail(res.traffic);
      setFeedback(`Replayed cleanly -> HTTP ${res.traffic.status_code} (${res.traffic.id})`);
      onReplayed?.(res.traffic);
    } catch (err) {
      setFeedback(`Replay blocked/failed: ${err.message}`);
    } finally {
      setReplaying(false);
    }
  };

  const handleBindFinding = async () => {
    setBinding(true);
    setFeedback('');
    try {
      const res = await api('/api/findings', {
        method: 'POST',
        body: {
          workspace_slug: detail?.workspace_slug || activeWorkspace || 'example-reference',
          title: findingTitle || `HTTP ${detail?.status_code} on ${detail?.path}`,
          severity: 'medium',
          state: 'candidate',
          summary: `Captured via proxy (${detail?.method} ${detail?.url} -> ${detail?.status_code})`,
          evidence_kind: 'traffic',
          evidence_ref: detail?.id,
          redact: autoRedact,
        },
      });
      setFeedback(`Bound to candidate finding ${res.finding.id}`);
      onCreatedFinding?.(res.finding);
    } catch (err) {
      setFeedback(`Failed to bind finding: ${err.message}`);
    } finally {
      setBinding(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs" onClick={onClose}>
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l border-slate-800 bg-[#0E1220] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-semibold text-sky-300">ID {trafficId}</span>
              {detail?.in_scope_flag === 1 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                  <ShieldCheck className="h-3 w-3" /> In Scope
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-300">
                  <ShieldAlert className="h-3 w-3" /> Blocked
                </span>
              )}
              {detail?.paused_flag === 1 && (
                <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] text-amber-300">
                  Paused / WAF
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate font-mono text-xs text-slate-400">{detail?.url || 'Loading...'}</div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-2 text-xs">
          <div className="flex gap-1">
            {['response', 'request', 'replay', 'bind'].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`rounded-lg px-2.5 py-1 capitalize transition ${
                  tab === t ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          {detail && (
            <div className="font-mono text-[11px] text-slate-400">
              {detail.status_code} · {formatBytes(detail.res_bytes)} · {detail.duration_ms}ms · {formatTime(detail.created_at)}
            </div>
          )}
        </div>

        {feedback && (
          <div className="mx-5 mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
            {feedback}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5 text-xs">
          {loading || !detail ? (
            <div className="text-slate-500">Loading captured transaction...</div>
          ) : tab === 'response' ? (
            <div className="space-y-4">
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Response Headers</div>
                <pre className="max-h-48 overflow-auto rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[11px] text-slate-300">
                  {JSON.stringify(JSON.parse(detail.res_headers_json || '{}'), null, 2)}
                </pre>
              </div>
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Response Body</div>
                <pre className="max-h-96 overflow-auto rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[11px] text-emerald-200 whitespace-pre-wrap break-all">
                  {detail.res_body || '(empty body)'}
                </pre>
              </div>
            </div>
          ) : tab === 'request' ? (
            <div className="space-y-4">
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Request Headers</div>
                <pre className="max-h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[11px] text-slate-300">
                  {JSON.stringify(JSON.parse(detail.req_headers_json || '{}'), null, 2)}
                </pre>
              </div>
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Request Body</div>
                <pre className="max-h-80 overflow-auto rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[11px] text-sky-200 whitespace-pre-wrap break-all">
                  {detail.req_body || '(empty body)'}
                </pre>
              </div>
            </div>
          ) : tab === 'replay' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-4 gap-2">
                <select
                  value={replayMethod}
                  onChange={(e) => setReplayMethod(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-slate-100"
                >
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
                <input
                  value={replayUrl}
                  onChange={(e) => setReplayUrl(e.target.value)}
                  className="col-span-3 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
              <textarea
                rows={8}
                value={replayBody}
                onChange={(e) => setReplayBody(e.target.value)}
                placeholder="Optional request body..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100"
              />
              <button
                type="button"
                disabled={replaying || detail.method === 'CONNECT'}
                onClick={handleReplay}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {replaying ? 'Replaying...' : 'Send Replay Request'}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-slate-400">
                Create a candidate finding in workspace{' '}
                <span className="font-mono text-sky-300">{detail.workspace_slug || activeWorkspace || 'example-reference'}</span>{' '}
                with this traffic ID bound as receipt.
              </p>
              <input
                value={findingTitle}
                onChange={(e) => setFindingTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRedact}
                  onChange={(e) => setAutoRedact(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-950"
                />
                <span>Auto-redact Cookie, Authorization, JWT, and API keys in bound receipt</span>
              </label>
              <button
                type="button"
                disabled={binding}
                onClick={handleBindFinding}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {binding ? 'Binding...' : 'Create Candidate Finding + Bind Receipt'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
