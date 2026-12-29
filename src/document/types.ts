// Unified Document / Block / Node model.

import { splitSentences } from '../core/sentences';

export type DocType = 'markdown' | 'text' | 'html' | 'tabulated' | 'pdf' | 'docx' | 'code';

export type BlockKind = 'paragraph' | 'heading' | 'list-item' | 'quote' | 'table-cell' | 'pdf-text';

export interface ContentRun {
  /** 'text': editable natural-language text; 'protected': fixed rendered HTML. */
  kind: 'text' | 'protected';
  text?: string;
  html?: string;
}

export interface PdfAnchor {
  page: number; // 0-based
  x: number; // PDF units, left
  y: number; // PDF units, top (already converted from baseline)
  w: number;
  h: number;
  fontSize: number;
  color?: string;
}

export interface Block {
  id: string;
  kind: BlockKind;
  editable: boolean;
  runs: ContentRun[];
  /** Rendered original inline HTML for editable blocks (used at k = 0). */
  originalHtml: string;
  headingLevel?: number;
  anchor?: PdfAnchor;
  /** Whether this block participates in LLM transforms (false for header/footer-like pdf noise etc.) */
  transformable: boolean;
  /** Natural-language letters in editable prose runs (used for saturation heuristics). */
  proseLetters?: number;
  /** Number of real sentences in editable prose runs. */
  proseSentences?: number;
}

export type DocNode =
  | { t: 'block'; id: string }
  | { t: 'code'; html: string; lang?: string }
  | { t: 'math'; html: string; source: string }
  | { t: 'mermaid'; id: string; code: string }
  | { t: 'html'; html: string }
  | { t: 'list'; ordered: boolean; start: number; items: DocNode[][] }
  | { t: 'table'; head: string[][]; rows: string[][] }
  | { t: 'quote'; children: DocNode[] };

export interface ParsedDocument {
  name: string;
  type: DocType;
  blocks: Block[];
  nodes: DocNode[];
  /** Original file bytes for PDF rendering / docx etc. */
  bytes: ArrayBuffer;
  docHash: string;
}

/** Editable text content of a block version. */
export function textRunsOf(block: Block): string[] {
  return block.runs.filter((r) => r.kind === 'text').map((r) => r.text ?? '');
}

export function blockPlainText(block: Block): string {
  return textRunsOf(block).join(' ');
}

/** Build a block from runs, assigning an id and rendering original HTML. */
export function makeBlock(
  id: string,
  kind: BlockKind,
  runs: ContentRun[],
  originalHtml: string,
  opts: { headingLevel?: number; editable?: boolean } = {},
): Block {
  const hasText = runs.some((r) => r.kind === 'text' && (r.text ?? '').trim().length > 0);
  const editable = opts.editable ?? hasText;
  // Semantic rewriting targets natural-language prose only:
  //  - no inline protected content (inline code/math/links split a sentence
  //    into fragments that a 0.8B model cannot rewrite coherently);
  //  - CJK ideographs + Latin letters only (no digits, reference ids, paths,
  //    punctuation fragments or table-of-contents numbers);
  //  - enough natural text to be worth rewriting. Very short blocks saturate
  //    naturally and stay as original content.
  const textRuns = runs.filter((r) => r.kind === 'text').map((r) => r.text ?? '');
  const naturalOf = (s: string) => (s.match(/[\u3400-\u9FFF\uF900-\uFAFFA-Za-z]/g) ?? []).length;
  const hasInlineProtected = editable && runs.some((r) => r.kind === 'protected' && (r.html ?? '').trim() !== '');
  const editableRuns = textRuns.filter((t) => naturalOf(t) >= 8);
  const prose = editableRuns.join(' ');
  const sentenceCount = splitSentences(prose).filter((sent) => naturalOf(sent.text + sent.trail) >= 4).length;
  const totalNatural = editableRuns.reduce((n, t) => n + naturalOf(t), 0);
  return {
    id,
    kind,
    editable,
    runs: editable ? runs : [{ kind: 'protected', html: originalHtml }],
    originalHtml,
    headingLevel: opts.headingLevel,
    transformable: editable && hasText && !hasInlineProtected && editableRuns.length > 0 && totalNatural >= 12,
    proseLetters: totalNatural,
    proseSentences: sentenceCount,
  };
}
