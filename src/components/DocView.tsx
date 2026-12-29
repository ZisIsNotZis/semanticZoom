import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Block, DocNode, ParsedDocument } from '../document/types';
import { BlockView, LayoutContext, MeasureBlock } from './BlockView';
import { store } from '../store/store';

let mermaidSeq = 0;

function MermaidBlock({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({ startOnLoad: false, theme: 'base', securityLevel: 'strict', themeVariables: { fontSize: '14px' } });
        const id = `mz-mermaid-${++mermaidSeq}`;
        const result = await mermaid.render(id, code);
        if (cancelled) return;
        if (ref.current) ref.current.innerHTML = result.svg;
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code]);
  if (error) {
    return <pre className="code-block"><code>{code}</code></pre>;
  }
  return <div className="mermaid-diagram" ref={ref} />;
}

interface RenderCtx {
  blockMap: Map<string, Block>;
  measure: boolean;
}

function renderNodes(nodes: DocNode[], ctx: RenderCtx, keyPrefix = 'n'): React.ReactNode {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (node.t) {
      case 'block': {
        const block = ctx.blockMap.get(node.id);
        if (!block) return null;
        return ctx.measure ? <MeasureBlock key={key} block={block} /> : <BlockView key={key} block={block} />;
      }
      case 'code':
        return <div key={key} className="raw-block" dangerouslySetInnerHTML={{ __html: node.html }} />;
      case 'math':
        return <div key={key} className="raw-block math-block" dangerouslySetInnerHTML={{ __html: node.html }} />;
      case 'mermaid':
        return ctx.measure ? (
          <pre key={key} className="code-block"><code>{node.code}</code></pre>
        ) : (
          <MermaidBlock key={key} code={node.code} />
        );
      case 'html':
        return <div key={key} className="raw-block" dangerouslySetInnerHTML={{ __html: node.html }} />;
      case 'quote':
        return <blockquote key={key}>{renderNodes(node.children, ctx, key)}</blockquote>;
      case 'list': {
        const Tag = node.ordered ? 'ol' : 'ul';
        return (
          <Tag key={key} start={node.ordered ? node.start : undefined}>
            {node.items.map((children, idx) => (
              <li key={idx}>{renderNodes(children, ctx, `${key}-${idx}`)}</li>
            ))}
          </Tag>
        );
      }
      case 'table':
        return (
          <div key={key} className="table-wrap">
            <table>
              {node.head.length > 0 && (
                <thead>
                  {node.head.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((id, ci) => {
                        const block = id ? ctx.blockMap.get(id) : undefined;
                        return (
                          <th key={ci}>
                            {block ? (ctx.measure ? <MeasureBlock block={block} /> : <BlockView block={block} />) : null}
                          </th>
                        );
                      })}
                    </tr>
                  ))}
                </thead>
              )}
              <tbody>
                {node.rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((id, ci) => {
                      const block = id ? ctx.blockMap.get(id) : undefined;
                      return (
                        <td key={ci}>
                          {block ? (ctx.measure ? <MeasureBlock block={block} /> : <BlockView block={block} />) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

export function DocView({ doc }: { doc: ParsedDocument }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [heights, setHeights] = useState<Map<string, number>>(new Map());
  const [measured, setMeasured] = useState(false);
  const blockMap = useMemo(() => {
    const m = new Map<string, Block>();
    for (const b of doc.blocks) m.set(b.id, b);
    return m;
  }, [doc]);

  const measure = useCallback(() => {
    const root = contentRef.current;
    if (!root) return;
    const els = root.querySelectorAll<HTMLElement>('[data-mid]');
    const next = new Map<string, number>();
    let maxH = 0;
    els.forEach((el) => {
      const id = el.dataset.mid!;
      const h = el.getBoundingClientRect().height;
      if (h > 0) {
        next.set(id, Math.ceil(h));
        maxH = Math.max(maxH, h);
      }
    });
    setHeights((prev) => {
      if (prev.size === next.size) {
        let same = true;
        for (const [k, v] of next) {
          if (prev.get(k) !== v) { same = false; break; }
        }
        if (same) return prev;
      }
      return next;
    });
    setMeasured(true);
    void maxH;
  }, []);

  // initial measurement
  useLayoutEffect(() => {
    measure();
    const t = window.setTimeout(measure, 200);
    if (typeof document !== 'undefined' && (document as unknown as { fonts?: FontFaceSet }).fonts) {
      (document as unknown as { fonts: FontFaceSet }).fonts.ready.then(() => measure()).catch(() => {});
    }
    return () => window.clearTimeout(t);
  }, [doc, measure]);

  // re-measure on width change / window resize (browser zoom included)
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    let timer = 0;
    let lastWidth = root.clientWidth;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (contentRef.current && contentRef.current.clientWidth !== lastWidth) {
          lastWidth = contentRef.current.clientWidth;
          measure();
        }
      }, 120);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(root);
    window.addEventListener('resize', schedule);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      window.clearTimeout(timer);
    };
  }, [measure]);

  // viewport tracking
  useEffect(() => {
    const root = contentRef.current;
    const scroll = scrollRef.current;
    if (!root || !scroll) return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const e of entries) {
          const el = e.target as HTMLElement;
          const id = el.dataset.bid;
          if (!id) continue;
          if (e.isIntersecting) {
            if (!visible.has(id)) {
              visible.add(id);
              changed = true;
            }
          } else if (visible.has(id)) {
            visible.delete(id);
            changed = true;
          }
        }
        if (changed) {
          // doc order
          const ids: string[] = [];
          root.querySelectorAll<HTMLElement>('[data-bid]').forEach((el) => {
            const id = el.dataset.bid!;
            if (visible.has(id)) ids.push(id);
          });
          store.setVisibleBlocks(ids);
        }
      },
      { root: scroll, rootMargin: '0px', threshold: 0.01 },
    );
    const attach = () => {
      root.querySelectorAll<HTMLElement>('[data-bid]').forEach((el) => observer.observe(el));
    };
    attach();
    const mo = new MutationObserver(() => attach());
    mo.observe(root, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      observer.disconnect();
    };
  }, [doc]);

  const measureCtx: RenderCtx = useMemo(() => ({ blockMap, measure: true }), [blockMap]);
  const renderCtx: RenderCtx = useMemo(() => ({ blockMap, measure: false }), [blockMap]);

  return (
    <div className="doc-scroll" ref={scrollRef}>
      <div className="doc-page">
        <div className="doc-content" ref={contentRef}>
          {renderNodes(doc.nodes, renderCtx)}
          <div className="doc-measure" aria-hidden="true">
            {renderNodes(doc.nodes, measureCtx, 'm')}
          </div>
        </div>
      </div>
    </div>
  );
}
