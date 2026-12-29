# Third-party notices

semanticZoom's own source is MIT-licensed (see `LICENSE`). It depends on the
following open-source packages, installed from npm and not vendored into this
repository except inside built release bundles (`dist/`):

| Package | License | Purpose |
| --- | --- | --- |
| React / React DOM | MIT | UI |
| Vite | MIT | Build tooling |
| TypeScript | Apache-2.0 | Types / build tooling |
| markdown-it | MIT | Markdown parsing |
| @vscode/markdown-it-katex, KaTeX | MIT | Math rendering |
| highlight.js | BSD-3-Clause | Code highlighting |
| Mermaid | MIT | Diagram rendering |
| pdfjs-dist (PDF.js) | Apache-2.0 | PDF rendering and text layer |
| mammoth | BSD-2-Clause | DOCX to HTML conversion |
| DOMPurify | Apache-2.0 OR MPL-2.0 | HTML sanitisation |
| Vitest | MIT | Unit tests |
| Playwright / @playwright/test | Apache-2.0 | Browser acceptance tests |

Build outputs keep the upstream license notices embedded in bundled code where
applicable. Run `pnpm licenses list` in the repository for the exact resolved
dependency versions and license texts.

## Model

semanticZoom does **not** redistribute model weights. The default baseline is
[`Qwen/Qwen3.5-0.8B`](https://huggingface.co/Qwen/Qwen3.5-0.8B) (Apache-2.0),
fetched as the community GGUF quantization
`unsloth/Qwen3.5-0.8B-GGUF` → `Qwen3.5-0.8B-Q4_K_M.gguf` by
`scripts/fetch-model.sh`. Refer to the model card for its license and usage
terms. `llama.cpp` is MIT-licensed and installed separately as `llama-server`.
