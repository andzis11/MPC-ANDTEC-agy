const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'apikey',
  'x-auth-token',
  'x-access-token',
  'x-workos-authorization',
  'x-csrf-token',
  'x-xsrf-token',
  'x-amz-security-token',
  'x-session-token',
]);

function redactCookiePairs(raw) {
  return String(raw || '')
    .split(';')
    .map((part) => {
      const idx = part.indexOf('=');
      if (idx === -1) return part;
      const name = part.slice(0, idx);
      return `${name}=[REDACTED]`;
    })
    .join(';');
}

function redactSetCookie(raw) {
  const parts = String(raw || '').split(';');
  if (parts.length === 0) return '[REDACTED]';
  const eqIdx = parts[0].indexOf('=');
  if (eqIdx === -1) {
    parts[0] = '[REDACTED]';
  } else {
    parts[0] = `${parts[0].slice(0, eqIdx)}=[REDACTED]`;
  }
  return parts.join(';');
}

export function redactHeaderValue(name, value) {
  const lower = String(name || '').toLowerCase().trim();
  const strVal = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  if (!SENSITIVE_HEADER_NAMES.has(lower)) {
    return redactSensitiveText(strVal);
  }
  if (lower === 'authorization' || lower === 'proxy-authorization') {
    const spaceIdx = strVal.trim().indexOf(' ');
    if (spaceIdx > 0 && spaceIdx < 20) {
      return `${strVal.trim().slice(0, spaceIdx)} [REDACTED]`;
    }
    return '[REDACTED]';
  }
  if (lower === 'cookie') {
    return redactCookiePairs(strVal);
  }
  if (lower === 'set-cookie') {
    return redactSetCookie(strVal);
  }
  return '[REDACTED]';
}

export function redactHeadersObject(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    out[k] = redactHeaderValue(k, v);
  }
  return out;
}

const TOKEN_PREFIX_REGEX = new RegExp(
  `\\b(?:sk-(?:live-|proj-|ant-)?[A-Za-z0-9_-]{16,}|(?:${['gh' + 'p', 'gh' + 'o', 'github_pat'].join('|')})_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\\b`,
  'g',
);

export function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  if (!text) return text;

  // 1. Authorization / Proxy-Authorization header lines
  text = text.replace(
    /^(\s*(?:Proxy-)?Authorization\s*:\s*)(?:([A-Za-z][A-Za-z0-9._-]{1,18})\s+)?([^\r\n]+)$/gim,
    (_m, prefix, scheme) => (scheme ? `${prefix}${scheme} [REDACTED]` : `${prefix}[REDACTED]`),
  );

  // 2. Cookie header lines
  text = text.replace(
    /^(\s*Cookie\s*:\s*)([^\r\n]+)$/gim,
    (_m, prefix, val) => `${prefix}${redactCookiePairs(val)}`,
  );

  // 3. Set-Cookie header lines (preserve HttpOnly / Secure / SameSite attributes)
  text = text.replace(
    /^(\s*Set-Cookie\s*:\s*)([^\r\n]+)$/gim,
    (_m, prefix, val) => `${prefix}${redactSetCookie(val)}`,
  );

  // 4. Other sensitive HTTP header lines
  text = text.replace(
    /^(\s*(?:X-Api-Key|Api-Key|ApiKey|X-Auth-Token|X-Access-Token|X-Workos-Authorization|X-Csrf-Token|X-Xsrf-Token|X-Amz-Security-Token|X-Session-Token)\s*:\s*)([^\r\n]+)$/gim,
    '$1[REDACTED]',
  );

  // 5. Sensitive URL query parameters
  text = text.replace(
    /([?&](?:access_token|refresh_token|id_token|api_key|apikey|token|secret|password|client_secret|session_id|session_token)=)([^&\s"'`<>]+)/gi,
    '$1[REDACTED]',
  );

  // 6. Sensitive JSON string fields
  text = text.replace(
    /("(?:access_token|refresh_token|id_token|api_key|apiKey|client_secret|clientSecret|password|secret|private_key|privateKey|sessionToken|session_token|authorization)"\s*:\s*)"([^"\r\n]+)"/gi,
    '$1"[REDACTED]"',
  );

  // 7. Inline Bearer tokens in prose / curl commands
  text = text.replace(
    /\b(Bearer\s+)(?!\[REDACTED\])([A-Za-z0-9._~+/=-]{8,})/gi,
    '$1[REDACTED]',
  );

  // 8. Raw JWT tokens (header.payload.signature)
  text = text.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED_JWT]',
  );

  // 9. Well-known API key prefixes
  text = text.replace(TOKEN_PREFIX_REGEX, '[REDACTED_SECRET]');

  return text;
}

export function formatRedactedTrafficReceipt(tr) {
  if (!tr) return '';
  let reqHeaders = {};
  try {
    reqHeaders = JSON.parse(tr.req_headers_json || '{}');
  } catch {
    reqHeaders = {};
  }
  const redactedReqHeaders = redactHeadersObject(reqHeaders);
  const headerLines = [];
  for (const [k, v] of Object.entries(redactedReqHeaders)) {
    const lower = k.toLowerCase();
    if (
      SENSITIVE_HEADER_NAMES.has(lower) ||
      lower === 'host' ||
      lower === 'content-type' ||
      lower.startsWith('x-')
    ) {
      headerLines.push(`${k}: ${v}`);
    }
  }

  const parts = [`${tr.method} ${redactSensitiveText(tr.url)} -> HTTP ${tr.status_code ?? 'N/A'}`];
  if (headerLines.length > 0) {
    parts.push('--- Request Headers (Redacted) ---', ...headerLines.slice(0, 10));
  }
  if (tr.req_body) {
    parts.push('--- Request Body (Redacted) ---', redactSensitiveText(String(tr.req_body)).slice(0, 220));
  }
  if (tr.res_body) {
    parts.push('--- Response Body (Redacted) ---', redactSensitiveText(String(tr.res_body)).slice(0, 320));
  }
  return redactSensitiveText(parts.join('\n'));
}
