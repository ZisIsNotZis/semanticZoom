# Changelog

All notable changes are documented here. Versions follow [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-26

First public release.

### Added
- Local-first, backendless Semantic Zoom Document Viewer (Vite + React + TypeScript).
- Continuous semantic density zoom with `Shift` + wheel: `k ∈ [-15, 29]`, `D(k) = 0.9^k`; `Ctrl` + wheel stays native browser zoom.
- Stable block layout: fixed anchor heights, `font-size ∝ 1/√density` with fit-to-box, 120 ms crossfade/font interpolation.
- Readers: Markdown/GFM (tables, KaTeX math, highlight.js code, Mermaid, lists, quotes), PDF (pdf.js canvas + text layer + in-place overlays), DOCX (mammoth), HTML (DOMPurify), TXT/LOG, CSV/TSV, JSON/YAML/XML and common source code.
- Strict one-operator TSV range-replace protocol with validation (line ranges, unique literal/`*` glob matches, overlaps, protected content) plus a GBNF grammar for local llama.cpp endpoints.
- OpenAI-compatible API client (URL normalisation, `/models`, `/chat/completions`, thinking off, timeouts, error classification).
- Local llama-server launchers for dGPU (CUDA) and CPU; backend dropdown only exposes reachable local endpoints.
- Viewport-driven breadth-first scheduler, concurrency 1–16, prefetch 0–100% (0% strictly on-demand, 100% covers all reachable levels then stops), IndexedDB + in-memory version cache keyed by document/block/level/model/prompt/protocol.
- Inspectable failure UI: `失败 N ▾` / `跳过 N` details panel with reason, attempts, original snippet, expandable raw model output, per-item and retry-all actions; `console.warn`/`console.info` diagnostics.
- Natural-language-only transform selection; short text saturates quietly; inline code/math/links/images stay protected.
- Unit tests (Vitest), real-model integration tests, deterministic mocked browser E2E and real-Qwen3.5-0.8B E2E (Playwright).
- Representative sample documents in `samples/`.

### Known limits
- CPU single-level latency is ~0.8–1.4 s (target 300–800 ms); dGPU warm single requests ~0.2 s.
- The 0.8B model occasionally copies or splits short lines; those blocks are skipped (saturated) and listed in the panel, not shown as errors.
- Intel iGPU/NPU (OpenVINO) are not validated because the tested llama.cpp build exposes CUDA/CPU only.
- No OCR for scanned PDFs; PDF overlays assume light page backgrounds.
