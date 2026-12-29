// Central application store: document, semantic levels, version cache,
// viewport-driven scheduler, prefetch, API status and metrics.

import { K_MAX, K_MIN, clampK, density } from '../core/levels';
import { PROMPT_VERSION, PROTOCOL_VERSION, TSV_GRAMMAR } from '../core/prompts';
import { textRunsOf, type ParsedDocument } from '../document/types';
import { loadConfig, normalizeConfig, saveConfig, LOCAL_BACKENDS, type AppConfig } from './config';
import { versionCache, type CacheIdentity } from './cache';
import { listModels } from '../llm/client';
import { transformRuns } from '../llm/transform';

export interface BlockSnapshot {
  level: number;
  /** null = original version (render original HTML). */
  runs: string[] | null;
  /** increases whenever displayed content changes */
  rev: number;
  targetReached: boolean;
  failed: string | null;
  pending: boolean;
}

export interface StoreStatus {
  connection: 'unknown' | 'checking' | 'ok' | 'error';
  models: string[];
  error: string | null;
  reachableBackends: string[];
}

export interface Progress {
  visibleTotal: number;
  visibleDone: number;
  active: number;
  queued: number;
  cacheHits: number;
  generations: number;
  failures: number;
  skipped: number;
  prefetchPercent: number;
  prefetchDone: boolean;
}

export interface RequestMetric {
  blockId: string;
  fromLevel: number;
  toLevel: number;
  latencyMs: number;
  attempts: number;
  ok: boolean;
  error?: string;
  kind?: string;
  startedAt: number;
}

export interface FailureRecord {
  key: string;
  blockId: string;
  level: number;
  message: string;
  kind?: string;
  attempts: number;
  raw?: string;
  at: number;
}

export interface FailureListEntry extends FailureRecord {
  index: number;
  snippet: string;
  currentLevel: number;
}

interface Task {
  blockId: string;
  fromLevel: number;
  toLevel: number;
  foreground: boolean;
  score: number[];
}

const EMIT_DELAY_MS = 0;

export class SemanticZoomStore {
  config: AppConfig;
  doc: ParsedDocument | null = null;
  identity: CacheIdentity | null = null;
  kTarget = 0;
  lastDirection: 1 | -1 = 1;

  status: StoreStatus = { connection: 'unknown', models: [], error: null, reachableBackends: [] };

  private listeners = new Set<() => void>();
  private versions = new Map<string, Map<number, string[]>>();
  private failed = new Map<string, FailureRecord>();
  /** Levels quietly given up on (short/awkward text where the 0.8B model copied or split); original stays. */
  private saturated = new Map<string, FailureRecord>();
  private snapshots = new Map<string, BlockSnapshot>();
  private revCounter = 0;
  private blockById = new Map<string, { block: import('../document/types').Block; index: number }>();
  private transformableIds: string[] = [];
  private visibleOrder: string[] = [];
  private visibleSet = new Set<string>();
  private hydrated = new Set<string>();
  private hydrating = new Set<string>();
  private inFlight = new Map<string, Task>();
  private generation = 0;
  private aborters = new Set<AbortController>();
  private progressCache: Progress | null = null;
  private lastTasks: Task[] = [];
  private metrics: RequestMetric[] = [];
  private wheelTimes: number[] = [];
  private commitTimes: number[] = [];
  private cacheHits = 0;
  private generationsCount = 0;
  private failuresCount = 0;
  private modelsRequestId = 0;
  private pumpScheduled = false;
  private lastPumpSig = '';
  uiVersion = 0;
  loadError: string | null = null;
  failurePanelOpen = false;
  failurePanelFocus: string | null = null;

  constructor() {
    this.config = loadConfig();
  }

  // ---------- subscriptions ----------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit(): void {
    this.progressCache = null;
    this.uiVersion++;
    for (const fn of Array.from(this.listeners)) fn();
  }

  setLoadError(msg: string | null): void {
    this.loadError = msg;
    this.emit();
  }

  retryFailed(): void {
    this.failed.clear();
    this.saturated.clear();
    this.snapshots.clear();
    this.emit();
    this.schedulePump();
  }

  retryFailure(key: string): void {
    const rec = this.failed.get(key) ?? this.saturated.get(key);
    if (!rec) return;
    this.failed.delete(key);
    this.saturated.delete(key);
    this.snapshots.delete(rec.blockId);
    this.emit();
    this.schedulePump();
  }

  getSkipped(): FailureListEntry[] {
    return this.buildFailureEntries(this.saturated.values());
  }

  private hasBlockedLevel(blockId: string, level: number): boolean {
    const key = `${blockId}@${level}`;
    return this.failed.has(key) || this.saturated.has(key);
  }

  showFailurePanel(blockId?: string): void {
    this.failurePanelOpen = true;
    this.failurePanelFocus = blockId ?? null;
    this.emit();
  }

  hideFailurePanel(): void {
    if (!this.failurePanelOpen && this.failurePanelFocus === null) return;
    this.failurePanelOpen = false;
    this.failurePanelFocus = null;
    this.emit();
  }

  getFailures(): FailureListEntry[] {
    return this.buildFailureEntries(this.failed.values());
  }

  private buildFailureEntries(records: Iterable<FailureRecord>): FailureListEntry[] {
    const out: FailureListEntry[] = [];
    for (const rec of records) {
      const entry = this.blockById.get(rec.blockId);
      const block = entry?.block;
      const runs = this.getVersion(rec.blockId, rec.level - (rec.level > 0 ? 1 : -1)) ?? [];
      const snippet = (runs.join(' ') || block?.originalHtml.replace(/<[^>]+>/g, '') || '').replace(/\s+/g, ' ').slice(0, 80);
      out.push({
        ...rec,
        index: entry ? entry.index + 1 : 0,
        snippet,
        currentLevel: this.displayedLevelFor(rec.blockId),
      });
    }
    out.sort((a, b) => a.index - b.index || a.level - b.level);
    return out;
  }

  // ---------- configuration ----------

  getConfig(): AppConfig {
    return this.config;
  }

  updateConfig(patch: Partial<AppConfig>, opts: { refreshModels?: boolean } = {}): void {
    const prev = this.config;
    const next = normalizeConfig({ ...prev, ...patch });
    const apiChanged = next.baseUrl !== prev.baseUrl || next.token !== prev.token;
    const modelChanged = next.model !== prev.model;
    const prefetchChanged = next.prefetch !== prev.prefetch || next.concurrency !== prev.concurrency;
    this.config = next;
    saveConfig(next);
    this.emit();
    if (apiChanged || opts.refreshModels) {
      void this.refreshModels();
      void this.probeBackends();
    }
    if (modelChanged) {
      this.resetForModelChange();
    }
    if (prefetchChanged) {
      this.schedulePump();
    }
  }

  // ---------- API status ----------

  async refreshModels(): Promise<void> {
    const reqId = ++this.modelsRequestId;
    const cfg = this.config;
    this.status = { ...this.status, connection: 'checking' };
    this.emit();
    if (!cfg.baseUrl.trim()) {
      this.status = { ...this.status, connection: 'error', error: 'API Base URL is empty', models: [] };
      this.emit();
      return;
    }
    const res = await listModels({ baseUrl: cfg.baseUrl, token: cfg.token, model: cfg.model });
    if (reqId !== this.modelsRequestId) return;
    if (!res.ok) {
      this.status = { ...this.status, connection: 'error', error: res.error.message, models: [] };
      this.emit();
      return;
    }
    const models = res.models;
    let selected = this.config.model;
    let modelChanged = false;
    if (!selected || !models.includes(selected)) {
      if (models.length > 0) {
        selected = models[0];
        modelChanged = true;
      }
    }
    this.status = { ...this.status, connection: 'ok', models, error: null };
    if (modelChanged) {
      this.updateConfig({ model: selected });
    }
    this.emit();
  }

  async probeBackends(): Promise<void> {
    const reachable: string[] = [];
    await Promise.all(
      LOCAL_BACKENDS.map(async (b) => {
        try {
          const u = new URL(this.config.baseUrl);
          if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return;
          const res = await fetch(`http://127.0.0.1:${b.port}/v1/models`, { signal: AbortSignal.timeout(1500) });
          if (res.ok) reachable.push(b.id);
        } catch {
          /* not running */
        }
      }),
    );
    this.status = { ...this.status, reachableBackends: reachable };
    this.emit();
  }

  switchBackend(backendId: string): void {
    const b = LOCAL_BACKENDS.find((x) => x.id === backendId);
    if (!b) return;
    try {
      const u = new URL(this.config.baseUrl);
      u.port = String(b.port);
      this.updateConfig({ baseUrl: u.toString().replace(/\/$/, '') }, { refreshModels: true });
    } catch {
      /* ignore */
    }
  }

  // ---------- document lifecycle ----------

  setDocument(doc: ParsedDocument | null): void {
    this.abortAll();
    this.generation++;
    this.doc = doc;
    this.kTarget = 0;
    this.lastDirection = 1;
    this.versions.clear();
    this.failed.clear();
    this.saturated.clear();
    this.snapshots.clear();
    this.hydrated.clear();
    this.hydrating.clear();
    this.inFlight.clear();
    this.visibleOrder = [];
    this.visibleSet = new Set();
    this.metrics = [];
    this.cacheHits = 0;
    this.generationsCount = 0;
    this.failuresCount = 0;
    this.blockById.clear();
    this.transformableIds = [];
    if (doc) {
      doc.blocks.forEach((block, index) => {
        this.blockById.set(block.id, { block, index });
        if (block.transformable) this.transformableIds.push(block.id);
      });
      this.identity = { docHash: doc.docHash, modelKey: this.config.model || '(no-model)' };
    } else {
      this.identity = null;
    }
    this.emit();
    this.schedulePump();
  }

  private resetForModelChange(): void {
    if (!this.doc) return;
    this.abortAll();
    this.generation++;
    this.versions.clear();
    this.failed.clear();
    this.saturated.clear();
    this.snapshots.clear();
    this.hydrated.clear();
    this.hydrating.clear();
    this.inFlight.clear();
    this.identity = { docHash: this.doc.docHash, modelKey: this.config.model || '(no-model)' };
    this.generationsCount = 0;
    this.failuresCount = 0;
    this.emit();
    this.schedulePump();
  }

  private abortAll(): void {
    for (const c of this.aborters) c.abort();
    this.aborters.clear();
  }

  // ---------- viewport & target ----------

  setVisibleBlocks(ids: string[]): void {
    const nextSet = new Set(ids);
    let changed = nextSet.size !== this.visibleSet.size;
    if (!changed) {
      for (const id of ids) if (!this.visibleSet.has(id)) { changed = true; break; }
    }
    if (!changed) {
      // order may change (rare); still check
      if (ids.join(',') === this.visibleOrder.join(',')) return;
    }
    // keep only transformable blocks, in DOM/doc order
    const filtered = new Set<string>();
    for (const id of nextSet) {
      const entry = this.blockById.get(id);
      if (entry && entry.block.transformable) filtered.add(id);
    }
    this.visibleSet = filtered;
    this.visibleOrder = a_ordered(this.transformableIds, filtered);
    for (const id of this.visibleOrder) this.hydrateBlock(id);
    this.emit();
    this.schedulePump();
  }

  setTargetK(k: number, direction?: 1 | -1): void {
    const next = clampK(k);
    if (direction) this.lastDirection = direction;
    if (next !== this.kTarget) {
      this.kTarget = next;
      this.failed.clear();
      // measure wheel -> frame response
      const t0 = performance.now();
      requestAnimationFrame(() => {
        this.recordLatency(this.wheelTimes, performance.now() - t0, 200);
      });
      this.emit();
      this.schedulePump();
    }
  }

  targetDensity(): number {
    return density(this.kTarget);
  }

  // ---------- hydration ----------

  private hydrateBlock(blockId: string): void {
    if (!this.identity) return;
    if (this.hydrated.has(blockId) || this.hydrating.has(blockId)) return;
    if (!versionCache.available) {
      this.hydrated.add(blockId);
      return;
    }
    const identity = this.identity;
    const gen = this.generation;
    this.hydrating.add(blockId);
    void versionCache.getBlockLevels(identity, blockId).then((entries) => {
      if (gen !== this.generation) return;
      this.hydrating.delete(blockId);
      this.hydrated.add(blockId);
      const map = this.versions.get(blockId) ?? new Map<number, string[]>();
      let added = 0;
      for (const e of entries) {
        if (!map.has(e.level)) {
          map.set(e.level, e.value.runs);
          added++;
        }
      }
      if (added > 0) {
        this.versions.set(blockId, map);
        this.cacheHits += added;
        this.snapshots.delete(blockId);
        // measure cache-hit-to-commit latency (store commit; DOM commit follows in same frame)
        const t0 = performance.now();
        requestAnimationFrame(() => this.recordLatency(this.commitTimes, performance.now() - t0, 500));
      }
      this.emit();
      this.schedulePump();
    });
  }

  // ---------- version access ----------

  private getVersion(blockId: string, level: number): string[] | undefined {
    if (level === 0) {
      const entry = this.blockById.get(blockId);
      if (!entry) return undefined;
      return textRunsOf(entry.block);
    }
    return this.versions.get(blockId)?.get(level);
  }

  displayedLevelFor(blockId: string): number {
    const target = this.kTarget;
    if (target === 0) return 0;
    const map = this.versions.get(blockId);
    if (!map || map.size === 0) return 0;
    const dir = target > 0 ? 1 : -1;
    for (let l = target; l !== 0; l -= dir) {
      if (map.has(l)) return l;
    }
    return 0;
  }

  getBlockSnapshot(blockId: string): BlockSnapshot {
    const cached = this.snapshots.get(blockId);
    const level = this.displayedLevelFor(blockId);
    const runs = level === 0 ? null : this.versions.get(blockId)?.get(level) ?? null;
    const failedMsg = this.failureForBlock(blockId);
    const pending = this.isBlockPending(blockId);
    const targetReached = this.kTarget === 0 || (level === this.kTarget);
    if (cached && cached.level === level && cached.runs === runs && cached.targetReached === targetReached && cached.failed === failedMsg && cached.pending === pending) {
      return cached;
    }
    const contentChanged = !cached || cached.level !== level || cached.runs !== runs;
    const snap: BlockSnapshot = {
      level,
      runs,
      rev: contentChanged ? ++this.revCounter : cached!.rev,
      targetReached,
      failed: failedMsg,
      pending,
    };
    this.snapshots.set(blockId, snap);
    return snap;
  }

  private failureForBlock(blockId: string): string | null {
    if (!this.doc || this.kTarget === 0) return null;
    const dir = this.kTarget > 0 ? 1 : -1;
    for (let l = dir; l !== this.kTarget + dir; l += dir) {
      const rec = this.failed.get(`${blockId}@${l}`);
      if (rec) return rec.message;
      if (this.getVersion(blockId, l) === undefined) break;
    }
    return null;
  }

  private isBlockPending(blockId: string): boolean {
    for (const task of this.inFlight.values()) if (task.blockId === blockId) return true;
    return false;
  }

  // ---------- scheduler ----------

  private nextMissingToward(blockId: string, target: number): { from: number; to: number } | null {
    if (target === 0) return null;
    const dir = target > 0 ? 1 : -1;
    if (this.getVersion(blockId, target) !== undefined) return null;
    let prev = 0;
    for (let l = dir; ; l += dir) {
      if (this.getVersion(blockId, l) !== undefined) {
        prev = l;
        if (l === target) return null;
        continue;
      }
      // A failed level blocks this chain until a user-triggered retry.
      if (this.hasBlockedLevel(blockId, l)) return null;
      return { from: prev, to: l };
    }
  }

  private nextMissingInDirection(blockId: string, dir: 1 | -1, limit: number): { from: number; to: number } | null {
    // nearest missing level starting from 0 outward, bounded by limit (inclusive)
    let prev = 0;
    for (let l = dir; dir > 0 ? l <= limit : l >= limit; l += dir) {
      if (this.getVersion(blockId, l) !== undefined) {
        prev = l;
        continue;
      }
      if (this.hasBlockedLevel(blockId, l)) return null;
      return { from: prev, to: l };
    }
    return null;
  }

  private buildTasks(): Task[] {
    if (!this.doc || !this.identity) return [];
    const cfg = this.config;
    if (!cfg.baseUrl.trim() || !cfg.model) return [];
    const fg: Task[] = [];
    const bg: Task[] = [];
    const visibleIndex = this.visibleOrder;

    // Foreground: visible blocks toward kTarget, breadth-first by step depth
    visibleIndex.forEach((blockId, visIdx) => {
      if (!this.isBlockReady(blockId)) return;
      const step = this.nextMissingToward(blockId, this.kTarget);
      if (!step) return;
      fg.push({
        blockId,
        fromLevel: step.from,
        toLevel: step.to,
        foreground: true,
        score: [Math.abs(step.to), visIdx, 0],
      });
    });
    fg.sort((a, b) => a.score[0] - b.score[0] || a.score[1] - b.score[1]);

    const p = cfg.prefetch;
    if (p <= 0) return fg;

    const blockCount = this.transformableIds.length;
    if (blockCount === 0) return fg;

    // Determine background block scope
    let scope: string[];
    let extraLevels = 0;
    if (p >= 100) {
      scope = this.transformableIds;
      extraLevels = Number.POSITIVE_INFINITY;
    } else {
      // spatial radius around visible range proportional to p
      const posOf: Record<string, number> = {};
      this.transformableIds.forEach((id, i) => (posOf[id] = i));
      let lo = Number.POSITIVE_INFINITY;
      let hi = -1;
      for (const id of visibleIndex) {
        const pos = posOf[id];
        if (pos === undefined) continue;
        lo = Math.min(lo, pos);
        hi = Math.max(hi, pos);
      }
      const hasVisible = hi >= 0;
      const radius = Math.ceil((p / 100) * blockCount);
      const fromIdx = hasVisible ? Math.max(0, lo - radius) : 0;
      const toIdx = hasVisible ? Math.min(blockCount - 1, hi + radius) : blockCount - 1;
      scope = this.transformableIds.slice(fromIdx, toIdx + 1);
      extraLevels = Math.max(1, Math.round((p / 100) * 5));
    }

    const upTarget = extraLevels === Number.POSITIVE_INFINITY ? K_MAX : Math.min(K_MAX, Math.max(this.kTarget, 0) + extraLevels);
    const downTarget = extraLevels === Number.POSITIVE_INFINITY ? K_MIN : Math.max(K_MIN, Math.min(this.kTarget, 0) - extraLevels);

    const visibleSet = this.visibleSet;
    const posIndex: Record<string, number> = {};
    this.transformableIds.forEach((id, i) => (posIndex[id] = i));
    const visiblePositions = this.visibleOrder.map((id) => posIndex[id]).filter((v) => v !== undefined);
    const visLo = visiblePositions.length ? Math.min(...visiblePositions) : 0;
    const visHi = visiblePositions.length ? Math.max(...visiblePositions) : blockCount - 1;

    const fgSet = new Set(fg.map((t) => t.blockId));

    for (const blockId of scope) {
      if (!this.isBlockReady(blockId)) continue;
      const idx = posIndex[blockId] ?? 0;
      const spatial = idx < visLo ? visLo - idx : idx > visHi ? idx - visHi : 0;
      const isVisible = visibleSet.has(blockId);
      // target toward kTarget for non-visible blocks in scope (visible handled in fg)
      if (!isVisible && !fgSet.has(blockId) && this.kTarget !== 0) {
        const step = this.nextMissingToward(blockId, this.kTarget);
        if (step) {
          bg.push({
            blockId,
            fromLevel: step.from,
            toLevel: step.to,
            foreground: false,
            score: [0, Math.abs(step.to), spatial, 0, idx],
          });
        }
      }
      // semantic expansion beyond target (both directions)
      const up = this.nextMissingInDirection(blockId, 1, upTarget);
      if (up && !fgSet.has(blockId) && (up.to > Math.max(this.kTarget, 0) || this.kTarget === 0 || !isVisible)) {
        // avoid duplicating the foreground target step
        const dup = fg.some((t) => t.blockId === blockId && t.toLevel === up.to);
        const dupBgTarget = isVisible && up.to <= Math.max(this.kTarget, 0);
        if (!dup && !dupBgTarget) {
          const dirPref = this.lastDirection === 1 ? 0 : 1;
          bg.push({
            blockId,
            fromLevel: up.from,
            toLevel: up.to,
            foreground: false,
            score: [1, Math.abs(up.to - this.kTarget), spatial, dirPref, idx],
          });
        }
      }
      const down = this.nextMissingInDirection(blockId, -1, downTarget);
      if (down) {
        const dup = fg.some((t) => t.blockId === blockId && t.toLevel === down.to);
        const dupBgTarget = isVisible && down.to >= Math.min(this.kTarget, 0);
        if (!dup && !dupBgTarget) {
          const dirPref = this.lastDirection === -1 ? 0 : 1;
          bg.push({
            blockId,
            fromLevel: down.from,
            toLevel: down.to,
            foreground: false,
            score: [1, Math.abs(down.to - this.kTarget), spatial, dirPref, idx],
          });
        }
      }
    }
    bg.sort((a, b) => compareScores(a.score, b.score));
    return [...fg, ...bg];
  }

  private isBlockReady(blockId: string): boolean {
    if (!blockByIdExists(this.blockById, blockId)) return false;
    if (!this.hydrated.has(blockId)) {
      this.hydrateBlock(blockId);
    }
    return this.hydrated.has(blockId);
  }

  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  private pump(): void {
    if (!this.doc || !this.identity) return;
    const tasks = this.buildTasks();
    this.lastTasks = tasks;
    if (!this.config.baseUrl.trim() || !this.config.model) {
      this.emit();
      return;
    }
    let launched = false;
    const activeByBlock = new Set<string>();
    for (const t of this.inFlight.values()) activeByBlock.add(t.blockId);
    for (const task of tasks) {
      if (this.inFlight.size >= this.config.concurrency) break;
      const key = `${task.blockId}@${task.toLevel}`;
      if (this.inFlight.has(key)) continue;
      if (this.failed.has(key) || this.saturated.has(key)) continue;
      if (activeByBlock.has(task.blockId)) continue; // one step per block at a time
      const fromRuns = this.getVersion(task.blockId, task.fromLevel);
      if (!fromRuns) continue;
      this.launch(task, fromRuns);
      activeByBlock.add(task.blockId);
      launched = true;
    }
    const sig = `${tasks.length}:${tasks.filter((t) => t.foreground).length}:${this.inFlight.size}:${this.failed.size}:${this.saturated.size}`;
    if (launched || sig !== this.lastPumpSig) {
      this.lastPumpSig = sig;
      this.emit();
    } else {
      this.progressCache = null;
    }
  }

  private launch(task: Task, fromRuns: string[]): void {
    if (!this.identity) return;
    const key = `${task.blockId}@${task.toLevel}`;
    const cfg = this.config;
    const gen = this.generation;
    const ctrl = new AbortController();
    this.aborters.add(ctrl);
    this.inFlight.set(key, task);
    this.snapshots.delete(task.blockId);

    const local = isLocalHost(cfg.baseUrl);
    const explicitNumbers = cfg.lineNumbers;
    const direction: 1 | -1 = task.toLevel > task.fromLevel ? 1 : -1;
    const startedAt = performance.now();

    void transformRuns(
      { baseUrl: cfg.baseUrl, token: cfg.token, model: cfg.model },
      fromRuns,
      direction,
      explicitNumbers,
      { grammar: local ? TSV_GRAMMAR : undefined, signal: ctrl.signal },
    ).then((outcome) => {
      this.aborters.delete(ctrl);
      if (gen !== this.generation) return;
      this.inFlight.delete(key);
      this.snapshots.delete(task.blockId);
      const latencyMs = performance.now() - startedAt;
      this.metrics.push({
        blockId: task.blockId,
        fromLevel: task.fromLevel,
        toLevel: task.toLevel,
        latencyMs,
        attempts: outcome.attempts,
        ok: outcome.ok,
        error: outcome.error,
        kind: outcome.errorKind,
        startedAt,
      });
      if (this.metrics.length > 500) this.metrics.splice(0, this.metrics.length - 500);
      if (outcome.ok && outcome.runs) {
        this.generationsCount++;
        const map = this.versions.get(task.blockId) ?? new Map<number, string[]>();
        if (!map.has(task.toLevel)) {
          map.set(task.toLevel, outcome.runs);
          this.versions.set(task.blockId, map);
          versionCache.put(this.identity!, task.blockId, task.toLevel, { runs: outcome.runs, createdAt: Date.now() });
        }
        this.failed.delete(key);
        this.saturated.delete(key);
        if (this.status.connection !== 'ok' && this.status.connection !== 'checking') {
          this.status = { ...this.status, connection: 'ok', error: null };
        }
      } else if (outcome.errorKind !== 'aborted') {
        const infraError = ['unreachable', 'cors', 'auth', 'http', 'timeout', 'model'].includes(outcome.errorKind ?? '');
        const block = this.blockById.get(task.blockId)?.block;
        const shortText = block ? ((block.proseSentences ?? 0) < 2 || (block.proseLetters ?? 0) < 60) : false;
        if (!infraError && shortText) {
          // Short/awkward text: the 0.8B model copied or split it rather than
          // condensing. Treat this level as saturated (keep original content,
          // listed as "跳过" with full details, no error alert); the user can
          // still force a retry from the panel.
          this.saturated.set(key, {
            key,
            blockId: task.blockId,
            level: task.toLevel,
            message: outcome.error ?? 'saturated',
            kind: 'saturated',
            attempts: outcome.attempts,
            raw: outcome.raw ? outcome.raw.slice(0, 2000) : undefined,
            at: Date.now(),
          });
          console.info('[semanticZoom] short text left unchanged (saturated)', { blockId: task.blockId, toLevel: task.toLevel, reason: outcome.error });
        } else {
          this.failuresCount++;
          const rec: FailureRecord = {
            key,
            blockId: task.blockId,
            level: task.toLevel,
            message: outcome.error ?? 'request failed',
            kind: outcome.errorKind,
            attempts: outcome.attempts,
            raw: outcome.raw ? outcome.raw.slice(0, 2000) : undefined,
            at: Date.now(),
          };
          this.failed.set(key, rec);
          // Surface failures for debugging in the browser console as well.
          console.warn('[semanticZoom] semantic transform failed', {
            blockId: task.blockId,
            fromLevel: task.fromLevel,
            toLevel: task.toLevel,
            error: rec.message,
            kind: rec.kind,
            attempts: rec.attempts,
            raw: rec.raw,
          });
          if (infraError) {
            this.status = { ...this.status, connection: 'error', error: outcome.error ?? 'API error' };
          }
        }
      }
      this.emit();
      this.schedulePump();
    });
  }

  // ---------- progress & metrics ----------

  private recordLatency(arr: number[], value: number, cap: number): void {
    arr.push(value);
    if (arr.length > cap) arr.shift();
  }

  getMetrics() {
    return {
      requests: this.metrics.slice(),
      wheelLatencies: this.wheelTimes.slice(),
      commitLatencies: this.commitTimes.slice(),
    };
  }

  getProgress(): Progress {
    if (this.progressCache) return this.progressCache;
    if (!this.doc) {
      this.progressCache = {
        visibleTotal: 0, visibleDone: 0, active: 0, queued: 0, cacheHits: 0, generations: 0,
        failures: this.failed.size, skipped: this.saturated.size, prefetchPercent: 0, prefetchDone: true,
      };
      return this.progressCache;
    }
    const visTransformable = this.visibleOrder;
    const visibleTotal = visTransformable.length;
    let visibleDone = 0;
    for (const id of visTransformable) {
      if (this.kTarget === 0 || this.versions.get(id)?.has(this.kTarget) || this.nextMissingToward(id, this.kTarget) === null) visibleDone++;
    }
    const queued = Math.max(0, this.lastTasks.length - this.inFlight.size);
    const p = this.config.prefetch;
    const totalBlocks = this.transformableIds.length;
    let prefetchPercent = 0;
    let prefetchDone = false;
    if (p === 0) {
      prefetchDone = visibleDone === visibleTotal && this.inFlight.size === 0 && this.lastTasks.length === 0;
      prefetchPercent = prefetchDone ? 100 : visibleTotal ? Math.floor((visibleDone / visibleTotal) * 100) : 0;
    } else {
      // Goal coverage for the current prefetch scope.
      let scope: string[];
      let extra: number;
      if (p >= 100) {
        scope = this.transformableIds;
        extra = Number.POSITIVE_INFINITY;
      } else {
        const posOf: Record<string, number> = {};
        this.transformableIds.forEach((id, i) => (posOf[id] = i));
        let lo = Number.POSITIVE_INFINITY;
        let hi = -1;
        for (const id of this.visibleOrder) {
          const pos = posOf[id];
          if (pos === undefined) continue;
          lo = Math.min(lo, pos);
          hi = Math.max(hi, pos);
        }
        const radius = Math.ceil((p / 100) * totalBlocks);
        const fromIdx = hi >= 0 ? Math.max(0, lo - radius) : 0;
        const toIdx = hi >= 0 ? Math.min(totalBlocks - 1, hi + radius) : totalBlocks - 1;
        scope = this.transformableIds.slice(fromIdx, toIdx + 1);
        extra = Math.max(1, Math.round((p / 100) * 5));
      }
      let covered = 0;
      let total = 0;
      const kT = this.kTarget;
      for (const id of scope) {
        let lo = extra === Number.POSITIVE_INFINITY ? K_MIN : Math.max(K_MIN, Math.min(0, kT) - extra);
        let hi = extra === Number.POSITIVE_INFINITY ? K_MAX : Math.min(K_MAX, Math.max(0, kT) + extra);
        // A failed level saturates its direction: levels further out are unreachable
        // and are not part of the goal. The failed level itself counts as covered.
        for (const key of [...this.failed.keys(), ...this.saturated.keys()]) {
          if (!key.startsWith(`${id}@`)) continue;
          const lv = Number(key.slice(id.length + 1));
          if (lv > 0 && lv <= hi) hi = lv;
          if (lv < 0 && lv >= lo) lo = lv;
        }
        if (hi < lo) continue;
        total += hi - lo + 1;
        let have = 0;
        for (let lv = lo; lv <= hi; lv++) {
          if (lv === 0 || this.versions.get(id)?.has(lv) || this.hasBlockedLevel(id, lv)) have++;
        }
        covered += have;
      }
      prefetchPercent = total ? Math.min(100, Math.floor((covered / total) * 100)) : 100;
      const anyBg = this.lastTasks.some((t) => !t.foreground);
      const allHydrated = scope.every((id) => this.hydrated.has(id));
      prefetchDone = covered >= total && this.inFlight.size === 0 && !anyBg && allHydrated && visibleDone === visibleTotal;
    }
    this.progressCache = {
      visibleTotal,
      visibleDone,
      active: this.inFlight.size,
      queued,
      cacheHits: this.cacheHits,
      generations: this.generationsCount,
      failures: this.failed.size,
      skipped: this.saturated.size,
      prefetchPercent,
      prefetchDone,
    };
    return this.progressCache;
  }

  getBlockElementMeta(blockId: string) {
    return this.blockById.get(blockId);
  }
}

function isLocalHost(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
  } catch {
    return false;
  }
}

function compareScores(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function a_ordered(ids: string[], set: Set<string>): string[] {
  return ids.filter((id) => set.has(id));
}

function blockByIdExists(map: Map<string, { block: import('../document/types').Block; index: number }>, id: string): boolean {
  return map.has(id);
}

export const store = new SemanticZoomStore();
