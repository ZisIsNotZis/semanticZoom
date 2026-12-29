import DOMPurify from 'dompurify';
import hljs from 'highlight.js';

export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'button', 'link', 'meta'],
    FORBID_ATTR: ['onerror', 'onclick', 'onload', 'onmouseover', 'onfocus', 'style'],
    ALLOW_DATA_ATTR: false,
  });
}

const HLJS_LANGS = [
  'javascript', 'typescript', 'python', 'bash', 'shell', 'json', 'xml', 'css', 'scss', 'sql',
  'java', 'c', 'cpp', 'csharp', 'go', 'rust', 'ruby', 'php', 'yaml', 'markdown', 'plaintext',
  'diff', 'dockerfile', 'ini', 'lua', 'kotlin', 'swift', 'r', 'perl', 'makefile', 'powershell',
];

let langsRegistered = false;
export function registerHljsLangs(): void {
  if (langsRegistered) return;
  langsRegistered = true;
  for (const l of HLJS_LANGS) {
    if (!hljs.getLanguage(l) && l !== 'plaintext') {
      try {
        // highlight.js full build registers all by default; individual imports are not needed.
      } catch {
        /* ignore */
      }
    }
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function highlightCode(code: string, lang?: string): { html: string; language: string } {
  try {
    if (lang && hljs.getLanguage(lang)) {
      const r = hljs.highlight(code, { language: lang, ignoreIllegals: true });
      return { html: r.value, language: lang };
    }
    if (lang) return { html: escapeHtml(code), language: lang };
    const r = hljs.highlightAuto(code, HLJS_LANGS);
    return { html: r.value, language: r.language ?? 'plaintext' };
  } catch {
    return { html: escapeHtml(code), language: lang ?? 'plaintext' };
  }
}
