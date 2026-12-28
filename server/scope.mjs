const TEMPLATE_NOISE = /^(fill|template|none|n\/a|tbd|example\.com)$/i;
const URL_PATTERN = /https?:\/\/(\*?\.[a-z0-9.-]+\.[a-z]{2,}|(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+)(?::\d+)?(\/[^\s)'"`,;<>]*)?/gi;
const HOST_PATTERN = /(\*?\.[a-z0-9.-]+\.[a-z]{2,}|(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+)/gi;
const FILE_EXT_NOISE = /\.(md|py|mjs|js|ts|tsx|jsx|json|jsonl|txt|png|jpg|jpeg|svg|yaml|yml|log|csv|har|pem|crt|db|sh)$/i;
const FORBIDDEN_NOISE = new Set(['none', 'n/a', 'na', 'null', 'nil', 'false', 'and', 'or', 'only']);

export const AUTOMATED_SCAN_TOOLS = new Set([
  'nuclei',
  'sqlmap',
  'ffuf',
  'dirsearch',
  'katana',
  'dalfox',
  'arjun',
  'naabu',
]);

export const PASSIVE_ENUM_TOOLS = new Set([
  'subfinder',
  'amass',
  'gau',
  'dnsx',
]);

const jsonArrayCache = new Map();
const MAX_JSON_CACHE = 512;

function parseCachedJsonArray(raw) {
  const key = typeof raw === 'string' ? raw : '[]';
  if (jsonArrayCache.has(key)) return jsonArrayCache.get(key);
  let parsed = [];
  try {
    const val = JSON.parse(key || '[]');
    parsed = Array.isArray(val) ? val : [];
  } catch {
    parsed = [];
  }
  if (jsonArrayCache.size >= MAX_JSON_CACHE) {
    const firstKey = jsonArrayCache.keys().next().value;
    jsonArrayCache.delete(firstKey);
  }
  jsonArrayCache.set(key, parsed);
  return parsed;
}

function normalizeHost(rawHost) {
  let host = String(rawHost || '').toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('.')) host = `*${host}`;
  return host;
}

function extractPatternsFromLine(line) {
  const cleaned = String(line || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 $2');
  const found = new Set();

  // First extract explicit URLs so path-scoped rules (e.g. github.com/acme-org) keep their path prefix.
  const withoutUrls = cleaned.replace(URL_PATTERN, (_full, rawHost, rawPath = '') => {
    const host = normalizeHost(rawHost);
    if (!host || TEMPLATE_NOISE.test(host)) return ' ';
    const cleanPath = String(rawPath || '')
      .split(/[?#]/)[0]
      .replace(/\/+$/, '');
    if (cleanPath && cleanPath !== '/') {
      found.add(`${host}${cleanPath.toLowerCase()}`);
    } else {
      found.add(host);
    }
    return ' ';
  });

  // Then extract bare hosts and wildcards from remaining text.
  for (const match of withoutUrls.matchAll(HOST_PATTERN)) {
    const host = normalizeHost(match[1]);
    if (!host || TEMPLATE_NOISE.test(host)) continue;
    if (FILE_EXT_NOISE.test(host)) continue;
    found.add(host);
  }
  return [...found];
}

export function parseScopeMarkdown(scopeText = '', projectText = '', attackerLedgerText = '') {
  const inScope = new Set();
  const outOfScope = new Set();
  const forbiddenTools = new Set();
  const customHeaders = {};
  let maxRps = 0;
  let noAutomatedScanners = false;

  const combined = `${scopeText}\n${projectText}\n${attackerLedgerText}`;
  const explicitNoAutoFalse = /(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}No\s+automated\s+scans\*{0,2}\s*:\s*(?:false|no|0)\b/i.test(combined);
  if (
    !explicitNoAutoFalse &&
    /NO AUTOMATED SCANNERS|Do not run any automated scans|no\s+automated\s+(?:vulnerability\s+)?scanners?|(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}No\s+automated\s+scans\*{0,2}\s*:\s*(?:true|yes|1)\b/i.test(
      combined,
    )
  ) {
    noAutomatedScanners = true;
  }

  // Match bold or plain markdown bullets/lines: `- Forbidden tools: ...` or `**Forbidden tools:** ...`
  const forbiddenRegex = /(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}Forbidden\s+tools\*{0,2}\s*:\s*([^\n]+)/gim;
  for (const m of scopeText.matchAll(forbiddenRegex)) {
    for (const token of m[1].split(/[,;\s]+/)) {
      const clean = token.replace(/[`*()]/g, '').trim().toLowerCase();
      if (clean && !FORBIDDEN_NOISE.has(clean) && /^[a-z0-9_-]{2,24}$/.test(clean)) {
        forbiddenTools.add(clean);
      }
    }
  }

  // Auto-parse required/custom HTTP headers from policy lines
  const headerRegex = /(?:required|custom|identify[^\n]*with)\s+headers?\s*:\s*`?([A-Za-z][A-Za-z0-9-]{1,63})\s*:\s*([^`\r\n]+)`?/gi;
  for (const m of scopeText.matchAll(headerRegex)) {
    const key = m[1].trim();
    const val = m[2].trim().replace(/[.;]+$/, '').trim();
    if (key && val) {
      customHeaders[key] = val;
    }
  }

  // Auto-parse max RPS from explicit directive first, then natural-language policy rules
  const explicitRpsMatch = scopeText.match(
    /(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}(?:max[\s_-]*rps|rate[\s_-]*limit)\*{0,2}\s*:\s*(\d+(?:\.\d+)?)/im,
  );
  if (explicitRpsMatch) {
    const n = Number(explicitRpsMatch[1]);
    if (Number.isFinite(n) && n > 0) maxRps = n;
  } else {
    const proseRpsMatch = scopeText.match(
      /(?:stay\s+under|under|max(?:imum)?(?:\s+rate)?|<=?)\s*(\d+(?:\.\d+)?)\s*(?:requests?\s+per\s+second|req\/s|rps)\b/i,
    );
    if (proseRpsMatch) {
      const n = Number(proseRpsMatch[1]);
      if (Number.isFinite(n) && n > 0) maxRps = n;
    }
  }

  let section = 'none';
  for (const rawLine of scopeText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^#{1,3}\s+/.test(line)) {
      if (/out[\s-]*of[\s-]*scope|exclud/i.test(line)) {
        section = 'out';
      } else if (/in[\s-]*scope/i.test(line)) {
        section = 'in';
      } else if (/forbidden|hard program rule|policy/i.test(line)) {
        section = 'rules';
      } else {
        section = 'other';
      }
      continue;
    }

    if (section !== 'in' && section !== 'out') continue;
    if (/^\|\s*(Asset|Domain|Target|---)/i.test(line)) continue;
    if (/^\(fill/i.test(line)) continue;

    const targetSlice = line.startsWith('|')
      ? (line.split('|')[1] || '')
      : line;

    for (const pat of extractPatternsFromLine(targetSlice)) {
      if (section === 'out') {
        outOfScope.add(pat);
      } else {
        inScope.add(pat);
      }
    }
  }

  // Fallback 1: inspect `- Scope IN:` / `- Scope OUT:` in ATTACKER-LEDGER.md or PROJECT.md
  if (attackerLedgerText || projectText) {
    const fallbackSrc = `${projectText}\n${attackerLedgerText}`;
    if (outOfScope.size === 0) {
      for (const m of fallbackSrc.matchAll(/^-\s*(?:Scope\s+OUT|Out[\s-]*of[\s-]*Scope)\s*:\s*(.+)$/gim)) {
        if (!/^\s*(?:fill|pending|\(|none|n\/a)/i.test(m[1])) {
          for (const pat of extractPatternsFromLine(m[1])) {
            outOfScope.add(pat);
          }
        }
      }
    }
    if (inScope.size === 0) {
      for (const m of fallbackSrc.matchAll(/^-\s*(?:Scope\s+IN|In[\s-]*Scope|Scope)\s*:\s*(.+)$/gim)) {
        if (!/^\s*(?:fill|pending|\(|none|n\/a|jelas)/i.test(m[1])) {
          for (const pat of extractPatternsFromLine(m[1])) {
            if (!outOfScope.has(pat)) inScope.add(pat);
          }
        }
      }
    }
  }

  // Fallback 2: inspect `- Target:` in PROJECT.md when scope.md & ATTACKER-LEDGER.md have no explicit hosts
  if (inScope.size === 0 && projectText) {
    const targetMatch = projectText.match(/^-\s*Target\s*:\s*(.+)$/im);
    if (targetMatch && !/^\s*(fill|pending|\()/i.test(targetMatch[1])) {
      for (const pat of extractPatternsFromLine(targetMatch[1])) {
        if (!outOfScope.has(pat)) inScope.add(pat);
      }
    }
  }

  return {
    inScope: [...inScope],
    outOfScope: [...outOfScope],
    forbiddenTools: [...forbiddenTools],
    noAutomatedScanners,
    customHeaders,
    maxRps,
  };
}

export function extractTargetParts(targetStr) {
  if (!targetStr || typeof targetStr !== 'string') {
    return { host: '', pathname: '/', hasExplicitPath: false };
  }
  const trimmed = targetStr.trim();
  if (!trimmed) {
    return { host: '', pathname: '/', hasExplicitPath: false };
  }
  try {
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const rawPath = u.pathname || '/';
    const pathname = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : '/';
    const hasExplicitPath = pathname !== '/';
    return { host, pathname, hasExplicitPath };
  } catch {
    const host = trimmed.split(/[/:?#]/)[0].toLowerCase();
    return { host, pathname: '/', hasExplicitPath: false };
  }
}

export function extractHostname(targetStr) {
  return extractTargetParts(targetStr).host;
}

export function isLoopbackHost(host) {
  const h = (host || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0';
}

function hostMatchesPattern(host, pattern) {
  if (!host || !pattern) return false;
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return h === suffix || h.endsWith(`.${suffix}`);
  }
  return h === p;
}

function patternMatchesTarget({ host, pathname, isConnect = false, isOutOfScope = false }, pattern) {
  if (!host || !pattern) return false;
  const p = String(pattern).toLowerCase().trim();
  const slashIdx = p.indexOf('/');
  if (slashIdx === -1) {
    return hostMatchesPattern(host, p);
  }
  const patHost = p.slice(0, slashIdx);
  const patPath = p.slice(slashIdx).replace(/\/+$/, '') || '/';
  if (!hostMatchesPattern(host, patHost)) return false;

  // During initial HTTPS CONNECT handshake (before path is decrypted via MITM),
  // allow in-scope path rules so MITM can inspect and enforce the inner path;
  // do not block on path-scoped OOS rules until inner path is visible.
  if (isConnect) {
    return !isOutOfScope;
  }

  const targetPath = (pathname || '/').toLowerCase();
  return targetPath === patPath || targetPath.startsWith(`${patPath}/`);
}

export function checkScope(workspaceRow, targetStr, toolName = null, opts = {}) {
  const tool = toolName ? String(toolName).trim().toLowerCase() : null;
  const parts = extractTargetParts(targetStr);
  const { host, pathname } = parts;
  const isConnect = Boolean(opts?.isConnect);

  if (workspaceRow && tool) {
    const forbidden = parseCachedJsonArray(workspaceRow.forbidden_tools_json);
    if (forbidden.includes(tool)) {
      return {
        allowed: false,
        host,
        reason: `Tool "${tool}" is forbidden by ${workspaceRow.slug}/scope.md policy.`,
      };
    }
    if (Number(workspaceRow.no_automated_scans) === 1 && AUTOMATED_SCAN_TOOLS.has(tool) && !isLoopbackHost(host)) {
      return {
        allowed: false,
        host,
        reason: `Automated scan tool "${tool}" is disabled by ${workspaceRow.slug}/scope.md (no automated scanners).`,
      };
    }
  }

  if (isLoopbackHost(host)) {
    return { allowed: true, host, reason: 'Loopback local test target allowed.' };
  }

  if (!workspaceRow) {
    return {
      allowed: false,
      host,
      reason: 'No active workspace selected; external targets require an explicit workspace scope.',
    };
  }

  const inScope = parseCachedJsonArray(workspaceRow.in_scope_json);
  const outOfScope = parseCachedJsonArray(workspaceRow.out_of_scope_json);

  for (const pat of outOfScope) {
    const p = String(pat).toLowerCase().trim();
    if (!patternMatchesTarget({ host, pathname, isConnect, isOutOfScope: true }, p)) continue;

    // Allow passive subdomain enumeration tools (subfinder/amass/gau/dnsx) on root domain
    // when the OOS rule is exact-apex only (e.g. `acme-demo.test`) and wildcard `*.acme-demo.test` is in-scope.
    const isExactApexOos = !p.startsWith('*.') && !p.includes('/') && p === host;
    const hasWildcardInScope = inScope.some((inc) => String(inc).toLowerCase().trim() === `*.${host}`);
    if (isExactApexOos && hasWildcardInScope && tool && PASSIVE_ENUM_TOOLS.has(tool)) {
      continue;
    }

    return {
      allowed: false,
      host,
      reason: `Host "${host}" matched out-of-scope rule "${pat}" (deny-wins).`,
    };
  }

  if (/pending|template/i.test(workspaceRow.authorization || '')) {
    return {
      allowed: false,
      host,
      reason: `Workspace "${workspaceRow.slug}" authorization is pending in PROJECT.md.`,
    };
  }

  if (inScope.length === 0) {
    return {
      allowed: false,
      host,
      reason: `Workspace "${workspaceRow.slug}" has no parsed in-scope hosts in scope.md/PROJECT.md.`,
    };
  }

  for (const pat of inScope) {
    if (patternMatchesTarget({ host, pathname, isConnect, isOutOfScope: false }, pat)) {
      return {
        allowed: true,
        host,
        reason: `Matched in-scope rule "${pat}".`,
      };
    }
  }

  const pathScopedHint = inScope.find((pat) => {
    const p = String(pat).toLowerCase();
    const idx = p.indexOf('/');
    return idx !== -1 && hostMatchesPattern(host, p.slice(0, idx));
  });
  if (pathScopedHint) {
    return {
      allowed: false,
      host,
      reason: `URL "${targetStr}" is outside path-scoped in-scope rule "${pathScopedHint}".`,
    };
  }

  return {
    allowed: false,
    host,
    reason: `Host "${host}" is not in "${workspaceRow.slug}" in-scope allowlist.`,
  };
}
