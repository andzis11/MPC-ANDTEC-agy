const TEMPLATE_NOISE = /^(fill|template|none|n\/a|tbd|example\.com)$/i;
const HOST_PATTERN = /(?:https?:\/\/)?(\*?\.[a-z0-9.-]+\.[a-z]{2,}|(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+)/gi;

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

function extractPatternsFromLine(line) {
  const cleaned = line
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 $2');
  const found = new Set();
  for (const match of cleaned.matchAll(HOST_PATTERN)) {
    let host = match[1].toLowerCase().replace(/\.+$/, '');
    if (host.startsWith('.')) host = `*${host}`;
    if (TEMPLATE_NOISE.test(host)) continue;
    if (/\.(md|py|mjs|js|ts|json|txt|png|jpg|yaml|yml)$/i.test(host) && !host.includes('://')) {
      continue;
    }
    found.add(host);
  }
  return [...found];
}

export function parseScopeMarkdown(scopeText = '', projectText = '') {
  const inScope = new Set();
  const outOfScope = new Set();
  const forbiddenTools = new Set();
  let noAutomatedScanners = false;

  const combined = `${scopeText}\n${projectText}`;
  if (/NO AUTOMATED SCANNERS|Do not run any automated scans/i.test(combined)) {
    noAutomatedScanners = true;
  }

  const forbiddenMatch = scopeText.match(/\*\*Forbidden tools:\*\*\s*([^\n]+)/i);
  if (forbiddenMatch) {
    for (const token of forbiddenMatch[1].split(/[,;\s]+/)) {
      const clean = token.replace(/[`*]/g, '').trim().toLowerCase();
      if (clean && /^[a-z0-9_-]{2,24}$/.test(clean)) {
        forbiddenTools.add(clean);
      }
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

  // Fallback: inspect `- Target:` in PROJECT.md when scope.md has no explicit entries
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
  };
}

export function extractHostname(targetStr) {
  if (!targetStr || typeof targetStr !== 'string') return '';
  const trimmed = targetStr.trim();
  if (!trimmed) return '';
  try {
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    const u = new URL(withScheme);
    return u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return trimmed.split(/[/:?#]/)[0].toLowerCase();
  }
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

export function checkScope(workspaceRow, targetStr, toolName = null) {
  const tool = toolName ? String(toolName).trim().toLowerCase() : null;
  const host = extractHostname(targetStr);

  if (workspaceRow && tool) {
    let forbidden = [];
    try {
      forbidden = JSON.parse(workspaceRow.forbidden_tools_json || '[]');
    } catch {
      forbidden = [];
    }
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

  let inScope = [];
  let outOfScope = [];
  try {
    inScope = JSON.parse(workspaceRow.in_scope_json || '[]');
    outOfScope = JSON.parse(workspaceRow.out_of_scope_json || '[]');
  } catch {
    inScope = [];
    outOfScope = [];
  }

  for (const pat of outOfScope) {
    if (hostMatchesPattern(host, pat)) {
      return {
        allowed: false,
        host,
        reason: `Host "${host}" matched out-of-scope rule "${pat}" (deny-wins).`,
      };
    }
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
    if (hostMatchesPattern(host, pat)) {
      return {
        allowed: true,
        host,
        reason: `Matched in-scope rule "${pat}".`,
      };
    }
  }

  return {
    allowed: false,
    host,
    reason: `Host "${host}" is not in "${workspaceRow.slug}" in-scope allowlist.`,
  };
}
