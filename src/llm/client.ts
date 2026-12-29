// OpenAI-compatible API client (no telemetry, no proxies).

export interface LlmConfig {
  baseUrl: string;
  token: string;
  model: string;
}

export interface LlmError {
  kind: 'unreachable' | 'cors' | 'auth' | 'http' | 'timeout' | 'aborted' | 'model' | 'invalid';
  message: string;
  status?: number;
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/**
 * Normalize a base URL to the ".../v1" API root:
 * - strips trailing slashes
 * - strips a pasted /chat/completions suffix
 * - appends /v1 only when the path has no version segment yet
 */
export function apiRoot(baseUrl: string): string {
  let u = baseUrl.trim().replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '');
  if (!/\/v\d+$/i.test(u)) u += '/v1';
  return u;
}

function authHeaders(token: string): Record<string, string> {
  const h: Record<string, string> = {};
  if (token.trim()) h['Authorization'] = `Bearer ${token.trim()}`;
  return h;
}

async function classifyFetchError(e: unknown, timeoutMs: number, externalSignal?: AbortSignal): Promise<LlmError> {
  if (externalSignal?.aborted) return { kind: 'aborted', message: 'Request cancelled' };
  if (e instanceof DOMException && e.name === 'TimeoutError') {
    return { kind: 'timeout', message: `Request timed out after ${Math.round(timeoutMs / 1000)}s` };
  }
  if (e instanceof TypeError) {
    return { kind: 'unreachable', message: 'API unreachable or blocked by CORS / mixed content' };
  }
  return { kind: 'unreachable', message: e instanceof Error ? e.message : String(e) };
}

export async function listModels(config: LlmConfig, timeoutMs = 8000): Promise<{ ok: true; models: string[] } | { ok: false; error: LlmError }> {
  const url = `${apiRoot(config.baseUrl)}/models`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: authHeaders(config.token),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: { kind: 'auth', message: `Invalid API token (${res.status})`, status: res.status } };
    }
    if (!res.ok) {
      return { ok: false, error: { kind: 'http', message: `GET /models failed (${res.status})`, status: res.status } };
    }
    const data = await res.json();
    const models: string[] = Array.isArray(data?.data)
      ? data.data.map((m: { id?: string }) => String(m.id ?? '')).filter(Boolean)
      : [];
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: await classifyFetchError(e, timeoutMs) };
  }
}

export interface ChatOptions {
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Optional GBNF grammar (llama.cpp endpoints only). */
  grammar?: string;
  temperature?: number;
}

export async function chatComplete(
  config: LlmConfig,
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<{ ok: true; content: string } | { ok: false; error: LlmError }> {
  const timeoutMs = opts.timeoutMs ?? 30000;
  if (!config.model) return { ok: false, error: { kind: 'model', message: 'No model selected' } };
  const url = `${apiRoot(config.baseUrl)}/chat/completions`;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(config.token) },
      signal,
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: opts.temperature ?? 0,
        top_p: 1,
        max_tokens: opts.maxTokens ?? 512,
        stream: false,
        chat_template_kwargs: { enable_thinking: false },
        ...(opts.grammar ? { grammar: opts.grammar } : {}),
      }),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: { kind: 'auth', message: `Invalid API token (${res.status})`, status: res.status } };
    }
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json();
        detail = body?.error?.message ?? body?.error ?? '';
      } catch {
        /* ignore */
      }
      return { ok: false, error: { kind: 'http', message: `POST /chat/completions failed (${res.status})${detail ? ': ' + String(detail).slice(0, 160) : ''}`, status: res.status } };
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return { ok: false, error: { kind: 'invalid', message: 'Unexpected response format (missing message content)' } };
    }
    return { ok: true, content };
  } catch (e) {
    return { ok: false, error: await classifyFetchError(e, timeoutMs, opts.signal) };
  }
}
