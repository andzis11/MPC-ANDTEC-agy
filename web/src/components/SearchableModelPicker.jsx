import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, RefreshCw, Search, Sparkles } from 'lucide-react';

export function SearchableModelPicker({
  value = '',
  onChange,
  models = [],
  placeholder = 'Select model...',
  defaultLabel = 'Provider Default',
  allowDefault = true,
  onRefresh = null,
  className = '',
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const rootRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    const onDocClick = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return models;
    return models.filter((m) => {
      const lower = String(m).toLowerCase();
      return tokens.every((t) => lower.includes(t));
    });
  }, [models, query]);

  const visible = useMemo(() => filtered.slice(0, 80), [filtered]);
  const trimmedQuery = query.trim();
  const exactMatch = trimmedQuery && models.some((m) => m.toLowerCase() === trimmedQuery.toLowerCase());

  const options = useMemo(() => {
    const items = [];
    if (allowDefault && !trimmedQuery) {
      items.push({ type: 'default', value: '', label: defaultLabel });
    }
    for (const m of visible) {
      items.push({ type: 'model', value: m, label: m });
    }
    if (trimmedQuery && !exactMatch) {
      items.push({ type: 'custom', value: trimmedQuery, label: `Use custom model: "${trimmedQuery}"` });
    }
    return items;
  }, [allowDefault, trimmedQuery, defaultLabel, visible, exactMatch]);

  const pick = (val) => {
    onChange?.(val);
    setOpen(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) => Math.min(options.length - 1, idx + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) => Math.max(0, idx - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (options[activeIndex]) {
        pick(options[activeIndex].value);
      } else if (trimmedQuery) {
        pick(trimmedQuery);
      }
    }
  };

  const triggerText = value ? value : (allowDefault ? defaultLabel : placeholder);

  const handleRefreshClick = async (e) => {
    e.stopPropagation();
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-700/90 bg-[#0B0E17] px-2.5 py-1.5 text-left font-mono text-xs text-slate-100 hover:border-sky-500/60 transition"
      >
        <span className={`truncate ${value ? 'text-slate-100' : 'text-slate-400'}`}>{triggerText}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          className="absolute left-0 z-40 mt-1.5 w-full min-w-[260px] overflow-hidden rounded-xl border border-slate-700 bg-[#0E1322] shadow-2xl"
          onKeyDown={handleKeyDown}
        >
          <div className="flex items-center gap-1.5 border-b border-slate-800 px-2.5 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              placeholder={models.length > 0 ? `Filter ${models.length} models...` : 'Type model ID...'}
              className="w-full bg-transparent font-mono text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
            />
            {onRefresh && (
              <button
                type="button"
                onClick={handleRefreshClick}
                title="Refresh models"
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto p-1 text-xs font-mono">
            {options.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                No cached models. Type a model ID above or refresh provider models.
              </div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = value === opt.value;
                const isHighlighted = idx === activeIndex;
                return (
                  <button
                    key={`${opt.type}-${opt.value}`}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => pick(opt.value)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                      isHighlighted
                        ? 'bg-sky-500/20 text-sky-200'
                        : isSelected
                        ? 'bg-slate-800/70 text-sky-300'
                        : 'text-slate-300 hover:bg-slate-800/40'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      {opt.type === 'custom' && <Sparkles className="h-3 w-3 shrink-0 text-amber-300" />}
                      <span className="truncate">{opt.label}</span>
                    </span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                  </button>
                );
              })
            )}
            {filtered.length > 80 && (
              <div className="border-t border-slate-800/80 px-2.5 py-1.5 text-[10px] text-slate-500">
                Showing 80 of {filtered.length} matches — type more characters to narrow
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
