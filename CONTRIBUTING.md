# Contributing

Thanks for improving semanticZoom. Small, focused changes with a test are the
easiest to review.

## Setup

```bash
pnpm install
pnpm test                 # unit tests (Vitest)
pnpm build                # type-check + production build
pnpm test:e2e             # mocked browser acceptance tests (Playwright)
```

Optional local model for semantic zoom:

```bash
scripts/fetch-model.sh    # downloads Qwen3.5-0.8B Q4_K_M into ./models
scripts/start-llama-all.sh
pnpm dev                  # http://127.0.0.1:5173
```

Requirements: Node 20+, pnpm 9+, `llama-server` from llama.cpp on `PATH` for
semantic zoom (the reader itself needs no backend). Playwright browsers are
installed with `pnpm exec playwright install chromium`.

## Where to change things

| Area | Files |
| --- | --- |
| Density levels, sentence split, TSV protocol, prompts | `src/core/` |
| Format parsers, sanitisation, document model | `src/document/` |
| API client and single-block transform/validation | `src/llm/` |
| Scheduler, prefetch, cache, config, failure state | `src/store/` |
| UI components and styles | `src/components/`, `src/styles.css` |
| Acceptance evidence and design notes | `docs/` |

## Expectations

- Keep the two fixed system prompts and the single TSV range-replace operator.
- Preserve the immutable original document: invalid or failed edits must never
  mutate original content.
- Add or update a unit test for protocol/sentence/level changes; use
  `tests/e2e/mock.spec.ts` for browser behaviour and `tests/e2e/real.spec.ts`
  for real-model checks.
- Do not commit model files, `node_modules/`, `dist/` or credentials.

## Reporting

- Bugs / ideas: GitHub issues (include reproduction and environment).
- Security: private advisory, see `SECURITY.md`.
- Larger changes: open an issue first so design and scope can be agreed.

## License

By contributing you agree that your contributions are licensed under the MIT
License (`LICENSE`).
