import fs from 'node:fs';
import os from 'node:os';
import { WORKFLOW_ROOT } from './config.mjs';
import { broadcast } from './events.mjs';

let prevCpuTotals = readCpuTotals();
let latestMetrics = null;
let timer = null;

function readCpuTotals() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function sampleCpuPct() {
  const next = readCpuTotals();
  const totalDiff = next.total - prevCpuTotals.total;
  const idleDiff = next.idle - prevCpuTotals.idle;
  prevCpuTotals = next;
  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100)));
}

function sampleMemPct() {
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
    const totalMatch = meminfo.match(/^MemTotal:\s+(\d+)/m);
    const availMatch = meminfo.match(/^MemAvailable:\s+(\d+)/m);
    if (totalMatch && availMatch) {
      const totalKb = Number(totalMatch[1]);
      const availKb = Number(availMatch[1]);
      if (totalKb > 0) {
        return Math.round(((totalKb - availKb) / totalKb) * 100);
      }
    }
  } catch {
    // fallback below
  }
  const total = os.totalmem();
  const free = os.freemem();
  return total > 0 ? Math.round(((total - free) / total) * 100) : 0;
}

function sampleDiskPct() {
  try {
    const stats = fs.statfsSync(WORKFLOW_ROOT);
    const total = stats.blocks;
    const avail = stats.bavail;
    if (total > 0) {
      return Math.round(((total - avail) / total) * 100);
    }
  } catch {
    // ignore
  }
  return 0;
}

export function collectMetrics() {
  const mem = process.memoryUsage();
  latestMetrics = {
    cpuPct: sampleCpuPct(),
    ramPct: sampleMemPct(),
    diskPct: sampleDiskPct(),
    processRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    uptimeSec: Math.round(process.uptime()),
    updatedAt: new Date().toISOString(),
  };
  return latestMetrics;
}

export function getMetrics() {
  return latestMetrics || collectMetrics();
}

export function startMetricsSampler(intervalMs = 3000) {
  collectMetrics();
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    const m = collectMetrics();
    broadcast('metrics', m);
  }, intervalMs);
  return timer;
}

export function stopMetricsSampler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
