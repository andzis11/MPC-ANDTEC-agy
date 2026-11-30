import { dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { readHuntRegistry } from './workspace.mjs';

const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]/g;
const HOST_ONLY_REGEX = /^(\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+(?::\d+)?$/i;

function pushAsset(map, { type, value, status_code = null }) {
  const cleanVal = String(value || '').trim();
  if (!cleanVal) return;
  const key = `${type}|${cleanVal}`;
  if (!map.has(key)) {
    map.set(key, { type, value: cleanVal, status_code });
  } else if (status_code && !map.get(key).status_code) {
    map.get(key).status_code = status_code;
  }
}

function addFromUrlString(map, rawUrl, statusCode = null) {
  try {
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return;
    const host = u.hostname.toLowerCase();
    if (!host) return;
    pushAsset(map, { type: 'subdomain', value: host, status_code: statusCode });
    const endpoint = `${u.protocol}//${u.host}${u.pathname || '/'}`;
    pushAsset(map, { type: 'endpoint', value: endpoint, status_code: statusCode });
  } catch {
    // ignore malformed URL
  }
}

function addFromHostString(map, rawHost, statusCode = null) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!host || !HOST_ONLY_REGEX.test(host)) return;
  const bare = host.split(':')[0];
  const type = bare.startsWith('*.') ? 'wildcard' : 'subdomain';
  pushAsset(map, { type, value: bare, status_code: statusCode });
}

function parseJsonAssetEntry(map, item) {
  if (!item || typeof item !== 'object') return;
  const status = Number.isFinite(Number(item.status_code ?? item.status))
    ? Number(item.status_code ?? item.status)
    : null;
  for (const field of ['url', 'input', 'endpoint']) {
    if (typeof item[field] === 'string') {
      if (/^https?:\/\//i.test(item[field])) addFromUrlString(map, item[field], status);
      else addFromHostString(map, item[field], status);
    }
  }
  for (const field of ['host', 'domain', 'subdomain']) {
    if (typeof item[field] === 'string') {
      addFromHostString(map, item[field], status);
    }
  }
}

export function parseAssetPayload({ content = '', format = 'auto' } = {}) {
  const raw = String(content || '').trim();
  if (!raw) return { formatUsed: 'text', assets: [] };

  const map = new Map();
  let detected = format;

  if (detected === 'auto') {
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.log?.entries && Array.isArray(parsed.log.entries)) {
          detected = 'har';
        } else {
          detected = 'json';
        }
      } catch {
        // Check if JSONL
        const firstLine = raw.split(/\r?\n/).find((l) => l.trim());
        if (firstLine && firstLine.trim().startsWith('{')) {
          detected = 'json';
        } else {
          detected = 'text';
        }
      }
    } else {
      detected = 'text';
    }
  }

  if (detected === 'har') {
    const parsed = JSON.parse(raw);
    const entries = parsed?.log?.entries || [];
    for (const entry of entries) {
      const url = entry?.request?.url;
      const status = Number.isFinite(Number(entry?.response?.status)) ? Number(entry.response.status) : null;
      if (url) addFromUrlString(map, url, status);
    }
    return { formatUsed: 'har', assets: [...map.values()] };
  }

  if (detected === 'json') {
    let handledWhole = false;
    try {
      const parsed = JSON.parse(raw);
      handledWhole = true;
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.assets) ? parsed.assets : [parsed];
      for (const item of arr) {
        if (typeof item === 'string') {
          if (/^https?:\/\//i.test(item)) addFromUrlString(map, item);
          else addFromHostString(map, item);
        } else {
          parseJsonAssetEntry(map, item);
        }
      }
    } catch {
      handledWhole = false;
    }

    if (!handledWhole) {
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          parseJsonAssetEntry(map, JSON.parse(trimmed));
        } catch {
          // ignore malformed JSONL line
        }
      }
    }
    return { formatUsed: 'json', assets: [...map.values()] };
  }

  // Plain text / subfinder / httpx / gau lines
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(ANSI_REGEX, '').trim();
    if (!line || line.startsWith('#')) continue;

    // Extract optional status code like [200]
    const statusMatch = line.match(/\[(\d{3})\]/);
    const status = statusMatch ? Number(statusMatch[1]) : null;
    const head = line.replace(/\s+\[[^\]]+\]/g, '').trim().split(/\s+/)[0];
    if (!head) continue;

    if (/^https?:\/\//i.test(head)) {
      addFromUrlString(map, head, status);
    } else {
      addFromHostString(map, head, status);
    }
  }

  return { formatUsed: 'text', assets: [...map.values()] };
}

export function importAssets({
  workspaceSlug = 'example-reference',
  content = '',
  format = 'auto',
  source = 'import',
} = {}) {
  const ws = workspaceSlug || 'example-reference';
  const { formatUsed, assets } = parseAssetPayload({ content, format });
  const now = new Date().toISOString();
  let added = 0;

  for (const item of assets) {
    const res = dbRun(
      `INSERT OR IGNORE INTO assets
        (workspace_slug, type, value, source, status_code, tech_json, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, '[]', ?, ?)`,
      ws,
      item.type,
      item.value,
      source,
      item.status_code ?? null,
      now,
      now,
    );
    added += res.changes;
  }

  const totalRow = dbGet('SELECT COUNT(*) AS count FROM assets WHERE workspace_slug = ?', ws);
  const globalRow = dbGet('SELECT COUNT(*) AS count FROM assets');
  broadcast('assets_updated', { added, total: Number(globalRow?.count || 0), workspaceSlug: ws });

  return {
    workspaceSlug: ws,
    formatUsed,
    parsed: assets.length,
    added,
    skipped: Math.max(0, assets.length - added),
    workspaceTotal: Number(totalRow?.count || 0),
    total: Number(globalRow?.count || 0),
  };
}

export function importFromHuntRegistry() {
  const entries = readHuntRegistry();
  const now = new Date().toISOString();
  let parsed = 0;
  let added = 0;

  for (const entry of entries) {
    const rawDomain = String(entry.domain || '').trim();
    if (!rawDomain) continue;
    const hostMatch = rawDomain.match(/[a-z0-9.-]+\.[a-z]{2,}/i);
    if (!hostMatch) continue;
    const domain = hostMatch[0].toLowerCase();
    const slugCandidate = domain.split('.')[0];
    const wsExists = dbGet('SELECT slug FROM workspaces WHERE slug = ? OR target_summary LIKE ?', slugCandidate, `%${domain}%`);
    const ws = wsExists?.slug || slugCandidate;
    parsed += 1;
    const res = dbRun(
      `INSERT OR IGNORE INTO assets
        (workspace_slug, type, value, source, status_code, tech_json, first_seen_at, last_seen_at)
       VALUES (?, 'root_domain', ?, 'hunt-registry', NULL, '[]', ?, ?)`,
      ws,
      domain,
      now,
      now,
    );
    added += res.changes;
  }

  const globalRow = dbGet('SELECT COUNT(*) AS count FROM assets');
  broadcast('assets_updated', { added, total: Number(globalRow?.count || 0) });

  return {
    parsed,
    added,
    skipped: Math.max(0, parsed - added),
    total: Number(globalRow?.count || 0),
  };
}
