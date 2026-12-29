# Design Notes

Concise record of the main decisions behind semanticZoom. The product brief is `GOAL.md`;
this file explains how the delivered implementation maps to it.

## 1. Document model

* `Document` (in `src/document/`) holds a flat list of stable `Block`s plus a render tree
  (`DocNode[]`). The original content is the immutable source of truth (`block.runs`,
  `block.originalHtml`, and the original file bytes).
* Editable blocks (paragraph, heading, list item, table cell, PDF text) consist of
  alternating `text` runs (natural language, editable) and `protected` runs (inline code,
  math, links, images — rendered HTML that is never sent to the model). Block-level code,
  math, Mermaid diagrams and raw HTML are fully protected nodes.
* Stable block IDs (`b0`, `b1`, …) are assigned deterministically by parse order. Cached
  versions are keyed by `docHash | blockId | level | model | promptVersion | protocolVersion`
  (`src/store/cache.ts`), where `docHash` includes a parser version.

## 2. Sentences and lines

* `splitSentences` (`src/core/sentences.ts`) is deterministic, lossless and reversible:
  each sentence is stored as `{text, trail}`. It handles Chinese/English terminators,
  closing quotes, ellipses, decimal numbers, versions, domains and common abbreviations.
* A block version is an array of text-run strings. For the model, each sentence becomes
  one line (`src/core/lines.ts`): trailing `。`/`.` is omitted because it is safely
  restorable, while `! ? ！ ？ … ；` are kept. `joinLines` restores CJK/Latin spacing.
* Line numbers in the model input are implicit by default; the **行号** checkbox adds an
  explicit `1| ` prefix to every physical line (per-block line index). Cache keys do not
  include this toggle.
* Only natural-language prose is sent to the model: text runs with fewer than 8 natural
  letters (CJK ideographs + Latin letters; no digits/symbols) are glue fragments around
  inline code/links and stay fixed; blocks containing inline protected content, pure
  reference cells such as `04/06/07/10`, and very short text (< 12 natural letters) are
  not marked transformable and stay at their original content.
* Short prose blocks (single sentence or < 60 natural letters) are attempted, but if the
  0.8B model copies or splits them instead of condensing, the level is treated as
  **saturated** (quietly skipped, original kept, listed under “跳过” in the details panel)
  rather than shown as an error. Longer multi-sentence blocks that fail are real failures
  and are surfaced as red edges + “失败 N”.

## 3. Prompts and TSV protocol

* Only two fixed system prompts exist (`src/core/prompts.ts`): `SHRINK_PROMPT` (≈90%)
  and `EXPAND_PROMPT` (≈111%). They share the identical protocol description; the user
  message contains only the document lines (plus optional line-number prefixes).
* The only operator is **range replace**:
  `n <TAB> m <TAB> find <TAB> replace` (see README). The interpreter
  (`src/core/tsv.ts`) validates field structure, monotonic in-range line numbers, unique
  literal/`*`-glob matches, non-overlapping edits and simultaneous application against the
  original snapshot. Invalid output retries at most once, then marks the block/level as
  failed without corrupting the original.
* Local llama.cpp endpoints receive a GBNF grammar (`TSV_GRAMMAR`) that forces every
  output line to be `n\t\t\tnew sentence` (whole-line replace). This eliminates syntactic
  protocol failures for the 0.8B model while the interpreter still validates semantics
  (line numbers, direction, ratio band 0.5–0.995 for shrink, 1.005–2.0 for expand).
* `transformRuns` uses low-temperature sampling (0.3 first attempt, 0.5 retry), thinking
  disabled via `chat_template_kwargs.enable_thinking=false` and server `--reasoning off`.

## 4. Rendering and layout stability

* `DocView` renders a hidden measurement copy of the original document at the same width
  (`.doc-measure`) and records every block's original height. Blocks are then fixed to
  that height; re-measurement happens on width changes (window resize / Ctrl+zoom) with a
  120 ms debounce so normal browser zoom / responsive layout still works.
* Inside a fixed box, text is vertically centred. Font size is
  `basePx × 0.9^(-k/2)` (i.e. `1/sqrt(density)`), then reduced by binary search until the
  content fits the box (`BlockView`, `PdfOverlay`). Content changes use a 120 ms opacity
  crossfade and font-size interpolation via WAAPI; previous animations are cancelled so
  no queue accumulates.
* Transformed blocks render plain escaped text plus protected inline HTML; the original
  HTML (`originalHtml`) is used at `k = 0`, so 100% is lossless.
* PDF (`src/components/PdfView.tsx`): pdf.js renders each page to a canvas and places the
  official `TextLayer` for selection at 100%. Text items are grouped into lines/paragraph
  blocks with anchor rectangles (`src/document/pdf.ts`). At `k ≠ 0`, translucent-free
  white overlays cover only the original text rectangle of each block and show the
  transformed version fitted to the same box; page imagery, tables and layout remain.
* Markdown uses markdown-it + `@vscode/markdown-it-katex`, highlight.js, and lazily loaded
  Mermaid. All injected HTML passes through DOMPurify; scripts/styles/event handlers and
  raw HTML scripts in imported files are stripped.

## 5. Scheduler, concurrency and prefetch

`src/store/store.ts` is framework-agnostic and drives everything:

* **Foreground**: visible transformable blocks (IntersectionObserver) are sorted
  breadth-first by `|level|` then DOM order, so every visible block reaches level 1
  before any reaches level 2. A block's chain is strictly adjacent (`k` requires `k-1`).
* **Concurrency**: default 2, range 1–16; one in-flight step per block; requests already
  started are never cancelled on scroll — their results are cached even if the target
  changed, but displayed levels only ever follow the current target (stale results cannot
  overwrite the view). Switching documents/models aborts in-flight work and clears state.
* **Prefetch**: `0%` builds only foreground tasks. `100%` targets every level of every
  block in both directions. Intermediate values widen the spatial radius around the
  viewport by `p%` of the document and add `round(p% × 5)` adjacent levels in both
  directions, with the last scroll direction preferred. Failed levels are treated as
  saturated and block their chain, so prefetch provably finishes and stops.
* Loading a block first hydrates all cached levels for it from IndexedDB; memory hits are
  served synchronously. Duplicate requests for existing/in-flight versions are impossible
  by construction.

## 6. API & hardware backends

* `src/llm/client.ts` normalises the base URL to `.../v1` (accepts pasted
  `/chat/completions`, never duplicates `/v1`), lists models via `GET /models`, calls
  `POST /chat/completions` with Bearer token, timeouts and error classification
  (unreachable/CORS, auth, HTTP, timeout, abort, invalid).
* Hardware backend switching is real only for locally reachable llama-server endpoints:
  the launcher starts dGPU on `:9941` and CPU on `:9942`; the dropdown lists only
  backends whose `/v1/models` probe succeeds and switches the base URL to that port.
  External endpoints show a disabled `External / Auto` select.
* Config (URL, token, model, line numbers, prefetch, concurrency) is stored in
  `localStorage`; token is never sent anywhere except the configured API.

## 7. Error handling and visibility

Parse failures show a compact top-bar error; API failures mark connection state and
affected blocks (red left edge + tooltip), keep original content, stop retrying after the
single retry. Every failure is also logged with `console.warn('[semanticZoom] semantic
transform failed', {blockId, fromLevel, toLevel, error, kind, attempts, raw})`; saturated
short-text skips use `console.info('[semanticZoom] short text left unchanged (saturated)',
…)`.

The top bar shows **失败 N ▾** (real failures) and **跳过 N** (saturated short text). Both
open a compact details panel (`.failure-panel`, dismiss by backdrop click or 关闭) listing
for each entry: block number, target level, reason message, kind/attempts, original text
snippet, a collapsible **查看模型原始输出** `<details>` with the raw model response, and a
per-entry 重试 button; 全部重试 retries everything. Clicking any red-edged block opens the
same panel focused on that block. Cache/IDB failures degrade to memory-only.
Unsupported/undecodable content never blocks the reader.
