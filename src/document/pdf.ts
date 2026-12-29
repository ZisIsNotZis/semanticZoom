// PDF text extraction into stable blocks (original page visuals stay intact).

import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { makeBlock, type Block, type PdfAnchor } from './types';
import { escapeHtml } from './sanitize';
import type { ParseContext } from './markdown';
import { joinLines } from '../core/lines';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName?: string;
}

interface Line {
  baseline: number;
  fontSize: number;
  x: number;
  right: number;
  text: string;
  items: TextItemLike[];
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const s = nums.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function parsePageItems(items: TextItemLike[]): Line[] {
  const usable = items.filter((it) => typeof it.str === 'string' && it.str.trim() !== '' && Array.isArray(it.transform));
  if (usable.length === 0) return [];
  const raw = usable.map((it) => ({
    it,
    x: it.transform[4],
    y: it.transform[5],
    fontSize: Math.abs(it.transform[3]) || it.height || 10,
  }));
  raw.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Array<{ y: number; fontSize: number; parts: typeof raw; }> = [];
  for (const r of raw) {
    const tol = Math.max(2, r.fontSize * 0.45);
    const line = lines.find((l) => Math.abs(l.y - r.y) <= tol);
    if (line) line.parts.push(r);
    else lines.push({ y: r.y, fontSize: r.fontSize, parts: [r] });
  }
  const out: Line[] = [];
  for (const line of lines) {
    line.parts.sort((a, b) => a.x - b.x);
    const fs = median(line.parts.map((p) => p.fontSize));
    let text = '';
    let prevRight: number | null = null;
    let minX = Infinity;
    let maxRight = -Infinity;
    for (const p of line.parts) {
      const s = p.it.str;
      if (prevRight !== null) {
        const gap = p.x - prevRight;
        if (gap > fs * 0.2) {
          const last = text.slice(-1);
          const first = s[0];
          const cjk = /[\u3400-\u9FFF\uF900-\uFAFF]/.test(last) || /[\u3400-\u9FFF\uF900-\uFAFF]/.test(first);
          if (!cjk) text += ' ';
        }
      }
      text += s;
      minX = Math.min(minX, p.x);
      maxRight = Math.max(maxRight, p.x + p.it.width);
      prevRight = p.x + p.it.width;
    }
    out.push({ baseline: line.y, fontSize: fs, x: minX, right: maxRight, text: text.replace(/\s+/g, ' ').trim(), items: line.parts.map((p) => p.it) });
  }
  // reading order: top to bottom, then left to right
  out.sort((a, b) => b.baseline - a.baseline || a.x - b.x);
  return out;
}

function groupIntoBlocks(lines: Line[]): Array<{ text: string; anchor: PdfAnchor }> {
  interface Group {
    lines: Line[];
  }
  const groups: Group[] = [];
  let current: Group | null = null;
  for (const line of lines) {
    if (!line.text) continue;
    let startNew = false;
    if (!current) startNew = true;
    else {
      const prev = current.lines[current.lines.length - 1];
      const vgap = prev.baseline - line.baseline;
      const fs = Math.max(prev.fontSize, line.fontSize);
      const xOverlap = Math.min(prev.right, line.right) - Math.max(prev.x, line.x);
      const minWidth = Math.min(prev.right - prev.x, line.right - line.x);
      if (vgap <= 0 || vgap > fs * 1.75) startNew = true;
      else if (fs > 0 && (line.fontSize / prev.fontSize > 1.3 || prev.fontSize / line.fontSize > 1.3)) startNew = true;
      else if (Math.abs(line.x - prev.x) > fs * 2.5) startNew = true;
      else if (xOverlap < minWidth * 0.3) startNew = true;
      else if (current.lines.length >= 14) startNew = true;
    }
    if (startNew) {
      current = { lines: [line] };
      groups.push(current);
    } else {
      current!.lines.push(line);
    }
  }
  return groups.map((g) => {
    const text = joinLines(g.lines.map((l) => l.text));
    let minX = Infinity;
    let maxRight = -Infinity;
    let maxTop = -Infinity;
    let minBottom = Infinity;
    const fontSizes: number[] = [];
    for (const l of g.lines) {
      minX = Math.min(minX, l.x);
      maxRight = Math.max(maxRight, l.right);
      maxTop = Math.max(maxTop, l.baseline + l.fontSize * 0.85);
      minBottom = Math.min(minBottom, l.baseline - l.fontSize * 0.25);
      fontSizes.push(l.fontSize);
    }
    const fontSize = median(fontSizes);
    return {
      text,
      anchor: {
        page: 0,
        x: minX,
        y: maxTop,
        w: Math.max(1, maxRight - minX),
        h: Math.max(1, maxTop - minBottom),
        fontSize,
      },
    };
  });
}

export async function parsePdfDocument(bytes: ArrayBuffer, ctx: ParseContext): Promise<Block[]> {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
  const pdf = await loadingTask.promise;
  const blocks: Block[] = [];
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const textContent = await page.getTextContent();
      const items = (textContent.items as unknown as TextItemLike[]).filter((it) => it && typeof (it as TextItemLike).str === 'string');
      const lines = parsePageItems(items);
      const grouped = groupIntoBlocks(lines);
      for (const g of grouped) {
        if (!g.text.trim()) continue;
        const id = ctx.nextId();
        const isNoise = /^[\d\s\-–—/.:]+$/.test(g.text) || g.text.length < 2;
        const block = makeBlock(id, 'pdf-text', [{ kind: 'text', text: g.text }], escapeHtml(g.text), { editable: true });
        block.anchor = { ...g.anchor, page: p - 1 };
        block.transformable = !isNoise;
        blocks.push(block);
        ctx.blocks.push(block);
      }
    }
  } finally {
    await (loadingTask as unknown as { destroy(): Promise<void> }).destroy();
  }
  return blocks;
}
