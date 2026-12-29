# Semantic Zoom: Reading Text at Variable Resolution

Most document viewers can only change the visual size of text; they cannot change how abstract it is. Yet maps have worked this way for centuries: close up you see streets and buildings, farther away you see neighborhoods and rivers. Text also has a multi-level structure, but reading tools rarely expose it. **semanticZoom** turns the "semantic resolution" of a document into something you can control directly.

Try holding `Shift` and scrolling the mouse wheel. Scrolling down condenses the text, while scrolling up expands it with additional explanation. Each paragraph keeps its original position on the page, so your reading focus stays where it was.

## Design Principles

This tool is first an excellent document reader, and only second a semantic zoom experience. The main principles are:

1. **The original document is an immutable source of truth.** Every semantic version starts from the 100% content and is generated one level at a time; the original can always be restored without loss.
2. **Progressive, level-by-level changes.** Each request changes a single adjacent level, for example from 100% to 90%, and then from 90% to 81%.
3. **Stable spatial layout.** Paragraph height and position stay fixed during zooming while the font size adjusts inversely to information density.
4. **Reading comes first.** Even without any large language model configured, rendering, selection, copying and links must work perfectly.

## Why Generate Level by Level

Compressing a passage directly to 50% often makes a small model drop important conditions, negations or numbers. Incremental compression lets the model make only a few local edits per step and lets the reader actually watch the text change while scrolling. That sense of continuity is the heart of the product experience.

Incremental generation has a cost: more levels mean more inference calls. To keep this under control, the system only computes what the current viewport needs and caches every valid version in IndexedDB. When you scroll back, previous versions are restored instantly from the cache instead of being requested again.

### Supported Formats

A capable reader should handle the file types people use every day:

| Format | Support | Notes |
| --- | --- | --- |
| Markdown | Full | Headings, lists, tables, code, math, Mermaid |
| Plain text / logs | Full | Paragraph or line blocks with selection and copy |
| PDF | Text layer | Original page rendering is kept; only text areas are replaced |
| DOCX | Basic | Converted in the browser to structured content |
| CSV / TSV | Basic | Row and column structure preserved; cells can zoom |
| Code / structured data | Protected | Syntax highlighting kept, no destructive edits |

## Editing Protocol and Safety

The model edits text through a minimal TSV protocol. Each command has four fields: the start line, the end line, the text to find, and the replacement. The interpreter strictly validates line ranges, unique matches, overlapping edits and block boundaries. Any invalid edit is rejected, so the original document can never be corrupted.

```ts
// A small sketch of the TSV edit interpreter
interface EditOp { n: number; m: number; find: string; replace: string }

function isLineNumber(n: number, total: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= total;
}

console.log(isLineNumber(3, 10)); // true
```

Code blocks, math and diagrams are protected content and are never sent to the model. Inline code and links are protected as whole units so that semantic rewriting cannot break their structure.

$$
\text{density}(k) = 0.9^{k}, \quad k \in [-15, 29]
$$

Font size follows an inverse square root relationship with density:

$$\text{fontSize} \propto \frac{1}{\sqrt{\text{density}(k)}}$$

## Architecture

The diagram below shows how the main browser modules work together:

```mermaid
flowchart LR
  A[Parse file] --> B[Blocks and sentences]
  B --> C[Viewport scheduler]
  C --> D[Version cache]
  C --> E[OpenAI-compatible API]
  E --> F[llama.cpp]
  D --> G[Progressive rendering]
  E --> G
```

> Good tools make complex capabilities feel natural. Users should not need to understand schedulers, caches or protocols; they just scroll the wheel and see the text change.

## Practical Tips

If you want to feel the incremental changes directly, set prefetch to 0% so that only the paragraphs you are looking at are processed. Then raise prefetch to 100% and the system will gradually cover every semantic level of the whole document in the background, stopping by itself when everything is done. Your original text never leaves the local machine.
