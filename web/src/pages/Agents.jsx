import React, { useEffect, useState } from 'react';
import { BookOpen, Bot, Check, Plus, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { api } from '../api/client.js';
import { SearchableModelPicker } from '../components/SearchableModelPicker.jsx';

export function Agents({ onRefresh }) {
  const [agents, setAgents] = useState([]);
  const [providers, setProviders] = useState([]);
  const [skills, setSkills] = useState([]);
  const [skillTotal, setSkillTotal] = useState(0);
  const [skillQ, setSkillQ] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('custom');
  const [prompt, setPrompt] = useState('');
  const [newProviderId, setNewProviderId] = useState('');
  const [newModel, setNewModel] = useState('');
  const [savedFlag, setSavedFlag] = useState({});
  const [expandedPrompt, setExpandedPrompt] = useState({});

  const loadAll = async () => {
    const [aRes, pRes] = await Promise.all([api('/api/agents'), api('/api/llm/providers')]);
    setAgents(aRes.agents || []);
    setProviders(pRes.providers || []);
  };

  const loadSkills = async (query = '') => {
    const res = await api(`/api/skills?q=${encodeURIComponent(query)}`);
    setSkills(res.skills || []);
    setSkillTotal(res.total || 0);
  };

  useEffect(() => {
    loadAll();
    loadSkills();
  }, []);

  const markSaved = (agentId) => {
    setSavedFlag((s) => ({ ...s, [agentId]: true }));
    setTimeout(() => {
      setSavedFlag((s) => ({ ...s, [agentId]: false }));
    }, 1800);
  };

  const handlePatchAgent = async (agentId, patch) => {
    await api(`/api/agents/${agentId}`, { method: 'PATCH', body: patch });
    await loadAll();
    markSaved(agentId);
    onRefresh?.();
  };

  const handleRefreshProviderModels = async (providerId) => {
    if (!providerId) return;
    await api(`/api/llm/providers/${providerId}/models`, { method: 'POST' });
    await loadAll();
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    await api('/api/agents', {
      method: 'POST',
      body: {
        name,
        role,
        system_prompt: prompt,
        provider_id: newProviderId || null,
        model_override: newModel,
        tools: ['scope_check', 'curl'],
      },
    });
    setShowCreate(false);
    setName('');
    setPrompt('');
    setNewProviderId('');
    setNewModel('');
    await loadAll();
    onRefresh?.();
  };

  const defaultProvider = providers.find((p) => p.is_default === 1) || providers[0] || null;
  const newModalProv = providers.find((p) => p.id === newProviderId) || defaultProvider;

  const getModelsForAgent = (agent) => {
    const prov = providers.find((p) => p.id === agent.provider_id) || defaultProvider;
    return { prov, models: prov?.models || [] };
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div className="andtec-card xl:col-span-7 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-white">Swarm Agents ({agents.length})</h2>
            <p className="text-xs text-slate-400">
              Assign specific LLM providers &amp; searchable models per agent ({providers.length} provider profile(s))
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> New Agent
          </button>
        </div>

        <div className="space-y-3 max-h-[600px] overflow-y-auto pr-1">
          {agents.map((a) => {
            const { prov, models } = getModelsForAgent(a);
            return (
              <div key={a.id} className="andtec-subcard p-3.5 text-xs space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bot className="h-4 w-4 text-sky-400" />
                    <span className="font-semibold text-slate-100">{a.name}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {a.role}
                    </span>
                    {a.is_builtin === 1 && (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">Built-in</span>
                    )}
                    {savedFlag[a.id] && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        <Check className="h-3 w-3" /> Saved
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={a.model_tier || 'fast'}
                      onChange={(e) => handlePatchAgent(a.id, { model_tier: e.target.value })}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                    >
                      <option value="fast">fast</option>
                      <option value="strong">strong</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setExpandedPrompt((p) => ({ ...p, [a.id]: !p[a.id] }))}
                      title="Edit system prompt"
                      className="rounded-lg border border-slate-700 bg-slate-950 p-1 text-slate-400 hover:text-sky-300"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Per-Agent Provider & Searchable Model Binding */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">
                      LLM Provider
                    </label>
                    <select
                      value={a.provider_id || ''}
                      onChange={(e) => handlePatchAgent(a.id, { provider_id: e.target.value || null })}
                      className="w-full rounded-xl border border-slate-700 bg-[#0B0E17] px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <option value="">
                        {defaultProvider ? `Default (${defaultProvider.name})` : 'Default Provider'}
                      </option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.kind})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] uppercase tracking-wider text-slate-500">
                        Model Selection ({models.length})
                      </label>
                      {prov && (
                        <button
                          type="button"
                          onClick={() => handleRefreshProviderModels(prov.id)}
                          title="Refresh provider models"
                          className="text-[10px] text-sky-400 hover:text-sky-300 inline-flex items-center gap-0.5"
                        >
                          <RefreshCw className="h-2.5 w-2.5" /> Sync
                        </button>
                      )}
                    </div>
                    <SearchableModelPicker
                      value={a.model_override || ''}
                      onChange={(val) => handlePatchAgent(a.id, { model_override: val })}
                      models={models}
                      allowDefault
                      defaultLabel={prov?.model ? `Provider Default (${prov.model})` : 'Provider Default'}
                      onRefresh={prov ? () => handleRefreshProviderModels(prov.id) : null}
                    />
                  </div>
                </div>

                {expandedPrompt[a.id] ? (
                  <textarea
                    rows={3}
                    defaultValue={a.system_prompt}
                    onBlur={(e) => {
                      if (e.target.value !== a.system_prompt) {
                        handlePatchAgent(a.id, { system_prompt: e.target.value });
                      }
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-slate-200"
                  />
                ) : (
                  <p className="text-slate-400">{a.system_prompt}</p>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {(a.tools || []).slice(0, 8).map((t) => (
                    <span key={t} className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {t}
                    </span>
                  ))}
                  {(a.tools || []).length > 8 && (
                    <span className="text-[10px] text-slate-500">+{a.tools.length - 8} more</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="andtec-card xl:col-span-5 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-white">Workspace Skills Index ({skillTotal})</h3>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-1.5">
          <Search className="h-3.5 w-3.5 text-slate-500" />
          <input
            value={skillQ}
            onChange={(e) => {
              setSkillQ(e.target.value);
              loadSkills(e.target.value);
            }}
            placeholder="Search .omp/skills (e.g. idor, ssrf, solidity)..."
            className="w-full bg-transparent text-xs text-slate-200 focus:outline-none"
          />
        </div>
        <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
          {skills.slice(0, 80).map((s) => (
            <div key={s.id} className="andtec-subcard p-2.5 text-xs">
              <div className="font-mono font-semibold text-sky-300">{s.name}</div>
              <div className="mt-0.5 text-[11px] text-slate-400 line-clamp-2">{s.description || s.path}</div>
            </div>
          ))}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setShowCreate(false)}>
          <form onSubmit={handleCreate} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0F1322] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Create Custom Agent</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Agent name" className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100" />
            <input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Role (e.g. graphql-tester)" className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100" />
            <select value={newProviderId} onChange={(e) => setNewProviderId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100">
              <option value="">Default Provider</option>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.kind})</option>)}
            </select>
            <SearchableModelPicker
              value={newModel}
              onChange={setNewModel}
              models={newModalProv?.models || []}
              allowDefault
              defaultLabel="Provider Default"
            />
            <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="System instructions..." className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-100" />
            <button type="submit" className="w-full rounded-xl bg-sky-600 py-2 text-xs font-semibold text-white hover:bg-sky-500">Save Agent</button>
          </form>
        </div>
      )}
    </div>
  );
}
