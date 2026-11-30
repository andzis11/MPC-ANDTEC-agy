import React, { useEffect, useState } from 'react';
import { ListChecks, Plus } from 'lucide-react';
import { api, formatTime } from '../api/client.js';

export function Tasks({ workspaces = [], activeWorkspace, onRefresh }) {
  const [tasks, setTasks] = useState([]);
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [ws, setWs] = useState(activeWorkspace || 'example-reference');

  const load = async () => {
    const res = await api('/api/tasks');
    setTasks(res.tasks || []);
  };

  useEffect(() => {
    load();
  }, []);

  const handleAdd = async (e) => {
    e.preventDefault();
    await api('/api/tasks', {
      method: 'POST',
      body: { workspace_slug: ws, title, goal },
    });
    setTitle('');
    setGoal('');
    await load();
    onRefresh?.();
  };

  const updateStatus = async (id, status) => {
    await api(`/api/tasks/${id}`, { method: 'PATCH', body: { status } });
    await load();
    onRefresh?.();
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleAdd} className="andtec-card p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <ListChecks className="h-4 w-4 text-sky-400" />
          <span>Assessment Tasks</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <select value={ws} onChange={(e) => setWs(e.target.value)} className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-xs text-slate-200">
            {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.slug}</option>)}
          </select>
          <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title (e.g. Test BOLA on /api/v2/invoices)" className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-xs text-slate-200" />
          <input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Objective / hypothesis..." className="rounded-xl border border-slate-800 bg-[#0B0E17] px-3 py-2 text-xs text-slate-200" />
          <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500">
            <Plus className="h-3.5 w-3.5" /> Create Task
          </button>
        </div>
      </form>

      <div className="andtec-card p-5 space-y-2">
        {tasks.length === 0 ? (
          <div className="text-xs text-slate-500 py-4 text-center">No tasks queued yet.</div>
        ) : (
          tasks.map((t) => (
            <div key={t.id} className="andtec-subcard flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
              <div>
                <div className="font-semibold text-slate-100">
                  {t.title} <span className="ml-2 font-mono text-[11px] text-sky-300">[{t.workspace_slug}]</span>
                </div>
                {t.goal && <div className="text-slate-400 mt-0.5">{t.goal}</div>}
              </div>
              <div className="flex items-center gap-2 font-mono text-[11px]">
                <span className="text-slate-500">{formatTime(t.updated_at)}</span>
                <select
                  value={t.status}
                  onChange={(e) => updateStatus(t.id, e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
                >
                  {['queued', 'running', 'paused', 'completed', 'stopped'].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
