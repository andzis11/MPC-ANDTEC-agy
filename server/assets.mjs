import { dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { readHuntRegistry } from './workspace.mjs';

const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]/g;
const HOST_ONLY_REGEX = /^(\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+(?::\d+)?$/i;
const NEXT_INTERNAL_ROUTES = new Set(['/_app', '/_document', '/_error', '/404', '/500']);
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];

function mergeList(a = [], b = []) {
  const out = new Set();
  for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    const clean = String(item || '').trim();
    if (clean) out.add(clean);
  }
  return [...out];
}

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function pushAsset(
  map,
  {
    type,
    value,
    status_code = null,
    classification = '',
    cname = '',
    tech = [],
    tags = [],
    notes = '',
  },
) {
  const cleanVal = String(value || '').trim();
  if (!cleanVal) return;
  const key = `${type}|${cleanVal}`;
  if (!map.has(key)) {
    map.set(key, {
      type,
      value: cleanVal,
      status_code,
      classification: String(classification || '').trim(),
      cname: String(cname || '').trim(),
      tech: mergeList([], tech),
      tags: mergeList([], tags),
      notes: String(notes || '').trim(),
    });
  } else {
    const cur = map.get(key);
    if (status_code && !cur.status_code) cur.status_code = status_code;
    if (classification && !cur.classification) cur.classification = String(classification).trim();
    if (cname && !cur.cname) cur.cname = String(cname).trim();
    cur.tech = mergeList(cur.tech, tech);
    cur.tags = mergeList(cur.tags, tags);
    if (notes && !cur.notes) cur.notes = String(notes).trim();
  }
}

function addFromUrlString(map, rawUrl, meta = {}) {
  const opts = typeof meta === 'number' || meta === null ? { status_code: meta } : meta;
  try {
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return;
    const host = u.hostname.toLowerCase();
    if (!host) return;
    pushAsset(map, {
      type: 'subdomain',
      value: host,
      status_code: opts.status_code ?? null,
      classification: opts.hostClassification || opts.classification || '',
      cname: opts.cname || '',
      tech: opts.tech || [],
    });
    const endpoint = `${u.protocol}//${u.host}${u.pathname || '/'}`;
    pushAsset(map, {
      type: 'endpoint',
      value: endpoint,
      status_code: opts.status_code ?? null,
      classification: opts.classification || '',
      cname: opts.cname || '',
      tech: opts.tech || [],
      tags: opts.tags || [],
      notes: opts.notes || '',
    });
  } catch {
    // ignore malformed URL
  }
}

function addFromHostString(map, rawHost, meta = {}) {
  const opts = typeof meta === 'number' || meta === null ? { status_code: meta } : meta;
  const host = String(rawHost || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!host || !HOST_ONLY_REGEX.test(host)) return;
  const bare = host.split(':')[0];
  const type = bare.startsWith('*.') ? 'wildcard' : 'subdomain';
  pushAsset(map, {
    type,
    value: bare,
    status_code: opts.status_code ?? null,
    classification: opts.classification || '',
    cname: opts.cname || '',
    tech: opts.tech || [],
    tags: opts.tags || [],
    notes: opts.notes || '',
  });
}

function parseJsonAssetEntry(map, item) {
  if (!item || typeof item !== 'object') return;
  const status = Number.isFinite(Number(item.status_code ?? item.status))
    ? Number(item.status_code ?? item.status)
    : null;
  const tech = Array.isArray(item.tech)
    ? item.tech
    : Array.isArray(item.technologies)
      ? item.technologies
      : typeof item.tech === 'string'
        ? [item.tech]
        : [];
  const tags = Array.isArray(item.tags) ? item.tags : [];
  const cname = Array.isArray(item.cname)
    ? String(item.cname[0] || '')
    : typeof item.cname === 'string'
      ? item.cname
      : '';
  const meta = {
    status_code: status,
    tech,
    tags,
    cname,
    classification: typeof item.classification === 'string' ? item.classification : '',
    notes: typeof item.notes === 'string' ? item.notes : (typeof item.title === 'string' ? item.title : ''),
  };

  for (const field of ['url', 'input', 'endpoint']) {
    if (typeof item[field] === 'string') {
      if (/^https?:\/\//i.test(item[field])) addFromUrlString(map, item[field], meta);
      else addFromHostString(map, item[field], meta);
    }
  }
  for (const field of ['host', 'domain', 'subdomain']) {
    if (typeof item[field] === 'string') {
      addFromHostString(map, item[field], meta);
    }
  }
}

function parseOpenApiSpec(map, spec, baseUrl = '') {
  let resolvedBase = String(baseUrl || '').trim();
  const serverUrl = Array.isArray(spec.servers) && spec.servers[0]?.url ? String(spec.servers[0].url).trim() : '';

  if (resolvedBase && serverUrl && serverUrl.startsWith('/')) {
    resolvedBase = `${resolvedBase.replace(/\/+$/, '')}${serverUrl}`;
  } else if (!resolvedBase) {
    if (/^https?:\/\//i.test(serverUrl)) {
      resolvedBase = serverUrl;
    } else if (spec.host) {
      const scheme = Array.isArray(spec.schemes) && spec.schemes[0] ? spec.schemes[0] : 'https';
      resolvedBase = `${scheme}://${spec.host}${spec.basePath || ''}`;
    } else {
      resolvedBase = serverUrl.startsWith('/') ? `https://api.target.local${serverUrl}` : 'https://api.target.local';
    }
  }
  resolvedBase = resolvedBase.replace(/\/+$/, '');

  try {
    const u = new URL(resolvedBase);
    pushAsset(map, {
      type: 'subdomain',
      value: u.hostname.toLowerCase(),
      classification: 'api',
      tags: ['openapi'],
    });
  } catch {
    // non-URL base
  }

  const globalSecurity = Array.isArray(spec.security) ? spec.security : null;
  for (const [routePath, pathItem] of Object.entries(spec.paths || {})) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    const normalizedRoute = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const fullEndpoint = `${resolvedBase}${normalizedRoute}`;

    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op || typeof op !== 'object') continue;
      const tags = [method.toUpperCase(), 'openapi'];

      const sec = op.security !== undefined ? op.security : globalSecurity;
      if (Array.isArray(sec)) {
        if (sec.length === 0) {
          tags.push('auth:none');
        } else {
          for (const entry of sec) {
            if (entry && typeof entry === 'object') {
              for (const schemeName of Object.keys(entry)) {
                tags.push(`auth:${schemeName}`);
              }
            }
          }
        }
      }

      const opParams = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      let addedParams = 0;
      for (const p of opParams) {
        if (p?.name && addedParams < 5) {
          tags.push(`param:${p.name}`);
          addedParams += 1;
        }
      }

      const notes = [method.toUpperCase(), op.operationId || op.summary || ''].filter(Boolean).join(' ').slice(0, 180);
      pushAsset(map, {
        type: 'endpoint',
        value: fullEndpoint,
        classification: 'api',
        tech: ['OpenAPI'],
        tags,
        notes,
      });
    }
  }
}

function parseNextJsManifest(map, rawText, baseUrl = '') {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (cleanBase) {
    try {
      const u = new URL(cleanBase);
      pushAsset(map, {
        type: 'subdomain',
        value: u.hostname.toLowerCase(),
        classification: 'portal',
        tech: ['Next.js'],
        tags: ['nextjs'],
      });
    } catch {
      // ignore invalid baseUrl
    }
  }

  const routes = new Set();
  // Match object keys pointing to chunk arrays: "/account/api-keys": ["static/chunks/..."]
  const keyRegex = /["'](\/[A-Za-z0-9_./[\]-]*)["']\s*:\s*\[/g;
  for (const m of rawText.matchAll(keyRegex)) {
    routes.add(m[1]);
  }

  // Match sortedPages: ["/...", "/..."]
  const sortedMatch = rawText.match(/sortedPages\s*:\s*\[([\s\S]*?)\]/);
  if (sortedMatch) {
    for (const m of sortedMatch[1].matchAll(/["'](\/[A-Za-z0-9_./[\]-]*)["']/g)) {
      routes.add(m[1]);
    }
  }

  for (const route of routes) {
    if (NEXT_INTERNAL_ROUTES.has(route)) continue;
    const isApi = /^\/(?:next-)?api(?:\/|$)/.test(route);
    const isDynamic = route.includes('[') && route.includes(']');
    const tags = ['nextjs'];
    if (isDynamic) tags.push('dynamic-route');
    const value = cleanBase ? `${cleanBase}${route}` : route;
    pushAsset(map, {
      type: 'endpoint',
      value,
      classification: isApi ? 'api' : 'portal',
      tech: ['Next.js'],
      tags,
    });
  }
}

function parseGraphqlPayload(map, rawText, baseUrl = '') {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (cleanBase) {
    try {
      const u = new URL(cleanBase);
      pushAsset(map, {
        type: 'subdomain',
        value: u.hostname.toLowerCase(),
        classification: 'graphql',
        tech: ['GraphQL'],
      });
    } catch {
      // ignore invalid baseUrl
    }
  }

  const ops = [];
  let handledIntrospection = false;

  if (rawText.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText);
      const schema = parsed?.__schema || parsed?.data?.__schema;
      if (schema && Array.isArray(schema.types)) {
        handledIntrospection = true;
        const rootTypes = [
          { kind: 'query', name: schema.queryType?.name },
          { kind: 'mutation', name: schema.mutationType?.name },
          { kind: 'subscription', name: schema.subscriptionType?.name },
        ].filter((r) => r.name);

        const typeMap = new Map(schema.types.map((t) => [t.name, t]));
        for (const rt of rootTypes) {
          const def = typeMap.get(rt.name);
          for (const field of def?.fields || []) {
            if (field?.name && !field.name.startsWith('__')) {
              ops.push({ opType: rt.kind, opName: field.name, notes: field.description || '' });
            }
          }
        }
      }
    } catch {
      handledIntrospection = false;
    }
  }

  if (!handledIntrospection) {
    // 1. Compiled Apollo/GraphQL AST chunks (Webpack / Turbopack)
    const astRegex = /operation\s*:\s*["'](query|mutation|subscription)["'][\s\S]{0,160}?value\s*:\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g;
    for (const m of rawText.matchAll(astRegex)) {
      ops.push({ opType: m[1].toLowerCase(), opName: m[2], notes: '' });
    }
    // 2. Standard GraphQL SDL / operation definitions
    const sdlRegex = /\b(query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)\s*[({]/g;
    for (const m of rawText.matchAll(sdlRegex)) {
      ops.push({ opType: m[1].toLowerCase(), opName: m[2], notes: '' });
    }
  }

  for (const op of ops) {
    const value = cleanBase ? `${cleanBase}#${op.opType}:${op.opName}` : `${op.opType}:${op.opName}`;
    pushAsset(map, {
      type: 'graphql_op',
      value,
      classification: 'graphql',
      tech: ['GraphQL'],
      tags: ['graphql', op.opType],
      notes: op.notes ? String(op.notes).slice(0, 180) : '',
    });
  }
}

export function parseAssetPayload({ content = '', format = 'auto', baseUrl = '' } = {}) {
  const raw = String(content || '').trim();
  if (!raw) return { formatUsed: 'text', assets: [] };

  const map = new Map();
  let detected = format || 'auto';

  if (detected === 'auto') {
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.log?.entries && Array.isArray(parsed.log.entries)) {
          detected = 'har';
        } else if ((parsed?.openapi || parsed?.swagger) && parsed?.paths && typeof parsed.paths === 'object') {
          detected = 'openapi';
        } else if (parsed?.__schema || parsed?.data?.__schema) {
          detected = 'graphql';
        } else {
          detected = 'json';
        }
      } catch {
        const firstLine = raw.split(/\r?\n/).find((l) => l.trim());
        if (firstLine && firstLine.trim().startsWith('{')) {
          detected = 'json';
        } else {
          detected = 'text';
        }
      }
    } else if (/__BUILD_MANIFEST\b|sortedPages\s*:\s*\[/i.test(raw)) {
      detected = 'nextjs';
    } else if (
      /kind\s*:\s*["']OperationDefinition["']/.test(raw) ||
      /^\s*(?:query|mutation|subscription)\s+[A-Za-z_][A-Za-z0-9_]*\s*[({]/m.test(raw)
    ) {
      detected = 'graphql';
    } else {
      detected = 'text';
    }
  }

  if (detected === 'openapi') {
    const parsed = JSON.parse(raw);
    parseOpenApiSpec(map, parsed, baseUrl);
    return { formatUsed: 'openapi', assets: [...map.values()] };
  }

  if (detected === 'nextjs') {
    parseNextJsManifest(map, raw, baseUrl);
    return { formatUsed: 'nextjs', assets: [...map.values()] };
  }

  if (detected === 'graphql') {
    parseGraphqlPayload(map, raw, baseUrl);
    return { formatUsed: 'graphql', assets: [...map.values()] };
  }

  if (detected === 'har') {
    const parsed = JSON.parse(raw);
    const entries = parsed?.log?.entries || [];
    for (const entry of entries) {
      const url = entry?.request?.url;
      const status = Number.isFinite(Number(entry?.response?.status)) ? Number(entry.response.status) : null;
      const method = entry?.request?.method ? [String(entry.request.method).toUpperCase()] : [];
      if (url) addFromUrlString(map, url, { status_code: status, tags: method });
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
  baseUrl = '',
} = {}) {
  const ws = workspaceSlug || 'example-reference';
  const { formatUsed, assets } = parseAssetPayload({ content, format, baseUrl });
  const now = new Date().toISOString();
  let added = 0;

  for (const item of assets) {
    const res = dbRun(
      `INSERT OR IGNORE INTO assets
        (workspace_slug, type, value, source, status_code, tech_json, classification, cname, tags_json, notes, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ws,
      item.type,
      item.value,
      source,
      item.status_code ?? null,
      JSON.stringify(item.tech || []),
      item.classification || '',
      item.cname || '',
      JSON.stringify(item.tags || []),
      item.notes || '',
      now,
      now,
    );
    added += res.changes;

    if (
      res.changes === 0 &&
      (item.status_code ||
        item.classification ||
        item.cname ||
        item.notes ||
        (item.tech && item.tech.length > 0) ||
        (item.tags && item.tags.length > 0))
    ) {
      const existing = dbGet(
        'SELECT id, status_code, tech_json, classification, cname, tags_json, notes FROM assets WHERE workspace_slug = ? AND type = ? AND value = ?',
        ws,
        item.type,
        item.value,
      );
      if (existing) {
        const nextTech = JSON.stringify(mergeList(parseJsonArray(existing.tech_json), item.tech));
        const nextTags = JSON.stringify(mergeList(parseJsonArray(existing.tags_json), item.tags));
        dbRun(
          `UPDATE assets
           SET status_code = COALESCE(?, status_code),
               tech_json = ?,
               classification = CASE WHEN classification = '' THEN ? ELSE classification END,
               cname = CASE WHEN cname = '' THEN ? ELSE cname END,
               tags_json = ?,
               notes = CASE WHEN notes = '' THEN ? ELSE notes END,
               last_seen_at = ?
           WHERE id = ?`,
          item.status_code ?? null,
          nextTech,
          item.classification || '',
          item.cname || '',
          nextTags,
          item.notes || '',
          now,
          existing.id,
        );
      }
    }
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
