import React, { useMemo, useState } from 'react';
import { Check, Copy, Square, SquareCheckBig } from 'lucide-react';
import { type MdBlock, parseInline, parseMarkdown } from '../services/markdown';

function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname.length > 1 ? u.pathname : '';
    return `${u.hostname.replace(/^www\./, '')}${path.length > 28 ? `${path.slice(0, 28)}…` : path}`;
  } catch {
    return raw;
  }
}

function Inline({ text }: { text: string }): React.ReactNode {
  return parseInline(text).map((part, i) => {
    if (part.type === 'code') {
      return (
        <code key={i} className="rounded bg-white/10 px-1 py-px font-mono text-[0.92em] [overflow-wrap:anywhere]">
          {part.text}
        </code>
      );
    }
    if (part.type === 'strong') {
      return (
        <strong key={i} className="font-semibold text-white">
          <Inline text={part.text} />
        </strong>
      );
    }
    if (part.type === 'em') {
      return (
        <em key={i}>
          <Inline text={part.text} />
        </em>
      );
    }
    if (part.type === 'link') {
      return (
        <a
          key={i}
          href={part.href}
          target="_blank"
          rel="noopener noreferrer"
          title={part.href}
          className="break-all text-pink-300 underline decoration-pink-300/40 underline-offset-2 hover:text-pink-200"
        >
          {part.text === part.href ? shortUrl(part.href) : part.text}
        </a>
      );
    }
    return <React.Fragment key={i}>{part.text}</React.Fragment>;
  });
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // No clipboard permission: the text can still be selected by hand.
    }
  };
  return (
    <div className="overflow-hidden rounded-xl border border-white/10 bg-black/45">
      <div className="flex items-center justify-between border-b border-white/8 px-2.5 py-1 text-[10px] text-zinc-400">
        <span className="font-mono">{lang || 'teks'}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Tersalin' : 'Salin'}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-zinc-100">{code}</pre>
    </div>
  );
}

function Block({ block }: { block: MdBlock }) {
  switch (block.type) {
    case 'heading':
      return (
        <p className={`font-semibold text-white ${block.level <= 1 ? 'text-[1.2em]' : block.level === 2 ? 'text-[1.1em]' : ''}`}>
          <Inline text={block.text} />
        </p>
      );
    case 'code':
      return <CodeBlock lang={block.lang} code={block.code} />;
    case 'rule':
      return <hr className="border-white/10" />;
    case 'quote':
      return (
        <blockquote className="whitespace-pre-wrap border-l-2 border-white/20 pl-2.5 text-zinc-300">
          <Inline text={block.text} />
        </blockquote>
      );
    case 'list':
      return (
        <ul className="space-y-1">
          {block.items.map((item, i) => (
            <li key={i} className="flex gap-1.5" style={{ paddingLeft: `${item.depth * 0.9}rem` }}>
              {item.checked === null ? (
                <span className="shrink-0 tabular-nums text-zinc-400">{item.marker}</span>
              ) : item.checked ? (
                <SquareCheckBig className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-300" aria-label="selesai" />
              ) : (
                <Square className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-label="belum" />
              )}
              <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                <Inline text={item.text} />
              </span>
            </li>
          ))}
        </ul>
      );
    case 'table':
      return (
        <div className="overflow-x-auto rounded-xl border border-white/10">
          <table className="w-full border-collapse text-left text-[0.95em]">
            <thead className="bg-white/[0.06] text-zinc-200">
              <tr>
                {block.header.map((cell, i) => (
                  <th key={i} className="min-w-20 px-2 py-1.5 align-top font-semibold">
                    <Inline text={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-t border-white/8">
                  {block.header.map((_, c) => (
                    <td key={c} className="px-2 py-1.5 align-top">
                      <Inline text={row[c] ?? ''} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return (
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          <Inline text={block.text} />
        </p>
      );
  }
}

/** Rin's answers and documents: code, lists, tables and links, built from React elements only. */
export const RichText = React.memo(function RichText({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className="min-w-0 space-y-2">
      {blocks.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </div>
  );
});
