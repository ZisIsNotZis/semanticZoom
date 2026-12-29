// Parse HTML (and DOCX-converted HTML) into nodes/blocks safely.

import { makeBlock, type ContentRun, type DocNode } from './types';
import { escapeHtml, highlightCode, sanitizeHtml } from './sanitize';
import type { ParseContext } from './markdown';

const PROTECTED_TAGS = new Set([
  'code', 'a', 'img', 'svg', 'kbd', 'samp', 'var', 'math', 'video', 'audio', 'canvas', 'picture', 'iframe', 'object', 'embed',
]);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title']);
const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'table', 'pre', 'figure', 'figcaption', 'hr', 'dl', 'dt', 'dd', 'address', 'nav', 'body',
]);

function isElem(n: Node): n is Element {
  return n.nodeType === 1;
}

function tagOf(el: Element): string {
  return el.tagName.toLowerCase();
}

function extractInlineRunsFromNodes(nodes: Node[], prevText = ''): ContentRun[] {
  const runs: ContentRun[] = [];
  let buf = '';
  const flush = () => {
    if (buf !== '') {
      runs.push({ kind: 'text', text: buf });
      buf = '';
    }
  };
  const lastChar = (): string => {
    if (buf) return buf[buf.length - 1];
    for (let i = runs.length - 1; i >= 0; i--) {
      if (runs[i].kind === 'text' && runs[i].text) return (runs[i].text as string).slice(-1);
      if (runs[i].kind === 'protected') return 'x';
    }
    return prevText.slice(-1);
  };
  const walk = (list: Node[]) => {
    for (const node of list) {
      if (node.nodeType === 3) {
        buf += (node.textContent ?? '').replace(/\u00a0/g, ' ');
      } else if (isElem(node)) {
        const tag = tagOf(node);
        if (SKIP_TAGS.has(tag)) continue;
        if (PROTECTED_TAGS.has(tag)) {
          flush();
          runs.push({ kind: 'protected', html: sanitizeHtml(node.outerHTML) });
        } else if (tag === 'br') {
          const last = lastChar();
          if (!/[\u3400-\u9FFF\uF900-\uFAFF]/.test(last)) buf += ' ';
        } else {
          walk(Array.from(node.childNodes));
        }
      }
    }
  };
  walk(nodes);
  flush();
  return runs;
}

function inlineBlockFromElement(el: Element, ctx: ParseContext, kind: 'paragraph' | 'heading' | 'table-cell' | 'quote', headingLevel?: number): string {
  const id = ctx.nextId();
  const originalHtml = sanitizeHtml(el.innerHTML);
  const runs = extractInlineRunsFromNodes(Array.from(el.childNodes));
  ctx.blocks.push(makeBlock(id, kind, runs, originalHtml, { headingLevel, editable: true }));
  return id;
}

function inlineBlockFromNodes(nodes: Node[], ctx: ParseContext): string {
  const id = ctx.nextId();
  const originalHtml = sanitizeHtml(nodes.map((n) => (isElem(n) ? n.outerHTML : escapeHtml(n.textContent ?? ''))).join(''));
  const runs = extractInlineRunsFromNodes(nodes);
  ctx.blocks.push(makeBlock(id, 'paragraph', runs, originalHtml, { editable: true }));
  return id;
}

function parseTableEl(table: Element, ctx: ParseContext): DocNode {
  const head: string[][] = [];
  const rows: string[][] = [];
  const trs = Array.from(table.querySelectorAll('tr'));
  for (const tr of trs) {
    const cells = Array.from(tr.children).filter((c) => ['td', 'th'].includes(tagOf(c)));
    if (cells.length === 0) continue;
    const rowIds = cells.map((cell) => {
      if (!(cell.textContent ?? '').trim() && cell.children.length === 0) return '';
      return inlineBlockFromElement(cell, ctx, 'table-cell');
    });
    const isHeaderRow = cells.every((c) => tagOf(c) === 'th') || tr.parentElement?.tagName.toLowerCase() === 'thead';
    if (isHeaderRow && head.length === 0) head.push(rowIds);
    else rows.push(rowIds);
  }
  return { t: 'table', head, rows };
}

function parseListEl(list: Element, ctx: ParseContext): DocNode {
  const ordered = tagOf(list) === 'ol';
  const start = parseInt(list.getAttribute('start') ?? '1', 10) || 1;
  const items: DocNode[][] = [];
  for (const child of Array.from(list.children)) {
    if (tagOf(child) === 'li') items.push(parseChildContainer(child, ctx));
  }
  return { t: 'list', ordered, start, items };
}

function isInlineContentNode(n: Node): boolean {
  if (n.nodeType === 3) return (n.textContent ?? '').trim() !== '';
  if (!isElem(n)) return false;
  const tag = tagOf(n);
  if (SKIP_TAGS.has(tag)) return false;
  return !BLOCK_TAGS.has(tag) || tag === 'br' || tag === 'img';
}

/** Parse children of a container, grouping consecutive inline nodes into paragraph blocks. */
function parseChildContainer(container: Node, ctx: ParseContext): DocNode[] {
  const nodes: DocNode[] = [];
  let inlineGroup: Node[] = [];
  const flushInline = () => {
    const meaningful = inlineGroup.filter((n) => (n.nodeType === 3 ? (n.textContent ?? '').trim() !== '' : !SKIP_TAGS.has(tagOf(n as Element))));
    // Keep whitespace-only text nodes out but preserve internal spacing between inline elements.
    if (meaningful.some((n) => (n.nodeType === 3 ? (n.textContent ?? '').trim() !== '' : true))) {
      const hasContent = meaningful.some((n) => {
        if (n.nodeType === 3) return (n.textContent ?? '').trim() !== '';
        const el = n as Element;
        return (el.textContent ?? '').trim() !== '' || el.querySelector('img,svg,video,audio,canvas') !== null;
      });
      if (hasContent) {
        const id = inlineBlockFromNodes(inlineGroup, ctx);
        nodes.push({ t: 'block', id });
      }
    }
    inlineGroup = [];
  };

  for (const child of Array.from(container.childNodes)) {
    if (isInlineContentNode(child)) {
      inlineGroup.push(child);
    } else if (isElem(child)) {
      flushInline();
      nodes.push(...parseBlockElement(child, ctx));
    }
  }
  flushInline();
  return nodes;
}

function parseBlockElement(el: Element, ctx: ParseContext): DocNode[] {
  const tag = tagOf(el);
  if (SKIP_TAGS.has(tag)) return [];
  if (/^h[1-6]$/.test(tag)) {
    const level = parseInt(tag.slice(1), 10);
    const id = inlineBlockFromElement(el, ctx, 'heading', level);
    return [{ t: 'block', id }];
  }
  switch (tag) {
    case 'p': {
      if (!(el.textContent ?? '').trim() && !el.querySelector('img,svg,code')) return [];
      const id = inlineBlockFromElement(el, ctx, 'paragraph');
      return [{ t: 'block', id }];
    }
    case 'ul':
    case 'ol':
      return [parseListEl(el, ctx)];
    case 'table':
      return [parseTableEl(el, ctx)];
    case 'blockquote': {
      const children = parseChildContainer(el, ctx);
      return children.length ? [{ t: 'quote', children }] : [];
    }
    case 'pre': {
      const code = (el.textContent ?? '').replace(/\n$/, '');
      const codeEl = el.querySelector('code');
      const cls = codeEl?.className ?? el.className ?? '';
      const m = cls.match(/language-([\w+-]+)/);
      const lang = m?.[1];
      const hl = highlightCode(code, lang);
      return [{
        t: 'code',
        lang,
        html: `<pre class="code-block"><code class="hljs language-${escapeHtml(hl.language)}">${hl.html}</code></pre>`,
      }];
    }
    case 'hr':
      return [{ t: 'html', html: '<hr>' }];
    case 'figure': {
      const inner = parseChildContainer(el, ctx);
      return inner;
    }
    case 'img':
      return [{ t: 'html', html: sanitizeHtml(el.outerHTML) }];
    default: {
      if (['div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'body', 'nav', 'dl', 'dt', 'dd', 'address', 'figcaption'].includes(tag)) {
        return parseChildContainer(el, ctx);
      }
      // Unknown element: treat as paragraph inline block.
      if ((el.textContent ?? '').trim() !== '' || el.querySelector('img,svg,code')) {
        const id = inlineBlockFromElement(el, ctx, 'paragraph');
        return [{ t: 'block', id }];
      }
      return [];
    }
  }
}

export function parseHtmlDocument(html: string, ctx: ParseContext): DocNode[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return parseChildContainer(doc.body, ctx);
}
