import React, { useEffect, useState } from 'react';
import { RefreshCw, ScrollText } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

export function LlmRecordings() {
  const [recordings, setRecordings] = useState([]);
  const [selectedId, setSelectedId] = useState(null);

  const load = () => {
    api('/api/llm/recordings').then((r) => setRecordings(r.recordings || [])).catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  const selected = recordings.find((r) => r.id === selectedId) || null;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div className="andtec-card xl:col-span-6 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ScrollText className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">LLM Call Recordings ({recordings.length})</h2>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1 text-xs text-slate-300 hover:border-sky-500"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        {recordings.length === 0 ? (
          <div className="andtec-subcard p-6 text-center text-xs text-slate-400">
            No LLM API calls recorded yet. Send a message in Chat or test an LLM provider to log prompts, responses, and token usage.
          </div>
        ) : (
          <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
            {recordings.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedId(r.id)}
                className={`andtec-subcard w-full p-3 text-left text-xs font-mono transition ${
                  selectedId === r.id ? 'border-sky-500/60 bg-sky-500/10' : 'hover:border-slate-600'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sky-300 font-semibold">
                    {r.model} · {r.agent_id || 'default'}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      r.status === 'ok' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                  <span>In:{r.input_tokens} Cache:{r.cached_tokens} Out:{r.output_tokens}</span>
                  <span>{r.latency_ms}ms · {formatTime(r.created_at)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="andtec-card xl:col-span-6 p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white">Recording Inspector</h3>
        {!selected ? (
          <div className="text-xs text-slate-500">Select an LLM call recording to inspect prompt messages and raw response.</div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="font-mono text-[11px] text-slate-400">
              ID: {selected.id} · Workspace: {selected.workspace_slug || 'global'} · {selected.latency_ms}ms
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase text-slate-400">Prompt Messages</div>
              <pre className="max-h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300 whitespace-pre-wrap">
                {JSON.stringify(JSON.parse(selected.prompt_json || '[]'), null, 2)}
              </pre>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase text-slate-400">Raw Response</div>
              <pre className="max-h-64 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200 whitespace-pre-wrap">
                {JSON.stringify(JSON.parse(selected.response_json || '{}'), null, 2)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
