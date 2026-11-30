import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Send,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { api, formatTime } from '../api/client.js';
import { MarkdownMessage } from '../components/MarkdownMessage.jsx';
import { SearchableModelPicker } from '../components/SearchableModelPicker.jsx';

function ToolReceipts({ steps = [] }) {
  const [openIdx, setOpenIdx] = useState(null);
  if (!steps || steps.length === 0) return null;

  return (
    <div className="mb-2.5 space-y-1.5 border-b border-slate-800/80 pb-2.5">
      <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-slate-400">
        <Wrench className="h-3 w-3 text-sky-400" />
        <span>Tool Executions ({steps.length})</span>
      </div>
      <div className="space-y-1">
        {steps.map((s, idx) => {
          const isOpen = openIdx === idx;
          const badgeCls =
            s.status === 'done'
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
              : s.status === 'blocked'
              ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
              : 'bg-rose-500/15 text-rose-300 border-rose-500/35';
          return (
            <div key={s.id || idx} className="rounded-lg border border-slate-800 bg-[#0B0F1C]">
              <button
                type="button"
                onClick={() => setOpenIdx(isOpen ? null : idx)}
                className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px]"
              >
                <span className="flex items-center gap-1.5 truncate text-slate-200">
                  {isOpen ? <ChevronDown className="h-3 w-3 text-slate-500" /> : <ChevronRight className="h-3 w-3 text-slate-500" />}
                  <span className="font-semibold text-sky-300">{s.tool}</span>
                  <span className="text-slate-400 truncate">{s.summary}</span>
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] ${badgeCls}`}>{s.status}</span>
                  <span className="text-[10px] text-slate-500">{s.durationMs || 0}ms</span>
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-slate-800/80 p-2.5 space-y-1.5 font-mono text-[10px]">
                  <div className="text-slate-500">Args: {JSON.stringify(s.args || {})}</div>
                  <pre className="max-h-48 overflow-auto rounded bg-slate-950 p-2 text-emerald-200 whitespace-pre-wrap break-all">
                    {s.resultPreview || '(no output)'}
                  </pre>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Chat({
  activeWorkspace,
  agents = [],
  agentSteps = [],
  onClearSteps,
  onRefresh,
}) {
  const [messages, setMessages] = useState([]);
  const [providers, setProviders] = useState([]);
  const [agentId, setAgentId] = useState('main-agent');
  const [providerId, setProviderId] = useState('');
  const [modelOverride, setModelOverride] = useState('');
  const [allowTools, setAllowTools] = useState(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);

  const load = async () => {
    const [cRes, pRes] = await Promise.all([api('/api/chat'), api('/api/llm/providers')]);
    setMessages(cRes.messages || []);
    setProviders(pRes.providers || []);
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending, agentSteps.length]);

  const selectedAgent = agents.find((a) => a.id === agentId);
  const defaultProvider = providers.find((p) => p.is_default === 1) || providers[0] || null;
  const resolvedProvider = useMemo(() => {
    if (providerId) return providers.find((p) => p.id === providerId) || null;
    if (selectedAgent?.provider_id) return providers.find((p) => p.id === selectedAgent.provider_id) || defaultProvider;
    return defaultProvider;
  }, [providerId, providers, selectedAgent, defaultProvider]);

  const availableModels = resolvedProvider?.models || [];
  const effectiveModelLabel = modelOverride || selectedAgent?.model_override || resolvedProvider?.model || '(none)';

  const handleRefreshModels = async () => {
    if (!resolvedProvider?.id) return;
    await api(`/api/llm/providers/${resolvedProvider.id}/models`, { method: 'POST' });
    const pRes = await api('/api/llm/providers');
    setProviders(pRes.providers || []);
  };

  const handleSend = async (e) => {
    e.preventDefault();
    if (!text.trim() || sending) return;
    const msgText = text;
    setText('');
    onClearSteps?.();
    setSending(true);
    try {
      await api('/api/chat', {
        method: 'POST',
        body: {
          workspace_slug: activeWorkspace || null,
          agent_id: agentId,
          provider_id: providerId || null,
          model: modelOverride || null,
          content: msgText,
          sender: 'operator',
          invokeLlm: true,
          allowTools,
        },
      });
      await load();
      onRefresh?.();
    } finally {
      setSending(false);
      onClearSteps?.();
    }
  };

  const handleClear = async () => {
    await api('/api/chat', { method: 'DELETE' });
    await load();
    onRefresh?.();
  };

  return (
    <div className="andtec-card flex h-[calc(100vh-170px)] flex-col p-5">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-sky-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">Swarm Agent Chat</h2>
            <div className="text-[11px] font-mono text-slate-400">
              Active: {resolvedProvider ? `${resolvedProvider.name} · ${effectiveModelLabel}` : 'No LLM provider configured'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setAllowTools((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 font-mono text-[11px] transition ${
              allowTools
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-700 bg-[#0B0E17] text-slate-400'
            }`}
          >
            <Wrench className="h-3 w-3" />
            Tools: {allowTools ? 'ON' : 'OFF'}
          </button>

          <select
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            aria-label="Target agent"
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-slate-200"
          >
            {agents.length === 0 && <option value="main-agent">Main Agent</option>}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>

          <select
            value={providerId}
            onChange={(e) => {
              setProviderId(e.target.value);
              setModelOverride('');
            }}
            aria-label="LLM provider override"
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-2.5 py-1.5 text-slate-200"
          >
            <option value="">
              Agent Default ({selectedAgent?.provider_id
                ? providers.find((p) => p.id === selectedAgent.provider_id)?.name || 'Assigned'
                : defaultProvider?.name || 'None'})
            </option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>

          <SearchableModelPicker
            value={modelOverride}
            onChange={setModelOverride}
            models={availableModels}
            allowDefault
            defaultLabel={`Default (${selectedAgent?.model_override || resolvedProvider?.model || 'auto'})`}
            onRefresh={resolvedProvider ? handleRefreshModels : null}
            className="w-64"
          />

          <button
            type="button"
            onClick={handleClear}
            title="Clear chat history"
            className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Message Stream */}
      <div className="flex-1 overflow-y-auto py-4 space-y-2.5 pr-1">
        {messages.length === 0 ? (
          <div className="text-center text-xs text-slate-500 pt-12">
            Select an agent, searchable model, and tool mode above, then ask about scope, traffic, OOB tokens, CVSS, or recon on{' '}
            <code className="text-sky-300">{activeWorkspace || 'this workspace'}</code>.
          </div>
        ) : (
          messages.map((m) => {
            let meta = {};
            try {
              meta = JSON.parse(m.meta_json || '{}');
            } catch {
              meta = {};
            }
            const isSystem = m.sender === 'system';
            const isAgent = m.sender === 'agent';

            return (
              <div
                key={m.id}
                className={`rounded-xl border p-3.5 text-xs ${
                  isSystem
                    ? 'border-rose-500/40 bg-rose-500/10'
                    : isAgent
                    ? 'border-sky-500/30 bg-[#12192E]'
                    : 'border-slate-800 bg-[#0B0E17]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] mb-1.5">
                  <span className={`font-semibold inline-flex items-center gap-1.5 ${isSystem ? 'text-rose-300' : isAgent ? 'text-emerald-300' : 'text-sky-300'}`}>
                    {isSystem && <AlertTriangle className="h-3.5 w-3.5" />}
                    {isAgent && <Bot className="h-3.5 w-3.5" />}
                    {isAgent ? `${m.agent_id || 'agent'} · ${meta.model || ''}` : `${m.sender} · ${m.workspace_slug || 'global'}`}
                  </span>
                  <div className="flex items-center gap-2 text-slate-500">
                    {isAgent && meta.usage && (
                      <span>
                        In:{meta.usage.input_tokens || 0} · Cache:{meta.usage.cached_tokens || 0} · Out:{meta.usage.output_tokens || 0}
                        {meta.latencyMs ? ` · ${meta.latencyMs}ms` : ''}
                      </span>
                    )}
                    <span>{formatTime(m.created_at)}</span>
                  </div>
                </div>

                {isAgent && meta.steps?.length > 0 && <ToolReceipts steps={meta.steps} />}

                {isAgent ? (
                  <MarkdownMessage content={m.content} />
                ) : (
                  <div className="text-slate-200 whitespace-pre-wrap leading-relaxed">{m.content}</div>
                )}
              </div>
            );
          })
        )}

        {sending && (
          <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 p-3 text-xs font-mono text-sky-200 space-y-2">
            <div>{selectedAgent?.name || agentId} is thinking with {effectiveModelLabel}...</div>
            {agentSteps.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {agentSteps.map((st, idx) => (
                  <span
                    key={idx}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] ${
                      st.status === 'running'
                        ? 'border-sky-400/50 bg-sky-500/20 text-sky-200 animate-pulse'
                        : st.status === 'blocked'
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                        : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    }`}
                  >
                    {st.status === 'blocked' ? <ShieldAlert className="h-3 w-3" /> : <Wrench className="h-3 w-3" />}
                    {st.tool} ({st.status})
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <form onSubmit={handleSend} className="flex gap-2 border-t border-slate-800 pt-3">
        <input
          value={text}
          disabled={sending}
          onChange={(e) => setText(e.target.value)}
          placeholder={`Message ${selectedAgent?.name || agentId} (${effectiveModelLabel})...`}
          className="flex-1 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-xs text-slate-100 focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={sending}
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" /> {sending ? 'Working...' : 'Send'}
        </button>
      </form>
    </div>
  );
}
