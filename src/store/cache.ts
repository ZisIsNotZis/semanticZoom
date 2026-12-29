// Version cache: IndexedDB for persistence + in-memory hot map.
// Key = docHash | blockId | level | modelIdentity | promptVersion | protocolVersion.

import { PROMPT_VERSION, PROTOCOL_VERSION } from '../core/prompts';

export interface CacheIdentity {
  docHash: string;
  /** model id (+ parser/format version baked into docHash) */
  modelKey: string;
}

export interface CachedVersion {
  runs: string[];
  createdAt: number;
}

const DB_NAME = 'semantic-zoom-cache';
const STORE = 'versions';
const DB_VERSION = 1;

export function cacheKey(identity: CacheIdentity, blockId: string, level: number): string {
  return [identity.docHash, blockId, String(level), identity.modelKey, PROMPT_VERSION, PROTOCOL_VERSION].join('|');
}

export function memoryKey(identity: CacheIdentity, blockId: string, level: number): string {
  return `${identity.docHash}|${blockId}|${level}|${identity.modelKey}|${PROMPT_VERSION}|${PROTOCOL_VERSION}`;
}

export class VersionCache {
  private mem = new Map<string, CachedVersion>();
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private dbFailed = false;
  private memLimit = 4000;
  private writeQueue: Array<{ key: string; value: CachedVersion }> = [];
  private flushing = false;
  available = true;

  constructor() {
    if (typeof indexedDB !== 'undefined') {
      void this.open();
    } else {
      this.available = false;
    }
  }

  private open(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        req.onsuccess = () => {
          this.db = req.result;
          this.db.onversionchange = () => {
            this.db?.close();
            this.db = null;
          };
          resolve(this.db);
        };
        req.onerror = () => {
          this.dbFailed = true;
          this.available = false;
          resolve(null);
        };
      } catch {
        this.dbFailed = true;
        this.available = false;
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  getSync(identity: CacheIdentity, blockId: string, level: number): CachedVersion | undefined {
    return this.mem.get(memoryKey(identity, blockId, level));
  }

  async get(identity: CacheIdentity, blockId: string, level: number): Promise<CachedVersion | undefined> {
    const mk = memoryKey(identity, blockId, level);
    const hot = this.mem.get(mk);
    if (hot) return hot;
    if (this.dbFailed) return undefined;
    const db = await this.open();
    if (!db) return undefined;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(cacheKey(identity, blockId, level));
        req.onsuccess = () => {
          const val = req.result as CachedVersion | undefined;
          if (val && Array.isArray(val.runs)) {
            this.putMemory(mk, val);
            resolve(val);
          } else resolve(undefined);
        };
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  /** Load all persisted levels for one block (hot cache already handled). */
  async getBlockLevels(identity: CacheIdentity, blockId: string): Promise<Array<{ level: number; value: CachedVersion }>> {
    const out: Array<{ level: number; value: CachedVersion }> = [];
    if (this.dbFailed) return out;
    const db = await this.open();
    if (!db) return out;
    const prefix = [identity.docHash, blockId].join('|') + '|';
    const suffix = `|${identity.modelKey}|${PROMPT_VERSION}|${PROTOCOL_VERSION}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
        const req = tx.objectStore(STORE).openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve(out);
            return;
          }
          const key = String(cursor.key);
          if (key.endsWith(suffix)) {
            const mid = key.slice(prefix.length, key.length - suffix.length);
            const level = Number(mid);
            const val = cursor.value as CachedVersion;
            if (Number.isInteger(level) && val && Array.isArray(val.runs)) {
              this.putMemory(memoryKey(identity, blockId, level), val);
              out.push({ level, value: val });
            }
          }
          cursor.continue();
        };
        req.onerror = () => resolve(out);
      } catch {
        resolve(out);
      }
    });
  }

  put(identity: CacheIdentity, blockId: string, level: number, value: CachedVersion): void {
    const mk = memoryKey(identity, blockId, level);
    this.putMemory(mk, value);
    this.writeQueue.push({ key: cacheKey(identity, blockId, level), value });
    void this.flush();
  }

  private putMemory(mk: string, value: CachedVersion): void {
    if (this.mem.has(mk)) this.mem.delete(mk);
    this.mem.set(mk, value);
    if (this.mem.size > this.memLimit) {
      const first = this.mem.keys().next().value;
      if (first !== undefined) this.mem.delete(first);
    }
  }

  private async flush(): Promise<void> {
    if (this.flushing || this.dbFailed) return;
    this.flushing = true;
    try {
      const db = await this.open();
      if (!db) {
        this.writeQueue.length = 0;
        return;
      }
      while (this.writeQueue.length > 0) {
        const batch = this.writeQueue.splice(0, 50);
        await new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(STORE, 'readwrite');
            const store = tx.objectStore(STORE);
            for (const item of batch) store.put(item.value, item.key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch {
            resolve();
          }
        });
      }
    } finally {
      this.flushing = false;
    }
  }

  async idle(): Promise<void> {
    while (this.flushing || this.writeQueue.length > 0) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Approximate persisted entry count; best-effort. */
  async count(): Promise<number> {
    const db = await this.open();
    if (!db) return this.mem.size;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(this.mem.size);
      } catch {
        resolve(this.mem.size);
      }
    });
  }

  async clearAll(): Promise<void> {
    this.mem.clear();
    const db = await this.open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export const versionCache = new VersionCache();
