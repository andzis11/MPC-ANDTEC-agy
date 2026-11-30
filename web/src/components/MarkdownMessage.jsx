import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function renderInline(text, keyPrefix = 'in') {
  const nodes = [];
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<>)]+)/g;
  let lastIndex = 0;
  let match;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key} className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (m) {
        nodes.push(
          <a
            key={key}
            href={m[2]}
            target="_blank"
            rel="noreferrer noopener"
            className="text-sky-400 underline hover:text-sky-300"
          >
            {m[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else if (/^https?:\/\//i.test(token)) {
      nodes.push(
        <a
          key={key}
          href={token}
          target="_blank"
          rel="noreferrer noopener"
          className="text-sky-400 underline hover:text-sky-300 break-all"
        >
          {token}
        </a>,
      );
    } else {
      nodes.push(token);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ lang, code }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/95">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#0D1220] px-3 py-1 text-[10px] font-mono text-slate-400">
        <span>{lang || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 text-slate-400 hover:text-sky-300"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[11px] text-emerald-200 leading-relaxed">{code}</pre>
    </div>
  );
}

function renderTextBlocks(text, baseKey) {
  const lines = text.split(/\r?\n/);
  const elements = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? 'text-sm font-bold text-white mt-2 mb-1'
          : level === 2
          ? 'text-[13px] font-semibold text-sky-200 mt-2 mb-1'
          : 'text-xs font-semibold text-slate-100 mt-1.5 mb-0.5';
      elements.push(
        <div key={`${baseKey}-h-${i}`} className={cls}>
          {renderInline(headingMatch[2], `${baseKey}-hi-${i}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      const parseRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = parseRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      elements.push(
        <div key={`${baseKey}-tbl-${i}`} className="my-2 overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-slate-900/90 text-slate-300">
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} className="px-2.5 py-1.5 font-semibold border-b border-slate-800">
                    {renderInline(h, `${baseKey}-th-${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => (
                    <td key={ci} className="px-2.5 py-1.5 text-slate-300">
                      {renderInline(cell, `${baseKey}-td-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      elements.push(
        <blockquote key={`${baseKey}-bq-${i}`} className="my-1.5 border-l-2 border-sky-500/60 pl-3 text-slate-300 italic">
          {renderInline(quoteLines.join(' '), `${baseKey}-bqi-${i}`)}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      elements.push(
        <ul key={`${baseKey}-ul-${i}`} className="my-1.5 list-disc pl-5 space-y-1 text-slate-200">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it, `${baseKey}-uli-${i}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      elements.push(
        <ol key={`${baseKey}-ol-${i}`} className="my-1.5 list-decimal pl-5 space-y-1 text-slate-200">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it, `${baseKey}-oli-${i}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (consecutive non-special lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s+|[-*]\s+|\d+\.\s+|>\s+|\|)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    elements.push(
      <p key={`${baseKey}-p-${i}`} className="my-1 leading-relaxed text-slate-200">
        {renderInline(paraLines.join(' '), `${baseKey}-pi-${i}`)}
      </p>,
    );
  }

  return elements;
}

export function MarkdownMessage({ content = '' }) {
  const raw = String(content || '');
  const parts = [];
  const fenceRegex = /```([A-Za-z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;
  let idx = 0;

  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', value: raw.slice(lastIndex, match.index), key: idx++ });
    }
    parts.push({ type: 'code', lang: match[1], value: match[2].replace(/\n$/, ''), key: idx++ });
    lastIndex = fenceRegex.lastIndex;
  }
  if (lastIndex < raw.length) {
    parts.push({ type: 'text', value: raw.slice(lastIndex), key: idx++ });
  }

  return (
    <div className="space-y-1 text-xs">
      {parts.map((part) =>
        part.type === 'code' ? (
          <CodeBlock key={`code-${part.key}`} lang={part.lang} code={part.value} />
        ) : (
          <React.Fragment key={`txt-${part.key}`}>{renderTextBlocks(part.value, `b-${part.key}`)}</React.Fragment>
        ),
      )}
    </div>
  );
}
