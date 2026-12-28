import type { AiInsights, AlertItem, Analysis, AnalyticsSummary, ApiKeyItem, AuthResponse, Health, User, VideoItem, Zone } from './types';

// Same-origin in production (Vercel serves the API under /api on the same
// domain); localhost backend only for `vite dev`.
export const API_URL: string =
  (import.meta.env.VITE_API_URL as string | undefined) ??
  (import.meta.env.DEV ? 'http://localhost:8000' : '');
export const tokenStore = {
  get: () => localStorage.getItem('tv_token'),
  set: (t: string) => localStorage.setItem('tv_token', t),
  clear: () => localStorage.removeItem('tv_token'),
};
export const demoStore = {
  get: () => localStorage.getItem('tv_demo') === '1',
  set: (v: boolean) => v ? localStorage.setItem('tv_demo', '1') : localStorage.removeItem('tv_demo'),
};

/** Shown instead of any raw backend token error, everywhere. */
export const SESSION_EXPIRED_MESSAGE = 'Session expired, please sign in again.';
const SESSION_EXPIRED_KEY = 'tv_session_expired';
export const sessionExpiredStore = {
  set: (msg: string = SESSION_EXPIRED_MESSAGE) => { try { sessionStorage.setItem(SESSION_EXPIRED_KEY, msg); } catch { /* storage unavailable */ } },
  /** Read and clear, so the message shows once on the login page. */
  consume: (): string | null => {
    try {
      const v = sessionStorage.getItem(SESSION_EXPIRED_KEY);
      if (v) sessionStorage.removeItem(SESSION_EXPIRED_KEY);
      return v;
    } catch { return null; }
  },
  clear: () => { try { sessionStorage.removeItem(SESSION_EXPIRED_KEY); } catch { /* ignore */ } },
};

export class ApiError extends Error {
  code: string; status: number;
  constructor(message: string, code = 'error', status = 0) { super(message); this.code = code; this.status = status; }
}

const AUTH_PATHS = ['/api/v1/auth/login', '/api/v1/auth/register'];
const PUBLIC_PATHS = ['/', '/guest', '/login', '/register'];

/**
 * A 401 means the session is gone when the backend says so
 * (TOKEN_EXPIRED / TOKEN_INVALID) or when we sent a token and it was
 * rejected. A 401 from login/register itself is just bad credentials.
 */
export function isSessionExpired(status: number, code: string | undefined, hadToken: boolean, path: string): boolean {
  if (status !== 401) return false;
  if (AUTH_PATHS.some(p => path.startsWith(p))) return false;
  return code === 'TOKEN_EXPIRED' || code === 'TOKEN_INVALID' || hadToken;
}

/** Never bounce public pages (landing/guest/login) — just clear the token. */
export function shouldRedirectToLogin(pathname: string): boolean {
  return !PUBLIC_PATHS.includes(pathname);
}

/** Map raw backend errors to messages safe to show a user. */
export function friendlyMessage(status: number, code: string | undefined, raw: string | undefined): string {
  if (status === 401 && (code === 'TOKEN_EXPIRED' || code === 'TOKEN_INVALID' || /invalid or expired token/i.test(raw ?? ''))) {
    return SESSION_EXPIRED_MESSAGE;
  }
  if (status === 413) {
    return 'That video is too large for a direct upload. Try a smaller file, or use Guest Mode, which processes the video in your browser with no size limit.';
  }
  return raw ?? `Request failed (${status})`;
}

function handleSessionExpired(): void {
  tokenStore.clear();
  if (typeof window === 'undefined') return;
  // Demo Mode has no real session to expire; don't bounce demo users.
  if (demoStore.get()) return;
  if (!shouldRedirectToLogin(window.location.pathname)) return;
  sessionExpiredStore.set();
  window.location.assign('/login');
}

/** Normalize list responses: bare array, {items,total}, {data:[...]}, {results:[...]} */
export function asList<T>(raw: unknown): { items: T[]; total: number } {
  if (Array.isArray(raw)) return { items: raw as T[], total: raw.length };
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    for (const key of ['items', 'data', 'results', 'analyses', 'alerts', 'zones', 'videos', 'api_keys']) {
      if (Array.isArray(o[key])) {
        const items = o[key] as T[];
        return { items, total: typeof o.total === 'number' ? o.total : items.length };
      }
    }
  }
  return { items: [], total: 0 };
}

interface ErrorBody {
  error?: { code?: string; message?: string; missing_chunks?: unknown };
  code?: string; detail?: unknown; message?: string;
  missing_chunks?: unknown; missing?: unknown; missing_indexes?: unknown;
}

function errorFromBody(status: number, body: ErrorBody | null): ApiError {
  const detail = body?.detail;
  const detailObj = detail && typeof detail === 'object' && !Array.isArray(detail)
    ? detail as { code?: string; message?: string } : undefined;
  const code = body?.error?.code ?? body?.code ?? detailObj?.code ?? 'http_error';
  const raw = body?.error?.message ?? body?.message ?? detailObj?.message ??
    (typeof detail === 'string' ? detail : Array.isArray(detail) ? JSON.stringify(detail) : undefined);
  return new ApiError(friendlyMessage(status, code, raw), code, status);
}

async function parseError(res: Response): Promise<ApiError> {
  try { return errorFromBody(res.status, await res.json() as ErrorBody); }
  catch { return new ApiError(friendlyMessage(res.status, undefined, undefined), 'http_error', res.status); }
}

/** Throw (after session-expiry handling) if res is not ok; returns parsed JSON body. */
async function throwIfNotOk(res: Response, path: string, hadToken: boolean): Promise<unknown> {
  if (res.ok) {
    if (res.status === 204) return undefined;
    const text = await res.text();
    return text ? JSON.parse(text) as unknown : undefined;
  }
  const err = await parseError(res);
  if (isSessionExpired(res.status, err.code, hadToken, path)) {
    handleSessionExpired();
    throw new ApiError(SESSION_EXPIRED_MESSAGE, err.code, 401);
  }
  throw err;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = tokenStore.get();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let res: Response;
  try { res = await fetch(`${API_URL}${path}`, { ...init, headers }); }
  catch { throw new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}. Is it running?`, 'network_error', 0); }
  return await throwIfNotOk(res, path, Boolean(token)) as T;
}
const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

// ---- Chunked upload -------------------------------------------------------
// Vercel serverless functions cap request bodies (~4.5MB), so anything over
// 3.5MB goes init -> sequential raw chunks -> complete instead of one POST.
export const CHUNKED_UPLOAD_THRESHOLD_BYTES = Math.floor(3.5 * 1024 * 1024);
const DEFAULT_CHUNK_SIZE = 3 * 1024 * 1024;
const MAX_CHUNK_RETRIES = 3;

export function shouldUseChunkedUpload(sizeBytes: number): boolean {
  return sizeBytes > CHUNKED_UPLOAD_THRESHOLD_BYTES;
}

export interface ChunkPlan { index: number; start: number; end: number }
export function planChunks(sizeBytes: number, chunkSize: number): ChunkPlan[] {
  if (sizeBytes <= 0) return [];
  const size = chunkSize > 0 ? chunkSize : DEFAULT_CHUNK_SIZE;
  const chunks: ChunkPlan[] = [];
  for (let start = 0, index = 0; start < sizeBytes; start += size, index++) {
    chunks.push({ index, start, end: Math.min(start + size, sizeBytes) });
  }
  return chunks;
}

/** Extract missing-chunk indexes from a /complete error body, if reported. */
export function missingChunkIndexes(body: unknown): number[] {
  if (!body || typeof body !== 'object') return [];
  const o = body as Record<string, unknown>;
  const err = o.error && typeof o.error === 'object' ? o.error as Record<string, unknown> : {};
  for (const v of [o.missing_chunks, o.missing, o.missing_indexes, err.missing_chunks, err.missing]) {
    if (Array.isArray(v)) return v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0);
  }
  return [];
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function uploadChunk(uploadId: string, file: File, chunk: ChunkPlan): Promise<void> {
  const path = `/api/v1/videos/upload/${encodeURIComponent(uploadId)}/chunk?index=${chunk.index}`;
  let lastErr: ApiError | null = null;
  for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
    if (attempt > 0) await sleep(500 * attempt);
    const token = tokenStore.get();
    const headers = new Headers({ 'Content-Type': 'application/octet-stream' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let res: Response;
    try {
      res = await fetch(`${API_URL}${path}`, { method: 'POST', headers, body: file.slice(chunk.start, chunk.end) });
    } catch {
      lastErr = new ApiError(`Connection lost while uploading part ${chunk.index + 1}. Check your connection and try again.`, 'network_error', 0);
      continue;
    }
    if (res.ok) return;
    const err = await parseError(res);
    if (isSessionExpired(res.status, err.code, Boolean(token), path)) {
      handleSessionExpired();
      throw new ApiError(SESSION_EXPIRED_MESSAGE, err.code, 401);
    }
    lastErr = err;
    // Only transient failures are worth retrying.
    if (!(res.status >= 500 || res.status === 408 || res.status === 429)) break;
  }
  throw lastErr ?? new ApiError('Upload failed. Please try again.', 'upload_error', 0);
}

async function uploadVideoChunked(file: File, onProgress?: (pct: number) => void): Promise<VideoItem> {
  const init = await post<{ upload_id: string; chunk_size?: number }>('/api/v1/videos/upload/init', {
    filename: file.name, size: file.size, content_type: file.type || 'application/octet-stream',
  });
  if (!init?.upload_id) throw new ApiError('Could not start the upload. Please try again.', 'upload_error', 0);
  const chunks = planChunks(file.size, init.chunk_size ?? DEFAULT_CHUNK_SIZE);
  let uploaded = 0;
  for (const chunk of chunks) {
    await uploadChunk(init.upload_id, file, chunk);
    uploaded += chunk.end - chunk.start;
    // Hold at 99% until the server has assembled the file.
    onProgress?.(Math.min(99, Math.round((uploaded / file.size) * 100)));
  }
  const completePath = `/api/v1/videos/upload/${encodeURIComponent(init.upload_id)}/complete`;
  for (let round = 0; round < 3; round++) {
    const token = tokenStore.get();
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let res: Response;
    try { res = await fetch(`${API_URL}${completePath}`, { method: 'POST', headers }); }
    catch { throw new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}.`, 'network_error', 0); }
    if (res.ok) {
      onProgress?.(100);
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as VideoItem;
    }
    let body: ErrorBody | null;
    try { body = await res.json() as ErrorBody; } catch { body = null; }
    const err = errorFromBody(res.status, body);
    if (isSessionExpired(res.status, err.code, Boolean(token), completePath)) {
      handleSessionExpired();
      throw new ApiError(SESSION_EXPIRED_MESSAGE, err.code, 401);
    }
    const missing = missingChunkIndexes(body).filter(i => i < chunks.length);
    if (missing.length === 0 || round === 2) throw err;
    // Server is missing some parts (e.g. dropped in transit): resend just those.
    for (const i of missing) await uploadChunk(init.upload_id, file, chunks[i]);
  }
  throw new ApiError('Upload failed. Please try again.', 'upload_error', 0);
}

function uploadVideoSingle(file: File, onProgress?: (pct: number) => void): Promise<VideoItem> {
  // XHR for real upload progress; falls back gracefully.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}/api/v1/videos`);
    const token = tokenStore.get();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let body: unknown; try { body = JSON.parse(xhr.responseText); } catch { body = null; }
      if (xhr.status >= 200 && xhr.status < 300) { onProgress?.(100); resolve(body as VideoItem); }
      else {
        const err = errorFromBody(xhr.status, body as ErrorBody | null);
        if (isSessionExpired(xhr.status, err.code, Boolean(token), '/api/v1/videos')) {
          handleSessionExpired();
          reject(new ApiError(SESSION_EXPIRED_MESSAGE, err.code, 401));
        } else reject(err);
      }
    };
    xhr.onerror = () => reject(new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}.`, 'network_error', 0));
    const fd = new FormData(); fd.append('file', file); xhr.send(fd);
  });
}

export const api = {
  health: () => request<Health>('/health'),
  register: (email: string, password: string, name: string) =>
    post<AuthResponse>('/api/v1/auth/register', { email, password, name }),
  login: (email: string, password: string) =>
    post<AuthResponse>('/api/v1/auth/login', { email, password }),
  me: () => request<User>('/api/v1/auth/me'),

  uploadVideo: (file: File, onProgress?: (pct: number) => void): Promise<VideoItem> =>
    shouldUseChunkedUpload(file.size) ? uploadVideoChunked(file, onProgress) : uploadVideoSingle(file, onProgress),
  videoFromUrl: (url: string) => post<VideoItem>('/api/v1/videos/from-url', { url }),
  listVideos: async () => asList<VideoItem>(await request('/api/v1/videos')),
  deleteVideo: (id: string) => request<void>(`/api/v1/videos/${id}`, { method: 'DELETE' }),
  videoStreamUrl: (id: string) => `${API_URL}/api/v1/videos/${id}/stream?token=${encodeURIComponent(tokenStore.get() ?? '')}`,

  createAnalysis: (payload: Record<string, unknown>) => post<Analysis>('/api/v1/analyses', payload),
  listAnalyses: async (params: { limit?: number; offset?: number; status?: string } = {}) => {
    const q = new URLSearchParams();
    q.set('limit', String(params.limit ?? 50)); q.set('offset', String(params.offset ?? 0));
    if (params.status) q.set('status', params.status);
    return asList<Analysis>(await request(`/api/v1/analyses?${q}`));
  },
  getAnalysis: (id: string) => request<Analysis>(`/api/v1/analyses/${id}`),
  deleteAnalysis: (id: string) => request<void>(`/api/v1/analyses/${id}`, { method: 'DELETE' }),
  startAnalysis: (id: string) => post<Analysis>(`/api/v1/analyses/${id}/start`),
  cancelAnalysis: (id: string) => post<Analysis>(`/api/v1/analyses/${id}/cancel`),
  generateInsights: (id: string) => post<AiInsights>(`/api/v1/analyses/${id}/insights`),
  askAnalysis: (id: string, question: string) =>
    post<{ answer: string; source: string; model?: string | null }>(`/api/v1/analyses/${id}/ask`, { question }),
  detections: async (id: string) => asList<Record<string, unknown>>(await request(`/api/v1/analyses/${id}/detections`)),
  analysisAlerts: async (id: string) => asList<AlertItem>(await request(`/api/v1/analyses/${id}/alerts`)),
  metrics: (id: string) => request<Record<string, unknown>>(`/api/v1/analyses/${id}/metrics`),
  report: async (id: string, format: 'json' | 'csv' | 'pdf'): Promise<Blob> => {
    const headers = new Headers(); const token = tokenStore.get();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const path = `/api/v1/analyses/${id}/report?format=${format}`;
    let res: Response;
    try { res = await fetch(`${API_URL}${path}`, { headers }); }
    catch { throw new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}.`, 'network_error', 0); }
    if (!res.ok) {
      const err = await parseError(res);
      if (isSessionExpired(res.status, err.code, Boolean(token), path)) {
        handleSessionExpired();
        throw new ApiError(SESSION_EXPIRED_MESSAGE, err.code, 401);
      }
      throw err;
    }
    return res.blob();
  },

  listZones: async () => asList<Zone>(await request('/api/v1/zones')),
  createZone: (zone: Omit<Zone, 'id'>) => post<Zone>('/api/v1/zones', zone),
  deleteZone: (id: string) => request<void>(`/api/v1/zones/${id}`, { method: 'DELETE' }),

  listAlerts: async () => asList<AlertItem>(await request('/api/v1/alerts')),
  analyticsSummary: () => request<AnalyticsSummary>('/api/v1/analytics/summary'),

  listApiKeys: async () => asList<ApiKeyItem>(await request('/api/v1/api-keys')),
  createApiKey: (name: string) => post<ApiKeyItem>('/api/v1/api-keys', { name }),
  deleteApiKey: (id: string) => request<void>(`/api/v1/api-keys/${id}`, { method: 'DELETE' }),

  wsUrl: (analysisId: string) => {
    const base = (API_URL || window.location.origin).replace(/^http/, 'ws');
    return `${base}/ws/analyses/${analysisId}?token=${encodeURIComponent(tokenStore.get() ?? '')}`;
  },
};
