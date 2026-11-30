import React, { useMemo, useState } from 'react';
import { formatNumberCompact } from '../api/client.js';

function buildSmoothPath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  return d;
}

export function TokenSplineChart({ series = [] }) {
  const [hoverIdx, setHoverIdx] = useState(null);

  const normalized = useMemo(() => {
    if (series.length >= 2) return series;
    if (series.length === 1) {
      return [{ day: 'Start', total_tokens: 0, cached_tokens: 0 }, series[0]];
    }
    const base = [];
    const now = Date.now();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(now - i * 86400 * 1000).toISOString().slice(5, 10);
      base.push({ day: d, total_tokens: 0, cached_tokens: 0 });
    }
    return base;
  }, [series]);

  const width = 680;
  const height = 210;
  const pad = { top: 16, right: 16, bottom: 26, left: 44 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const maxVal = Math.max(
    100,
    ...normalized.map((p) => Number(p.total_tokens || 0)),
  );

  const ptsTotal = normalized.map((p, idx) => ({
    x: pad.left + (idx / Math.max(1, normalized.length - 1)) * innerW,
    y: pad.top + innerH - (Number(p.total_tokens || 0) / maxVal) * innerH,
    label: String(p.day || '').slice(-5),
    total: Number(p.total_tokens || 0),
    cached: Number(p.cached_tokens || 0),
  }));

  const ptsCached = normalized.map((p, idx) => ({
    x: pad.left + (idx / Math.max(1, normalized.length - 1)) * innerW,
    y: pad.top + innerH - (Number(p.cached_tokens || 0) / maxVal) * innerH,
  }));

  const totalLine = buildSmoothPath(ptsTotal);
  const cachedLine = buildSmoothPath(ptsCached);
  const areaPath = totalLine
    ? `${totalLine} L ${ptsTotal[ptsTotal.length - 1].x} ${pad.top + innerH} L ${ptsTotal[0].x} ${pad.top + innerH} Z`
    : '';

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
    y: pad.top + innerH * (1 - f),
    label: formatNumberCompact(Math.round(maxVal * f)),
  }));

  const hasData = series.some((s) => Number(s.total_tokens || 0) > 0);

  return (
    <div className="relative w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 overflow-visible select-none">
        <defs>
          <linearGradient id="andtecTokenGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.34" />
            <stop offset="55%" stopColor="#7C5CFF" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#0B0D14" stopOpacity="0" />
          </linearGradient>
        </defs>

        {yTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={pad.left}
              y1={t.y}
              x2={width - pad.right}
              y2={t.y}
              stroke="rgba(51, 65, 99, 0.35)"
              strokeDasharray="3 4"
            />
            <text
              x={pad.left - 8}
              y={t.y + 3}
              textAnchor="end"
              fill="#64748b"
              fontSize="10"
              className="font-mono"
            >
              {t.label}
            </text>
          </g>
        ))}

        {areaPath && <path d={areaPath} fill="url(#andtecTokenGrad)" />}
        {totalLine && <path d={totalLine} fill="none" stroke="#38BDF8" strokeWidth="2.4" />}
        {cachedLine && <path d={cachedLine} fill="none" stroke="#F59E0B" strokeWidth="1.7" strokeOpacity="0.9" />}

        {ptsTotal.map((p, idx) => (
          <g key={idx}>
            <text
              x={p.x}
              y={height - 6}
              textAnchor="middle"
              fill="#64748b"
              fontSize="10"
              className="font-mono"
            >
              {p.label}
            </text>
            <circle
              cx={p.x}
              cy={p.y}
              r={hoverIdx === idx ? 5 : 2.5}
              fill={hoverIdx === idx ? '#38BDF8' : '#7C5CFF'}
              stroke="#0B0D14"
              strokeWidth="1.5"
              className="cursor-pointer transition-all"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
            />
          </g>
        ))}
      </svg>

      {!hasData && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="rounded-lg border border-slate-700/70 bg-slate-900/85 px-3 py-1.5 text-xs text-slate-400">
            Zero LLM tokens recorded yet — Antigravity MCP mode active (or configure an LLM provider in Phase 2)
          </div>
        </div>
      )}

      {hoverIdx !== null && ptsTotal[hoverIdx] && (
        <div className="pointer-events-none absolute right-3 top-2 rounded-lg border border-sky-500/30 bg-slate-950/95 px-2.5 py-1.5 text-[11px] font-mono shadow-lg">
          <div className="text-slate-400">{ptsTotal[hoverIdx].label}</div>
          <div className="text-sky-300">Total: {ptsTotal[hoverIdx].total.toLocaleString()}</div>
          <div className="text-amber-300">Cached: {ptsTotal[hoverIdx].cached.toLocaleString()}</div>
        </div>
      )}
    </div>
  );
}

export function FindingsDonutChart({ stats = {}, onSelectSeverity }) {
  const slices = [
    { key: 'critical', label: 'Critical', count: Number(stats.critical || 0), color: '#EF4444' },
    { key: 'high', label: 'High', count: Number(stats.high || 0), color: '#F97316' },
    { key: 'medium', label: 'Medium', count: Number(stats.medium || 0), color: '#F59E0B' },
    { key: 'low', label: 'Low', count: Number(stats.low || 0), color: '#64748B' },
  ];
  const total = slices.reduce((acc, s) => acc + s.count, 0);
  const r = 54;
  const c = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="relative flex h-36 w-36 shrink-0 items-center justify-center">
        <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90">
          <circle cx="70" cy="70" r={r} fill="none" stroke="#1E2538" strokeWidth="14" />
          {total > 0 &&
            slices.map((s) => {
              if (s.count <= 0) return null;
              const seg = (s.count / total) * c;
              const el = (
                <circle
                  key={s.key}
                  cx="70"
                  cy="70"
                  r={r}
                  fill="none"
                  stroke={s.color}
                  strokeWidth="14"
                  strokeDasharray={`${Math.max(2, seg - 2)} ${c}`}
                  strokeDashoffset={-offset}
                  className="cursor-pointer transition-opacity hover:opacity-80"
                  onClick={() => onSelectSeverity?.(s.key)}
                />
              );
              offset += seg;
              return el;
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-bold text-white leading-none">{total}</span>
          <span className="text-[11px] text-slate-400 mt-1">Total</span>
        </div>
      </div>

      <div className="flex-1 min-w-[120px] space-y-2">
        {slices.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => onSelectSeverity?.(s.key)}
            className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1 text-left text-xs hover:bg-slate-800/60 transition"
          >
            <span className="flex items-center gap-2 whitespace-nowrap text-slate-300">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
            <span className="shrink-0 font-mono font-semibold text-slate-100">{s.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function SwarmSparkline({ points = [] }) {
  const data = points.length >= 2
    ? points
    : [
        { reqs: 0, alerts: 0 },
        { reqs: 1, alerts: 0 },
        { reqs: 0, alerts: 0 },
        { reqs: 2, alerts: 1 },
        { reqs: 1, alerts: 0 },
        { reqs: 0, alerts: 0 },
      ];
  const width = 320;
  const height = 56;
  const maxY = Math.max(2, ...data.map((d) => Math.max(Number(d.reqs || 0), Number(d.alerts || 0))));

  const toPts = (key) =>
    data.map((d, i) => ({
      x: 8 + (i / Math.max(1, data.length - 1)) * (width - 16),
      y: height - 8 - (Number(d[key] || 0) / maxY) * (height - 16),
    }));

  const p1 = toPts('reqs');
  const p2 = toPts('alerts');
  const l1 = buildSmoothPath(p1);
  const l2 = buildSmoothPath(p2);

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-14">
      <line x1="8" y1={height / 2} x2={width - 8} y2={height / 2} stroke="rgba(51,65,99,0.35)" />
      <path d={l1} fill="none" stroke="#38BDF8" strokeWidth="2" />
      <path d={l2} fill="none" stroke="#F59E0B" strokeWidth="1.6" />
      {p1.map((pt, i) => (
        <circle key={i} cx={pt.x} cy={pt.y} r="2.2" fill="#7C5CFF" />
      ))}
    </svg>
  );
}
