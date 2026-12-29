// Plain text, logs, tabulated formats and code/structured data.

import { makeBlock, type Block, type DocNode } from './types';
import { escapeHtml, highlightCode } from './sanitize';
import type { ParseContext } from './markdown';
import { joinLines } from '../core/lines';

function textBlockCard(text: string, ctx: ParseContext): string {
  const id = ctx.nextId();
  const originalHtml = escapeHtml(text);
  ctx.blocks.push(makeBlock(id, 'paragraph', [{ kind: 'text', text }], originalHtml, { editable: true }));
  return id;
}

/** Split plain text into paragraphs on blank lines; join soft-wrapped lines. */
export function parseText(src: string, ctx: ParseContext): DocNode[] {
  const normalized = src.replace(/\r\n?/g, '\n');
  const nodes: DocNode[] = [];
  const chunks = normalized.split(/\n[ \t]*\n+/);
  for (const chunk of chunks) {
    if (chunk.trim() === '') continue;
    const lines = chunk.split('\n').map((l) => l.trimEnd());
    const text = joinLines(lines);
    if (!text) continue;
    nodes.push({ t: 'block', id: textBlockCard(text, ctx) });
  }
  return nodes;
}

/** Logs: one record per non-empty line. */
export function parseLog(src: string, ctx: ParseContext): DocNode[] {
  const normalized = src.replace(/\r\n?/g, '\n');
  const nodes: DocNode[] = [];
  for (const line of normalized.split('\n')) {
    if (line.trim() === '') continue;
    nodes.push({ t: 'block', id: textBlockCard(line.trimEnd(), ctx) });
  }
  return nodes;
}

/** Minimal RFC-4180-ish CSV/TSV parser. */
export function parseDelimited(src: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const s = src.replace(/\r\n?/g, '\n');
  while (i < s.length) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === delimiter) {
      row.push(field);
      field = '';
      i++;
      continue;
    }
    if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseTableData(rows: string[][], ctx: ParseContext): DocNode[] {
  if (rows.length === 0) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const cellBlock = (cell: string): string => {
    if (cell.trim() === '') return '';
    const id = ctx.nextId();
    const html = escapeHtml(cell);
    ctx.blocks.push(makeBlock(id, 'table-cell', [{ kind: 'text', text: cell }], html, { editable: true }));
    return id;
  };
  const padded = rows.map((r) => {
    const out = r.slice();
    while (out.length < width) out.push('');
    return out;
  });
  const head = [padded[0].map(cellBlock)];
  const body = padded.slice(1).map((r) => r.map(cellBlock));
  const nodes: DocNode[] = [{ t: 'table', head, rows: body }];
  return nodes;
}

export function parseCsv(src: string, delimiter: string, ctx: ParseContext): DocNode[] {
  return parseTableData(parseDelimited(src, delimiter), ctx);
}

/** Code / structured data: protected, syntax highlighted, split into line chunks. */
export function parseCode(src: string, lang: string | undefined, ctx: ParseContext): DocNode[] {
  const normalized = src.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const lines = normalized.split('\n');
  const chunkSize = 250;
  const nodes: DocNode[] = [];
  for (let i = 0; i < lines.length; i += chunkSize) {
    const chunk = lines.slice(i, i + chunkSize).join('\n');
    const hl = highlightCode(chunk, lang);
    nodes.push({
      t: 'code',
      lang,
      html: `<pre class="code-block"><code class="hljs language-${escapeHtml(hl.language)}">${hl.html}</code></pre>`,
    });
  }
  return nodes;
}

export function makeTextBlocks(texts: string[], ctx: ParseContext): Block[] {
  return texts.map((t) => makeBlock(ctx.nextId(), 'paragraph', [{ kind: 'text', text: t }], escapeHtml(t)));
}
