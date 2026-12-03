// Shared HTTP helper. All adapters route through here so the optional CORS
// proxy in Settings applies uniformly. Live quiz APIs frequently omit CORS
// headers for third-party origins: the proxy is the escape hatch.

let proxyBase = '';

export function setProxyBase(url: string): void {
  proxyBase = url.trim().replace(/\/+$/, '');
}

export function getProxyBase(): string {
  return proxyBase;
}

export { withProxy };

function withProxy(url: string): string {
  if (!proxyBase) return url;
  // Supports both "prefix/" and "?url=" proxy styles.
  if (proxyBase.includes('{url}')) return proxyBase.replace('{url}', encodeURIComponent(url));
  return `${proxyBase}/${url}`;
}

/**
 * Route a WebSocket through the same `{url}` proxy when one is configured.
 * The relay must perform the 101 upgrade; prefix-style proxies cannot express
 * a WebSocket target, so they are left untouched.
 */
export function withWsProxy(url: string): string {
  if (!proxyBase || !proxyBase.includes('{url}')) return url;
  const httpUrl = url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  return proxyBase.replace('{url}', encodeURIComponent(httpUrl));
}

const DEFAULT_TIMEOUT = 12_000;

async function request(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(withProxy(url), {
      ...init,
      signal: controller.signal,
      credentials: 'include',
      mode: 'cors',
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function getJson<T = unknown>(
  url: string,
  headers?: Record<string, string>,
  timeoutMs?: number,
): Promise<T> {
  const res = await request(url, { method: 'GET', headers }, timeoutMs);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export async function getText(
  url: string,
  headers?: Record<string, string>,
  timeoutMs?: number,
): Promise<string> {
  const res = await request(url, { method: 'GET', headers }, timeoutMs);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.text();
}

export async function sendJson<T = unknown>(
  url: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
  headers?: Record<string, string>,
  timeoutMs?: number,
): Promise<T> {
  const res = await request(
    url,
    {
      method,
      headers: { 'content-type': 'application/json', ...(headers ?? {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    timeoutMs,
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 120)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Send an application/x-www-form-urlencoded body. Nearpod's student API uses
 * this content type (plus custom client headers) for its session endpoints.
 */
export async function sendForm<T = unknown>(
  url: string,
  method: 'POST' | 'PUT',
  fields: Record<string, string>,
  headers?: Record<string, string>,
  timeoutMs?: number,
): Promise<T> {
  const res = await request(
    url,
    {
      method,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(headers ?? {}),
      },
      body: new URLSearchParams(fields).toString(),
    },
    timeoutMs,
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 120)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/** Send a multipart/form-data body (Nearpod's datasync/lead endpoint). */
export async function sendFormData<T = unknown>(
  url: string,
  fields: Record<string, string>,
  headers?: Record<string, string>,
  timeoutMs?: number,
): Promise<T> {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  // Never let a session header override the multipart boundary.
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() !== 'content-type') safe[k] = v;
  }
  const res = await request(url, { method: 'POST', headers: safe, body }, timeoutMs);
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${url} -> ${res.status} ${text.slice(0, 120)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export async function sendRaw(
  url: string,
  method: string,
  body: string,
  headers?: Record<string, string>,
  timeoutMs = 6000,
): Promise<number> {
  try {
    const res = await request(
      url,
      { method, headers: { 'content-type': 'application/json', ...(headers ?? {}) }, body },
      timeoutMs,
    );
    return res.status;
  } catch {
    return 0;
  }
}

export function randomId(len = 12): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < len; i += 1) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/** Extract the first array found at one of the candidate paths (dot notation). */
export function dig<T = unknown>(obj: unknown, path: string): T | undefined {
  let cur: any = obj;
  for (const part of path.split('.')) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur as T;
}

export function firstArray(obj: unknown, paths: string[]): any[] {
  for (const p of paths) {
    const v = dig<any[]>(obj, p);
    if (Array.isArray(v)) return v;
  }
  return [];
}
