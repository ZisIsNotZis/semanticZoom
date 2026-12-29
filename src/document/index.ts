// Document loading: format detection, parsing, hashing.

import type { ParseContext } from './markdown';
import { parseMarkdown } from './markdown';
import { parseHtmlDocument } from './html';
import { parseCode, parseCsv, parseLog, parseText, parseDelimited, parseTableData } from './text';
import { parsePdfDocument } from './pdf';
import type { DocType, ParsedDocument } from './types';

const PARSER_VERSION = 'parser-v2';

const CODE_EXTS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp',
  cs: 'csharp', php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', sql: 'sql',
  css: 'css', scss: 'scss', json: 'json', yaml: 'yaml', yml: 'yaml', xml: 'xml', toml: 'ini', ini: 'ini',
  swift: 'swift', kt: 'kotlin', lua: 'lua', r: 'r', pl: 'perl', dockerfile: 'dockerfile', makefile: 'makefile',
};

export function detectType(name: string): { type: DocType; lang?: string; delimiter?: string } {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  if (['md', 'markdown', 'mdown', 'mkd'].includes(ext)) return { type: 'markdown' };
  if (ext === 'pdf') return { type: 'pdf' };
  if (ext === 'docx') return { type: 'docx' };
  if (['html', 'htm', 'xhtml'].includes(ext)) return { type: 'html' };
  if (ext === 'csv') return { type: 'tabulated', delimiter: ',' };
  if (ext === 'tsv' || ext === 'tab') return { type: 'tabulated', delimiter: '\t' };
  if (ext === 'log') return { type: 'text' };
  if (ext === 'txt' || ext === 'text' || ext === 'rst') return { type: 'text' };
  if (CODE_EXTS[ext]) return { type: 'code', lang: CODE_EXTS[ext] };
  if (name.toLowerCase() === 'dockerfile') return { type: 'code', lang: 'dockerfile' };
  return { type: 'text' };
}

function makeIdGen(): () => string {
  let i = 0;
  return () => `b${i++}`;
}

async function sha256Hex(data: ArrayBuffer | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  try {
    if (globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    /* fall through to cheap hash */
  }
  // Fallback: FNV-1a 32-bit (non-crypto, stable within session)
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16) + '-' + bytes.length;
}

export async function parseDocument(name: string, input: ArrayBuffer | string): Promise<ParsedDocument> {
  let bytes: ArrayBuffer;
  let text: string;
  if (typeof input === 'string') {
    text = input;
    bytes = new TextEncoder().encode(text).buffer;
  } else {
    bytes = input;
    text = new TextDecoder('utf-8').decode(new Uint8Array(bytes)).replace(/^\uFEFF/, '');
  }
  const { type, lang, delimiter } = detectType(name);
  const ctx: ParseContext = { blocks: [], nextId: makeIdGen() };
  let nodes: ParsedDocument['nodes'] = [];

  switch (type) {
    case 'markdown':
      nodes = parseMarkdown(text, ctx);
      break;
    case 'html':
      nodes = parseHtmlDocument(text, ctx);
      break;
    case 'docx': {
      const mammoth = await import('mammoth');
      const result = await mammoth.convertToHtml({ arrayBuffer: bytes });
      nodes = parseHtmlDocument(result.value, ctx);
      break;
    }
    case 'tabulated':
      nodes = parseTableData(parseDelimited(text, delimiter ?? ','), ctx);
      break;
    case 'pdf':
      await parsePdfDocument(bytes, ctx);
      break;
    case 'code':
      nodes = parseCode(text, lang, ctx);
      break;
    case 'text':
    default:
      nodes = name.toLowerCase().endsWith('.log') ? parseLog(text, ctx) : parseText(text, ctx);
      break;
  }

  const rawHash = await sha256Hex(bytes);
  const docHash = await sha256Hex(`${PARSER_VERSION}|${type}|${rawHash}`);

  return { name, type, blocks: ctx.blocks, nodes, bytes, docHash };
}
