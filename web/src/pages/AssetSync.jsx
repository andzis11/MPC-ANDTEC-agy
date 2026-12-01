import React, { useEffect, useState } from 'react';
import { Database, FileUp, RefreshCw, Upload } from 'lucide-react';
import { api } from '../api/client.js';

export function AssetSync({ workspaces = [], activeWorkspace, onRefresh }) {
  const [registry, setRegistry] = useState([]);
  const [syncMsg, setSyncMsg] = useState('');
  const [targetWs, setTargetWs] = useState(activeWorkspace || 'example-reference');
  const [format, setFormat] = useState('auto');
  const [baseUrl, setBaseUrl] = useState('');
  const [content, setContent] = useState('');
  const [importResult, setImportResult] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (activeWorkspace) setTargetWs(activeWorkspace);
  }, [activeWorkspace]);

  useEffect(() => {
    api('/api/registry').then((r) => setRegistry(r.entries || [])).catch(() => {});
  }, []);

  const handleSyncAll = async () => {
    const res = await api('/api/workspaces/sync', { method: 'POST' });
    setSyncMsg(`Synced ${res.count} canonical target workspaces and scope assets.`);
    onRefresh?.();
  };

  const handleImportRegistry = async () => {
    setBusy(true);
    try {
      const res = await api('/api/assets/import-registry', { method: 'POST' });
      setImportResult({
        label: 'Hunt Registry Import',
        ...res,
      });
      onRefresh?.();
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setContent(String(reader.result || ''));
      if (file.name.endsWith('.har')) setFormat('har');
      else if (file.name.includes('buildManifest') || file.name.endsWith('.js')) setFormat('auto');
      else if (file.name.endsWith('.graphql') || file.name.endsWith('.gql')) setFormat('graphql');
      else if (file.name.endsWith('.json') || file.name.endsWith('.jsonl')) setFormat('auto');
    };
    reader.readAsText(file);
  };

  const handleBulkImport = async (e) => {
    e.preventDefault();
    if (!content.trim()) return;
    setBusy(true);
    try {
      const res = await api('/api/assets/import', {
        method: 'POST',
        body: { workspaceSlug: targetWs, content, format, baseUrl: baseUrl.trim() },
      });
      setImportResult(res);
      onRefresh?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Workspace & Registry Sync */}
      <div className="andtec-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white">Asset Sync &amp; Scope Ingestion</h2>
            <p className="text-xs text-slate-400">
              Synchronize domains, scopes, and verdict status from <code className="text-sky-300">targets/*/scope.md</code> and{' '}
              <code className="text-sky-300">hunt-registry.jsonl</code>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleImportRegistry}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500"
            >
              <Database className="h-3.5 w-3.5 text-sky-400" /> Import Hunt Registry
            </button>
            <button
              type="button"
              onClick={handleSyncAll}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Sync Workspaces Now
            </button>
          </div>
        </div>
        {syncMsg && <div className="font-mono text-xs text-emerald-300">{syncMsg}</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="andtec-subcard p-4">
            <div className="text-slate-400">Synced Target Folders</div>
            <div className="mt-1 text-2xl font-bold text-white">{workspaces.length}</div>
          </div>
          <div className="andtec-subcard p-4">
            <div className="text-slate-400">Hunt Registry Entries</div>
            <div className="mt-1 text-2xl font-bold text-sky-300">{registry.length}</div>
          </div>
        </div>
      </div>

      {/* Bulk Asset Importer */}
      <form onSubmit={handleBulkImport} className="andtec-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Upload className="h-4 w-4 text-sky-400" />
            <span>Bulk Asset Importer (Subfinder / Httpx / HAR / OpenAPI / Next.js / GraphQL)</span>
          </div>
          <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-500 cursor-pointer">
            <FileUp className="h-3.5 w-3.5 text-sky-400" />
            Load File
            <input type="file" accept=".txt,.json,.jsonl,.har,.js,.graphql,.gql" onChange={handleFileUpload} className="hidden" />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <select
            value={targetWs}
            onChange={(e) => setTargetWs(e.target.value)}
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-slate-100"
          >
            {workspaces.map((w) => (
              <option key={w.slug} value={w.slug}>{w.slug}</option>
            ))}
          </select>
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value)}
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-slate-100"
          >
            <option value="auto">Auto-detect format</option>
            <option value="text">Plain Text (subfinder / httpx / URLs)</option>
            <option value="har">HAR Archive (HTTP Archive JSON)</option>
            <option value="json">JSON / JSONL (httpx -json / subfinder -json)</option>
            <option value="openapi">OpenAPI 3.x / Swagger 2.0 JSON</option>
            <option value="nextjs">Next.js _buildManifest.js</option>
            <option value="graphql">GraphQL (Introspection / SDL / Bundle Ops)</option>
          </select>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="Base URL (optional)"
            className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 font-mono text-xs text-slate-100"
          />
        </div>

        <textarea
          rows={7}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={'Paste subdomains, URLs, httpx output, HAR JSON, OpenAPI 3 JSON, Next.js _buildManifest.js, or GraphQL operations...'}
          className="w-full rounded-xl border border-slate-800 bg-[#0B0E17] p-3 font-mono text-xs text-slate-100 focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="submit"
            disabled={busy || !content.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" /> Import &amp; Deduplicate
          </button>

          {importResult && (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 font-mono text-xs text-emerald-200">
              {importResult.formatUsed ? `[${importResult.formatUsed}] ` : ''}
              Parsed: {importResult.parsed} · Added: {importResult.added} · Skipped duplicates: {importResult.skipped} · Total: {importResult.total}
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
