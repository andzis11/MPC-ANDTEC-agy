import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cpu, Plus, RefreshCw, Star, Trash2, Wifi } from 'lucide-react';
import { api } from '../api/client.js';
import { SearchableModelPicker } from '../components/SearchableModelPicker.jsx';

const KIND_DEFAULT_URLS = {
  '9router': 'http://127.0.0.1:20128/v1',
  'acp-bridge': 'http://127.0.0.1:20129/v1',
  ollama: 'http://127.0.0.1:11434/v1',
  'openai-compatible': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

export function LlmProviders() {
  const [providers, setProviders] = useState([]);
  const [name, setName] = useState('Local 9router');
  const [kind, setKind] = useState('9router');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:20128/v1');
  const [model, setModel] = useState('');
  const [tier, setTier] = useState('fast');
  const [apiKey, setApiKey] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState([]);
  const [discovering, setDiscovering] = useState(false);
  const [formStatus, setFormStatus] = useState(null);
  const [cardStatus, setCardStatus] = useState({});

  const load = async () => {
    const res = await api('/api/llm/providers');
    setProviders(res.providers || []);
  };

  useEffect(() => {
    load();
  }, []);

  const handleKindChange = (nextKind) => {
    setKind(nextKind);
    if (KIND_DEFAULT_URLS[nextKind]) {
      setBaseUrl(KIND_DEFAULT_URLS[nextKind]);
    }
    setDiscoveredModels([]);
    setFormStatus(null);
  };

  const handleDiscoverFormModels = async () => {
    setDiscovering(true);
    setFormStatus(null);
    try {
      const res = await api('/api/llm/models/discover', {
        method: 'POST',
        body: { kind, base_url: baseUrl, api_key: apiKey },
      });
      if (res.ok) {
        setDiscoveredModels(res.models || []);
        if (!model && res.models?.length > 0) {
          setModel(res.models[0]);
        }
        setFormStatus({
          ok: true,
          text: `Discovered ${res.models.length} model(s) from ${res.sourceUrl}`,
        });
      } else {
        setFormStatus({ ok: false, text: res.error || 'Failed to list models' });
      }
    } catch (err) {
      setFormStatus({ ok: false, text: err.message });
    } finally {
      setDiscovering(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setFormStatus(null);
    const created = await api('/api/llm/providers', {
      method: 'POST',
      body: {
        name,
        kind,
        base_url: baseUrl,
        model,
        role_tier: tier,
        api_key: apiKey,
        is_default: isDefault,
        models: discoveredModels,
      },
    });
    setApiKey('');
    if (created?.provider?.id && discoveredModels.length === 0) {
      await api(`/api/llm/providers/${created.provider.id}/models`, { method: 'POST' }).catch(() => {});
    }
    setFormStatus({ ok: true, text: `Saved profile "${name}"` });
    await load();
  };

  const handleFetchProviderModels = async (id) => {
    setCardStatus((s) => ({ ...s, [id]: { busy: true, text: 'Fetching models...' } }));
    try {
      const res = await api(`/api/llm/providers/${id}/models`, { method: 'POST' });
      setCardStatus((s) => ({
        ...s,
        [id]: {
          ok: res.ok,
          text: res.ok ? `Fetched ${res.models.length} model(s)` : res.error || 'Model discovery failed',
        },
      }));
      await load();
    } catch (err) {
      setCardStatus((s) => ({ ...s, [id]: { ok: false, text: err.message } }));
    }
  };

  const handleTestProvider = async (id) => {
    setCardStatus((s) => ({ ...s, [id]: { busy: true, text: 'Testing connection + chat probe...' } }));
    try {
      const res = await api(`/api/llm/providers/${id}/test`, {
        method: 'POST',
        body: { probeChat: true },
      });
      setCardStatus((s) => ({
        ...s,
        [id]: {
          ok: res.ok,
          text: res.ok
            ? `Connected (${res.latencyMs}ms · ${res.modelsCount} models${res.sampleReply ? ` · Reply: "${res.sampleReply.slice(0, 40)}"` : ''})`
            : res.error || 'Connection test failed',
        },
      }));
      await load();
    } catch (err) {
      setCardStatus((s) => ({ ...s, [id]: { ok: false, text: err.message } }));
    }
  };

  const handleUpdateProvider = async (id, patch) => {
    await api(`/api/llm/providers/${id}`, { method: 'PATCH', body: patch });
    await load();
  };

  const handleDeleteProvider = async (id) => {
    await api(`/api/llm/providers/${id}`, { method: 'DELETE' });
    await load();
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSave} className="andtec-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Cpu className="h-4 w-4 text-sky-400" />
            <span>LLM Provider Profiles</span>
          </div>
          <span className="text-[11px] text-slate-400">API keys masked before leaving server</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Profile name"
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-slate-100"
          />
          <select
            value={kind}
            onChange={(e) => handleKindChange(e.target.value)}
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-slate-100"
          >
            {['9router', 'acp-bridge', 'openai-compatible', 'anthropic', 'gemini', 'ollama'].map((k) => (
              <option key={k} value={k}>{k}</option>
            ))}
          </select>
          <select
            value={tier}
            onChange={(e) => setTier(e.target.value)}
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-slate-100"
          >
            <option value="fast">fast tier (recon/parse)</option>
            <option value="strong">strong tier (planner/validator)</option>
          </select>

          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="Base URL (e.g. http://127.0.0.1:20128/v1)"
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 font-mono text-slate-100"
          />

          <div className="flex gap-1.5 items-center">
            <SearchableModelPicker
              value={model}
              onChange={setModel}
              models={discoveredModels}
              allowDefault={false}
              placeholder="Search or enter Model ID..."
              onRefresh={handleDiscoverFormModels}
              className="flex-1 min-w-0"
            />
            <button
              type="button"
              disabled={discovering}
              onClick={handleDiscoverFormModels}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-sky-500/40 bg-sky-500/15 px-2.5 py-2 font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${discovering ? 'animate-spin' : ''}`} />
              Fetch
            </button>
          </div>

          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="API Key (stored locally)"
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-slate-100"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            Set as default provider
          </label>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Save Profile
          </button>
        </div>

        {formStatus && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs font-mono ${
              formStatus.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
            }`}
          >
            {formStatus.text}
          </div>
        )}
      </form>

      <div className="andtec-card p-5 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Configured Profiles ({providers.length})
        </h3>
        {providers.length === 0 ? (
          <div className="text-xs text-slate-500 py-4">
            No LLM profiles configured yet (Antigravity MCP mode requires no external key).
          </div>
        ) : (
          <div className="space-y-2.5">
            {providers.map((p) => {
              const st = cardStatus[p.id];
              return (
                <div key={p.id} className="andtec-subcard p-3.5 text-xs space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-mono">
                        <span className="font-semibold text-sky-300">{p.name}</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">{p.kind}</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">{p.role_tier}</span>
                        {p.is_default === 1 && (
                          <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" /> Default
                          </span>
                        )}
                        <span className="text-slate-500">{p.api_key_masked || 'keyless'}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 truncate">{p.base_url}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleFetchProviderModels(p.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-500"
                      >
                        <RefreshCw className="h-3 w-3" /> Fetch Models ({p.models?.length || 0})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTestProvider(p.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/20"
                      >
                        <Wifi className="h-3 w-3" /> Test
                      </button>
                      {p.is_default !== 1 && (
                        <button
                          type="button"
                          onClick={() => handleUpdateProvider(p.id, { is_default: true })}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-500"
                        >
                          <Star className="h-3 w-3" /> Set Default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteProvider(p.id)}
                        title="Delete profile"
                        className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Searchable default model picker */}
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                    <span className="text-slate-400">Default Model:</span>
                    <SearchableModelPicker
                      value={p.model || ''}
                      onChange={(val) => handleUpdateProvider(p.id, { model: val })}
                      models={p.models || []}
                      allowDefault={false}
                      placeholder="Search or enter model ID..."
                      onRefresh={() => handleFetchProviderModels(p.id)}
                      className="w-80"
                    />
                  </div>

                  {st && (
                    <div
                      className={`rounded-lg px-2.5 py-1.5 font-mono text-[11px] ${
                        st.busy
                          ? 'bg-slate-900 text-slate-300'
                          : st.ok
                          ? 'bg-emerald-500/10 text-emerald-300'
                          : 'bg-rose-500/10 text-rose-300'
                      }`}
                    >
                      {st.text}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
