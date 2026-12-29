// App configuration persisted in localStorage.

export interface AppConfig {
  baseUrl: string;
  token: string;
  model: string;
  lineNumbers: boolean;
  /** 0..100 */
  prefetch: number;
  /** 1..16 */
  concurrency: number;
}

export const DEFAULT_CONFIG: AppConfig = {
  baseUrl: 'http://127.0.0.1:9941/v1',
  token: '',
  model: '',
  lineNumbers: false,
  prefetch: 50,
  concurrency: 2,
};

const KEY = 'semanticZoom.config.v1';

export function loadConfig(): AppConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw);
    return normalizeConfig({ ...DEFAULT_CONFIG, ...parsed });
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function normalizeConfig(c: AppConfig): AppConfig {
  return {
    baseUrl: String(c.baseUrl ?? '').trim(),
    token: String(c.token ?? ''),
    model: String(c.model ?? '').trim(),
    lineNumbers: Boolean(c.lineNumbers),
    prefetch: Math.max(0, Math.min(100, Math.round(Number(c.prefetch) || 0))),
    concurrency: Math.max(1, Math.min(16, Math.round(Number(c.concurrency) || 2))),
  };
}

export function saveConfig(c: AppConfig): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(normalizeConfig(c)));
  } catch {
    /* storage unavailable — keep in memory */
  }
}

/** Known local llama-server ports started by scripts/start-llama.sh. */
export const LOCAL_BACKENDS: Array<{ id: string; label: string; port: number }> = [
  { id: 'dgpu', label: 'dGPU', port: 9941 },
  { id: 'cpu', label: 'CPU', port: 9942 },
  { id: 'npu', label: 'NPU', port: 9943 },
  { id: 'igpu', label: 'iGPU', port: 9944 },
];

export function localBackendOf(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl);
    if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return null;
    const profile = LOCAL_BACKENDS.find((b) => b.port === Number(u.port));
    return profile ? profile.id : null;
  } catch {
    return null;
  }
}
