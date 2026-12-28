import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BUGBOUNTY_ROOT, TARGETS_ROOT, WORKFLOW_ROOT } from './config.mjs';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { broadcast } from './events.mjs';
import { formatRedactedTrafficReceipt, redactSensitiveText } from './redact.mjs';

const NON_FINDING_PREFIX = /^(SAFE-NEGATIVE-SPACE|VERIFICATION-REPORT|phase\d|tested-safe|candidates-|dashboard-api-surface|trace-|F00-session)/i;

function classifyFindingState(lines, content) {
  const titleLine = lines.find((l) => /^#\s+/.test(l.trim())) || '';
  if (/\[(?:DISPROVEN|FALSE[\s_-]*POSITIVE|FP)\]/i.test(titleLine)) return 'false_positive';
  if (/\[(?:DUPLICATE|DUP)\]/i.test(titleLine)) return 'duplicate';

  // 1. Prefer explicit metadata lines (- State:, - Status:, - Verdict:, - Decision:, - Finding state:)
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/dedup\s+verdict|duplicate\s+risk|fp[\s-]?check/i.test(line)) continue;
    const m = line.match(
      /^(?:[-*#]+\s*)?\*{0,2}(?:Finding\s+state|State|Status|Verdict|Decision|Disposition)\*{0,2}\s*:\*{0,2}\s*(.+)$/i,
    );
    if (!m) continue;
    const val = m[1].trim();
    const negated = /\b(?:not\s+(?:a\s+)?|bukan\s+|no\s+|0\s+)/i.test(val);

    if (/(?<![A-Z_])(?:REPRODUCED_NOT_REPORTABLE|NOT_REPRODUCED|UNTESTED|INCONCLUSIVE|BLOCKED|ENVIRONMENT_LIMITATION|UNKNOWN|NEED\s+MORE\s+EVIDENCE)(?![A-Z_])/i.test(val)) {
      return 'candidate';
    }
    if (!negated && /(?<![A-Z_])(?:FALSE[\s_-]*POSITIVE|DISPROVEN|FALSIFIED|OUT\s+OF\s+SCOPE|DESIGN\s+DECISION)(?![A-Z_])/i.test(val)) {
      return 'false_positive';
    }
    if (!negated && /(?<![A-Z_])(?:KNOWN\s*\/\s*DUPLICATE|POSSIBLE\s+DUPLICATE|EXACT_DUPLICATE|LIKELY_DUPLICATE|DUPLICATE)(?![A-Z_])/i.test(val)) {
      return 'duplicate';
    }
    if (!negated && /(?<![A-Z_])(?:SUBMISSION_READY|READY\s+TO\s+SUBMIT|VERIFIED|VALID|CONFIRMED|TRUE\s+POSITIVE|SURVIVE_TEMPERED|REPRODUCED)(?![A-Z_])/i.test(val)) {
      return 'confirmed';
    }
  }

  // 2. Fallback body scan after removing negated checklist/boilerplate lines
  const filteredBody = lines
    .filter(
      (ln) =>
        !/exclusion|always-rejected|not\s+(?:a\s+)?(?:false\s+positive|duplicate)|confirmed\s+(?:this\s+is\s+)?not|bukan\s+|0\s+duplicate|no\s+(?:prior\s+)?duplicate|duplicate\s+risk|dedup\s+check/i.test(
          ln,
        ),
    )
    .join('\n');

  if (/(?<![A-Z_])(?:REPRODUCED_NOT_REPORTABLE|NOT_REPRODUCED)(?![A-Z_])/i.test(filteredBody)) {
    return 'candidate';
  }
  if (/(?<![A-Z_])(?:FALSE[\s_-]*POSITIVE|DISPROVEN|FALSIFIED)(?![A-Z_])/i.test(filteredBody)) {
    return 'false_positive';
  }
  if (/(?<![A-Z_])(?:KNOWN\s*\/\s*DUPLICATE|EXACT_DUPLICATE|LIKELY_DUPLICATE)(?![A-Z_])/i.test(filteredBody)) {
    return 'duplicate';
  }
  if (
    /(?<![A-Z_])(?:SUBMISSION_READY|READY\s+TO\s+SUBMIT|VERIFIED|CONFIRMED|TRUE\s+POSITIVE|SURVIVE_TEMPERED|REPRODUCED)(?![A-Z_])/i.test(
      filteredBody || content,
    )
  ) {
    return 'confirmed';
  }
  return 'candidate';
}

function scoreToSeverity(score) {
  if (score >= 9.0) return 'critical';
  if (score >= 7.0) return 'high';
  if (score >= 4.0) return 'medium';
  if (score > 0) return 'low';
  return 'info';
}

function parseFindingMarkdown(filePath, content) {
  const lines = content.split(/\r?\n/);
  const titleLine = lines.find((l) => /^#\s+/.test(l.trim()));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : path.basename(filePath, '.md');

  const cweMatch = content.match(/\b(CWE-\d+)\b/i);
  const cwe = cweMatch ? cweMatch[1].toUpperCase() : '';

  const classMatch = content.match(/^-\s*Class\s*:\s*([^\n]+)/im);
  const vulnClass = classMatch ? classMatch[1].trim() : '';

  const cvssVecMatch = content.match(/CVSS:(?:3\.[01]|4\.0)\/[A-Za-z0-9:/._-]+/);
  const cvssVector = cvssVecMatch ? cvssVecMatch[0] : '';

  let cvssScore = null;
  const scoreMatch = content.match(/=\s*\*?\*?(\d+(?:\.\d+)?)\s+(Critical|High|Medium|Low|Informational)/i);
  if (scoreMatch) {
    cvssScore = Number(scoreMatch[1]);
  }

  let severity = 'medium';
  const downgradeMatch = content.match(/DOWNGRADED\s+(?:ke|to)\s+(Critical|High|Medium|Low|Informational)/i);
  const sevLineMatch = content.match(/^-\s*Severity(?:\s*\/\s*Score)?\s*:\s*([^\n]+)/im);
  if (downgradeMatch) {
    const raw = downgradeMatch[1].toLowerCase();
    severity = raw === 'informational' ? 'info' : raw;
  } else if (cvssScore !== null) {
    severity = scoreToSeverity(cvssScore);
  } else if (sevLineMatch) {
    const m = sevLineMatch[1].match(/\b(Critical|High|Medium|Low|Info|Informational)\b/i);
    if (m) {
      severity = m[1].toLowerCase().startsWith('info') ? 'info' : m[1].toLowerCase();
    }
  }

  const state = classifyFindingState(lines, content);

  const summaryLines = lines
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
    .slice(0, 4)
    .join(' ');

  return {
    title,
    vulnClass,
    cwe,
    severity,
    cvssVector,
    cvssScore,
    state,
    summary: summaryLines.slice(0, 400),
  };
}

export function syncWorkspaceFindings(slug) {
  const findingsDir = path.join(TARGETS_ROOT, slug, 'findings');
  if (!fs.existsSync(findingsDir)) return 0;

  let count = 0;
  const now = new Date().toISOString();
  const entries = fs.readdirSync(findingsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    if (NON_FINDING_PREFIX.test(entry.name)) continue;

    const fullPath = path.join(findingsDir, entry.name);
    const relPath = path.relative(WORKFLOW_ROOT, fullPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseFindingMarkdown(fullPath, content);
    const id = `fs_${crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 12)}`;

    const existing = dbGet('SELECT id, gate_status FROM findings WHERE id = ?', id);
    if (existing) {
      dbRun(
        `UPDATE findings
         SET title = ?, vuln_class = ?, cwe = ?, severity = ?, cvss_vector = ?, cvss_score = ?,
             state = ?, file_path = ?, summary = ?, updated_at = ?
         WHERE id = ?`,
        parsed.title,
        parsed.vulnClass,
        parsed.cwe,
        parsed.severity,
        parsed.cvssVector,
        parsed.cvssScore,
        parsed.state,
        relPath,
        parsed.summary,
        now,
        id,
      );
    } else {
      dbRun(
        `INSERT INTO findings
          (id, workspace_slug, task_id, title, vuln_class, cwe, severity, cvss_vector, cvss_score,
           state, file_path, summary, poc_command, gate_status, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)`,
        id,
        slug,
        parsed.title,
        parsed.vulnClass,
        parsed.cwe,
        parsed.severity,
        parsed.cvssVector,
        parsed.cvssScore,
        parsed.state,
        relPath,
        parsed.summary,
        now,
        now,
      );
    }
    count += 1;
  }
  return count;
}

export function listFindings({ workspaceSlug = null, severity = null, state = null } = {}) {
  const clauses = [];
  const params = [];
  if (workspaceSlug) {
    clauses.push('workspace_slug = ?');
    params.push(workspaceSlug);
  }
  if (severity) {
    clauses.push('severity = ?');
    params.push(severity.toLowerCase());
  }
  if (state) {
    clauses.push('state = ?');
    params.push(state.toLowerCase());
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = dbAll(
    `SELECT * FROM findings ${where}
     ORDER BY CASE severity
       WHEN 'critical' THEN 1
       WHEN 'high' THEN 2
       WHEN 'medium' THEN 3
       WHEN 'low' THEN 4
       ELSE 5 END, updated_at DESC`,
    ...params,
  );
  return rows.map((r) => ({
    ...r,
    evidence: dbAll('SELECT * FROM finding_evidence WHERE finding_id = ? ORDER BY id DESC', r.id),
  }));
}

export function getConfirmedFindingsStats() {
  const rows = dbAll(
    `SELECT severity, COUNT(*) AS count
     FROM findings
     WHERE state IN ('confirmed', 'reproduced')
     GROUP BY severity`,
  );
  const stats = { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 };
  for (const row of rows) {
    const key = row.severity in stats ? row.severity : 'info';
    stats[key] = Number(row.count);
    if (key !== 'info') stats.total += Number(row.count);
  }
  return stats;
}

export function createFinding(payload) {
  const now = new Date().toISOString();
  const id = `fnd_${crypto.randomBytes(5).toString('hex')}`;
  const severity = String(payload.severity || 'medium').toLowerCase();
  const state = String(payload.state || 'candidate').toLowerCase();
  dbRun(
    `INSERT INTO findings
      (id, workspace_slug, task_id, title, vuln_class, cwe, severity, cvss_vector, cvss_score,
       state, file_path, summary, poc_command, gate_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
    id,
    payload.workspace_slug || 'example-reference',
    payload.task_id || null,
    payload.title || 'Untitled Finding',
    payload.vuln_class || '',
    payload.cwe || '',
    severity,
    payload.cvss_vector || '',
    payload.cvss_score ?? null,
    state,
    payload.file_path || '',
    payload.summary || '',
    payload.poc_command || '',
    now,
    now,
  );

  if (payload.evidence_kind && payload.evidence_ref) {
    const shouldRedact = payload.redact !== false;
    let evExcerpt = String(payload.evidence_excerpt || '');
    if (!evExcerpt && payload.evidence_kind === 'traffic') {
      const tr = dbGet(
        'SELECT method, url, status_code, req_headers_json, req_body, res_body FROM traffic_logs WHERE id = ?',
        String(payload.evidence_ref),
      );
      if (tr) {
        evExcerpt = shouldRedact
          ? formatRedactedTrafficReceipt(tr)
          : `${tr.method} ${tr.url} -> HTTP ${tr.status_code}\n${String(tr.res_body || '').slice(0, 300)}`;
      }
    } else if (shouldRedact && evExcerpt) {
      evExcerpt = redactSensitiveText(evExcerpt);
    }
    dbRun(
      'INSERT INTO finding_evidence (finding_id, kind, ref_id, excerpt, created_at) VALUES (?, ?, ?, ?, ?)',
      id,
      payload.evidence_kind,
      String(payload.evidence_ref),
      evExcerpt,
      now,
    );
  }

  const created = dbGet('SELECT * FROM findings WHERE id = ?', id);
  broadcast('findings_updated', getConfirmedFindingsStats());
  return created;
}

export function updateFinding(id, patch) {
  const existing = dbGet('SELECT * FROM findings WHERE id = ?', id);
  if (!existing) return null;
  const now = new Date().toISOString();
  dbRun(
    `UPDATE findings
     SET title = ?, vuln_class = ?, cwe = ?, severity = ?, cvss_vector = ?, cvss_score = ?,
         state = ?, summary = ?, poc_command = ?, gate_status = ?, updated_at = ?
     WHERE id = ?`,
    patch.title ?? existing.title,
    patch.vuln_class ?? existing.vuln_class,
    patch.cwe ?? existing.cwe,
    (patch.severity ?? existing.severity).toLowerCase(),
    patch.cvss_vector ?? existing.cvss_vector,
    patch.cvss_score !== undefined ? patch.cvss_score : existing.cvss_score,
    (patch.state ?? existing.state).toLowerCase(),
    patch.summary ?? existing.summary,
    patch.poc_command ?? existing.poc_command,
    patch.gate_status ?? existing.gate_status,
    now,
    id,
  );
  if (patch.evidence_kind && patch.evidence_ref) {
    const shouldRedact = patch.redact !== false;
    const rawEx = String(patch.evidence_excerpt || '');
    dbRun(
      'INSERT INTO finding_evidence (finding_id, kind, ref_id, excerpt, created_at) VALUES (?, ?, ?, ?, ?)',
      id,
      patch.evidence_kind,
      String(patch.evidence_ref),
      shouldRedact ? redactSensitiveText(rawEx) : rawEx,
      now,
    );
  }
  const updated = dbGet('SELECT * FROM findings WHERE id = ?', id);
  broadcast('findings_updated', getConfirmedFindingsStats());
  return updated;
}

function runPythonScript(scriptPath, args) {
  return new Promise((resolve) => {
    const child = spawn('python3', [scriptPath, ...args], {
      cwd: WORKFLOW_ROOT,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.on('error', (err) => {
      resolve({ exitCode: 1, stdout: '', stderr: err.message });
    });
  });
}

export async function calculateCvss(vector) {
  if (!vector || typeof vector !== 'string') {
    throw new Error('CVSS vector is required.');
  }
  const script = path.join(BUGBOUNTY_ROOT, 'tools', 'cvss_calc.py');
  const res = await runPythonScript(script, [vector.trim()]);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr || res.stdout || 'CVSS calculation failed.');
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    return { raw: res.stdout };
  }
}

export function addFindingEvidence(findingId, { kind = 'traffic', ref_id, excerpt = '', redact = true } = {}) {
  const existing = dbGet('SELECT * FROM findings WHERE id = ?', findingId);
  if (!existing) return null;
  if (!ref_id) throw new Error('Evidence ref_id is required.');

  const shouldRedact = redact !== false;
  const now = new Date().toISOString();
  let finalExcerpt = String(excerpt || '');
  if (!finalExcerpt && kind === 'traffic') {
    const tr = dbGet(
      'SELECT method, url, status_code, req_headers_json, req_body, res_body FROM traffic_logs WHERE id = ?',
      String(ref_id),
    );
    if (tr) {
      finalExcerpt = shouldRedact
        ? formatRedactedTrafficReceipt(tr)
        : `${tr.method} ${tr.url} -> HTTP ${tr.status_code}\n${String(tr.res_body || '').slice(0, 300)}`;
    }
  } else if (!finalExcerpt && kind === 'oob') {
    const oh = dbGet('SELECT method, token, remote_ip, path, body FROM oob_hits WHERE id = ?', Number(ref_id));
    if (oh) {
      finalExcerpt = `${oh.method} /t/${oh.token} from ${oh.remote_ip} (${oh.path})\n${String(oh.body || '').slice(0, 200)}`;
    }
  }

  if (shouldRedact && finalExcerpt) {
    finalExcerpt = redactSensitiveText(finalExcerpt);
  }

  const res = dbRun(
    'INSERT INTO finding_evidence (finding_id, kind, ref_id, excerpt, created_at) VALUES (?, ?, ?, ?, ?)',
    findingId,
    kind,
    String(ref_id),
    finalExcerpt,
    now,
  );
  dbRun('UPDATE findings SET updated_at = ? WHERE id = ?', now, findingId);
  const evidence = dbAll('SELECT * FROM finding_evidence WHERE finding_id = ? ORDER BY id DESC', findingId);
  const added = dbGet('SELECT * FROM finding_evidence WHERE id = ?', res.lastInsertRowid);
  broadcast('findings_updated', getConfirmedFindingsStats());
  return { added, evidence, redacted: shouldRedact };
}

export function deleteFindingEvidence(findingId, evidenceId) {
  const res = dbRun('DELETE FROM finding_evidence WHERE id = ? AND finding_id = ?', Number(evidenceId), findingId);
  if (res.changes === 0) return null;
  const evidence = dbAll('SELECT * FROM finding_evidence WHERE finding_id = ? ORDER BY id DESC', findingId);
  broadcast('findings_updated', getConfirmedFindingsStats());
  return { ok: true, evidence };
}

export function exportFindingToMarkdown(findingId) {
  const finding = dbGet('SELECT * FROM findings WHERE id = ?', findingId);
  if (!finding) return null;
  const slug = finding.workspace_slug;
  if (!slug || !/^[A-Za-z0-9._-]+$/.test(slug)) {
    throw new Error('Invalid workspace_slug on finding.');
  }
  const wsDir = path.join(TARGETS_ROOT, slug);
  if (!fs.existsSync(wsDir)) {
    throw new Error(`Target workspace directory does not exist: targets/${slug}`);
  }
  const findingsDir = path.join(wsDir, 'findings');
  fs.mkdirSync(findingsDir, { recursive: true });

  let outPath = '';
  if (finding.file_path) {
    const candidate = path.isAbsolute(finding.file_path)
      ? finding.file_path
      : path.join(WORKFLOW_ROOT, finding.file_path);
    const resolvedDir = path.resolve(findingsDir);
    const resolvedCand = path.resolve(candidate);
    if (resolvedCand.startsWith(resolvedDir + path.sep) && resolvedCand.endsWith('.md')) {
      outPath = resolvedCand;
    }
  }
  if (!outPath) {
    const shortId = finding.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 10);
    const titleSlug = String(finding.title || 'finding')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'finding';
    outPath = path.join(findingsDir, `ANDTEC-${shortId}-${titleSlug}.md`);
  }

  const evidence = dbAll('SELECT * FROM finding_evidence WHERE finding_id = ? ORDER BY id ASC', findingId);
  const sevLabel = finding.severity ? finding.severity.charAt(0).toUpperCase() + finding.severity.slice(1) : 'Medium';
  const sevLine = finding.cvss_vector
    ? `${finding.cvss_vector}${finding.cvss_score !== null ? ` = ${finding.cvss_score}` : ''} ${sevLabel}`
    : sevLabel;

  const lines = [
    `# ${finding.title}`,
    '',
    `- State: ${String(finding.state || 'candidate').toUpperCase()}`,
    `- Class: ${finding.vuln_class || 'TBD'}${finding.cwe ? ` · ${finding.cwe}` : ''}`,
    `- Severity: ${sevLine}`,
  ];
  if (finding.gate_status) lines.push(`- Gate: ${finding.gate_status}`);
  lines.push('', '## Summary', '', finding.summary || '(No summary provided.)');
  if (finding.poc_command) {
    lines.push('', '## PoC Command', '', '```bash', redactSensitiveText(finding.poc_command), '```');
  }
  lines.push('', '## Bound Evidence Receipts', '');
  if (evidence.length === 0) {
    lines.push('- (No receipts bound yet.)');
  } else {
    for (const ev of evidence) {
      lines.push(`- **[${ev.kind}]** \`${ev.ref_id}\` (${ev.created_at})`);
      if (ev.excerpt) {
        const safeExcerpt = redactSensitiveText(String(ev.excerpt));
        lines.push('  ```text', ...safeExcerpt.split(/\r?\n/).map((l) => `  ${l}`), '  ```');
      }
    }
  }
  lines.push('');

  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  const relPath = path.relative(WORKFLOW_ROOT, outPath);
  const now = new Date().toISOString();
  dbRun('UPDATE findings SET file_path = ?, updated_at = ? WHERE id = ?', relPath, now, findingId);

  const updated = {
    ...dbGet('SELECT * FROM findings WHERE id = ?', findingId),
    evidence,
  };
  broadcast('findings_updated', getConfirmedFindingsStats());
  return { finding: updated, filePath: outPath, relPath };
}

export async function runReportGate(workspaceSlug) {
  if (!workspaceSlug || !/^[A-Za-z0-9._-]+$/.test(workspaceSlug)) {
    throw new Error('Invalid workspace slug.');
  }
  const reportDir = path.join(TARGETS_ROOT, workspaceSlug, 'report');
  if (!fs.existsSync(reportDir)) {
    throw new Error(`Report directory not found for workspace "${workspaceSlug}".`);
  }
  const script = path.join(BUGBOUNTY_ROOT, 'tools', 'report_gate.py');
  const relReportDir = path.relative(WORKFLOW_ROOT, reportDir);
  const res = await runPythonScript(script, [relReportDir]);
  const output = [res.stdout, res.stderr].filter(Boolean).join('\n');
  const passed = res.exitCode === 0;
  dbRun(
    "UPDATE findings SET gate_status = ?, updated_at = ? WHERE workspace_slug = ? AND state NOT IN ('false_positive', 'duplicate')",
    passed ? 'READY-GATE: PASS' : 'READY-GATE: FAIL',
    new Date().toISOString(),
    workspaceSlug,
  );
  broadcast('findings_updated', getConfirmedFindingsStats());
  return {
    workspaceSlug,
    passed,
    exitCode: res.exitCode,
    output,
  };
}
