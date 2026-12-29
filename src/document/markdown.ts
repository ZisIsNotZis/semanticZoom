import MarkdownIt from 'markdown-it';
import markdownItKatexModule from '@vscode/markdown-it-katex';

// CJS/ESM interop: the published package exports the plugin on `.default`.
const markdownItKatex = ((markdownItKatexModule as unknown as { default?: unknown }).default ?? markdownItKatexModule) as Parameters<InstanceType<typeof MarkdownIt>['use']>[0];

export type Token = ReturnType<InstanceType<typeof MarkdownIt>['parse']>[number];
type Md = InstanceType<typeof MarkdownIt>;
import { makeBlock, type Block, type ContentRun, type DocNode } from './types';
import { escapeHtml, highlightCode, sanitizeHtml } from './sanitize';

export interface ParseContext {
  blocks: Block[];
  nextId: () => string;
}

export function createMarkdown(): Md {
  const md = new MarkdownIt({ html: true, linkify: true, breaks: false });
  md.use(markdownItKatex, { throwOnError: false, enableFencedBlocks: true });
  return md;
}

function renderInlineSlice(md: Md, tokens: Token[]): string {
  return md.renderer.renderInline(tokens, md.options, {});
}

function extractInlineRuns(md: Md, children: Token[] | null, prevText: string): ContentRun[] {
  const runs: ContentRun[] = [];
  let buf = '';
  const flush = () => {
    if (buf !== '') {
      runs.push({ kind: 'text', text: buf });
      buf = '';
    }
  };
  let lastChar = () => {
    if (buf) return buf[buf.length - 1];
    for (let i = runs.length - 1; i >= 0; i--) {
      if (runs[i].kind === 'text' && runs[i].text) return (runs[i].text as string).slice(-1);
      if (runs[i].kind === 'protected') return 'x';
    }
    return prevText.slice(-1);
  };

  const toks = children ?? [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    switch (t.type) {
      case 'text':
        buf += t.content;
        break;
      case 'softbreak':
      case 'hardbreak': {
        const last = lastChar();
        if (!/[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/.test(last)) buf += ' ';
        break;
      }
      case 'code_inline':
        flush();
        runs.push({ kind: 'protected', html: sanitizeHtml(renderInlineSlice(md, [t])) });
        break;
      case 'math_inline':
        flush();
        runs.push({ kind: 'protected', html: sanitizeHtml(renderInlineSlice(md, [t])) });
        break;
      case 'html_inline':
        if (t.content.trim()) {
          flush();
          runs.push({ kind: 'protected', html: sanitizeHtml(t.content) });
        }
        break;
      case 'image':
        flush();
        runs.push({ kind: 'protected', html: sanitizeHtml(renderInlineSlice(md, [t])) });
        break;
      case 'link_open': {
        // Protect the whole link (target + label) from semantic edits.
        let depth = 1;
        let j = i + 1;
        while (j < toks.length && depth > 0) {
          if (toks[j].type === 'link_open') depth++;
          else if (toks[j].type === 'link_close') depth--;
          j++;
        }
        flush();
        runs.push({ kind: 'protected', html: sanitizeHtml(renderInlineSlice(md, toks.slice(i, j))) });
        i = j - 1;
        break;
      }
      default:
        // strong/em/s_open etc.: keep inner text editable, drop formatting markers.
        break;
    }
  }
  flush();
  return runs;
}

function inlineToBlock(
  ctx: ParseContext,
  md: Md,
  inlineToken: Token | undefined,
  kind: Block['kind'],
  headingLevel?: number,
): string {
  const id = ctx.nextId();
  const children = inlineToken?.children ?? [];
  const originalHtml = sanitizeHtml(renderInlineSlice(md, children));
  const runs = extractInlineRuns(md, children, '');
  const block = makeBlock(id, kind, runs, originalHtml, { headingLevel, editable: true });
  ctx.blocks.push(block);
  return id;
}

function codeHtml(code: string, lang?: string): string {
  const { html, language } = highlightCode(code.replace(/\n$/, ''), lang);
  return `<pre class="code-block"><code class="hljs language-${escapeHtml(language)}">${html}</code></pre>`;
}

function parseList(tokens: Token[], start: number, ctx: ParseContext, md: Md): { node: DocNode; next: number } {
  const open = tokens[start];
  const ordered = open.type === 'ordered_list_open';
  const startAttr = open.attrGet('start');
  const startNum = startAttr ? parseInt(String(startAttr), 10) || 1 : 1;
  const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
  let i = start + 1;
  const items: DocNode[][] = [];
  while (i < tokens.length && tokens[i].type !== closeType) {
    if (tokens[i].type === 'list_item_open') {
      i++;
      const itemStart = i;
      let depth = 1;
      while (i < tokens.length && depth > 0) {
        if (tokens[i].type === 'list_item_open') depth++;
        else if (tokens[i].type === 'list_item_close') depth--;
        if (depth > 0) i++;
      }
      const itemTokens = tokens.slice(itemStart, i);
      items.push(parseTokenRange(itemTokens, ctx, md).nodes);
      i++; // skip list_item_close
    } else {
      i++;
    }
  }
  return { node: { t: 'list', ordered, start: startNum, items }, next: i + 1 };
}

function parseTable(tokens: Token[], start: number, ctx: ParseContext, md: Md): { node: DocNode; next: number } {
  let i = start + 1;
  const head: string[][] = [];
  const rows: string[][] = [];
  let currentRow: string[] | null = null;
  let inHead = false;
  while (i < tokens.length && tokens[i].type !== 'table_close') {
    const t = tokens[i];
    if (t.type === 'thead_open') inHead = true;
    else if (t.type === 'thead_close') inHead = false;
    else if (t.type === 'tr_open') currentRow = [];
    else if (t.type === 'tr_close') {
      if (currentRow) {
        if (inHead) head.push(currentRow);
        else rows.push(currentRow);
      }
      currentRow = null;
    } else if (t.type === 'th_open' || t.type === 'td_open') {
      const inlineTok = tokens[i + 1]?.type === 'inline' ? tokens[i + 1] : undefined;
      const id = inlineToBlock(ctx, md, inlineTok, 'table-cell');
      currentRow?.push(id);
      // advance past the cell close
      while (i < tokens.length && tokens[i].type !== 'th_close' && tokens[i].type !== 'td_close') i++;
    }
    i++;
  }
  return { node: { t: 'table', head, rows }, next: i + 1 };
}

function parseTokenRange(tokens: Token[], ctx: ParseContext, md: Md): { nodes: DocNode[]; next: number } {
  return parseBlocks(tokens, 0, tokens.length, ctx, md);
}

function parseBlocks(tokens: Token[], start: number, end: number, ctx: ParseContext, md: Md): { nodes: DocNode[]; next: number } {
  const nodes: DocNode[] = [];
  let i = start;
  while (i < end) {
    const t = tokens[i];
    switch (t.type) {
      case 'paragraph_open': {
        const inlineTok = tokens[i + 1]?.type === 'inline' ? tokens[i + 1] : undefined;
        if (inlineTok && (inlineTok.content.trim() !== '' || (inlineTok.children?.length ?? 0) > 0)) {
          nodes.push({ t: 'block', id: inlineToBlock(ctx, md, inlineTok, 'paragraph') });
        }
        // advance past paragraph_close
        i++;
        while (i < end && tokens[i].type !== 'paragraph_close') i++;
        i++;
        break;
      }
      case 'heading_open': {
        const tag = t.tag || 'h1';
        const level = parseInt(tag.slice(1), 10) || 1;
        const inlineTok = tokens[i + 1]?.type === 'inline' ? tokens[i + 1] : undefined;
        nodes.push({ t: 'block', id: inlineToBlock(ctx, md, inlineTok, 'heading', level) });
        i++;
        while (i < end && tokens[i].type !== 'heading_close') i++;
        i++;
        break;
      }
      case 'blockquote_open': {
        // find matching close
        let j = i + 1;
        let depth = 1;
        while (j < end && depth > 0) {
          if (tokens[j].type === 'blockquote_open') depth++;
          else if (tokens[j].type === 'blockquote_close') depth--;
          if (depth > 0) j++;
        }
        const inner = parseBlocks(tokens, i + 1, j, ctx, md).nodes;
        nodes.push({ t: 'quote', children: inner });
        i = j + 1;
        break;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const { node, next } = parseList(tokens, i, ctx, md);
        nodes.push(node);
        i = next;
        break;
      }
      case 'table_open': {
        const { node, next } = parseTable(tokens, i, ctx, md);
        nodes.push(node);
        i = next;
        break;
      }
      case 'fence': {
        const info = (t.info || '').trim().split(/\s+/)[0].toLowerCase();
        if (info === 'mermaid') {
          nodes.push({ t: 'mermaid', id: ctx.nextId(), code: t.content });
        } else if (info === 'math' || info === 'latex') {
          nodes.push({ t: 'math', html: renderMathBlock(md, t), source: t.content });
        } else {
          nodes.push({ t: 'code', html: codeHtml(t.content, info || undefined), lang: info || undefined });
        }
        i++;
        break;
      }
      case 'code_block': {
        nodes.push({ t: 'code', html: codeHtml(t.content) });
        i++;
        break;
      }
      case 'math_block': {
        nodes.push({ t: 'math', html: renderMathBlock(md, t), source: t.content });
        i++;
        break;
      }
      case 'html_block': {
        const clean = sanitizeHtml(t.content);
        if (clean.trim()) nodes.push({ t: 'html', html: clean });
        i++;
        break;
      }
      case 'hr':
        nodes.push({ t: 'html', html: '<hr>' });
        i++;
        break;
      case 'inline': {
        if ((t.content ?? '').trim() !== '') {
          nodes.push({ t: 'block', id: inlineToBlock(ctx, md, t, 'paragraph') });
        }
        i++;
        break;
      }
      default:
        i++;
        break;
    }
  }
  return { nodes, next: i };
}

function renderMathBlock(md: Md, token: Token): string {
  try {
    const html = md.renderer.render([token], md.options, {});
    return sanitizeHtml(html);
  } catch {
    return `<pre>${escapeHtml(token.content)}</pre>`;
  }
}

export function parseMarkdown(src: string, ctx: ParseContext): DocNode[] {
  const md = createMarkdown();
  const tokens = md.parse(src, {});
  const { nodes } = parseBlocks(tokens, 0, tokens.length, ctx, md);
  return nodes;
}
