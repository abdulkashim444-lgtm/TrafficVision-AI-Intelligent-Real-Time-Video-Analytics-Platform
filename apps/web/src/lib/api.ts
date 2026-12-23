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

export class ApiError extends Error {
  code: string; status: number;
  constructor(message: string, code = 'error', status = 0) { super(message); this.code = code; this.status = status; }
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

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = await res.json() as { error?: { code?: string; message?: string }; detail?: unknown; message?: string };
    const msg = body.error?.message ?? body.message ??
      (typeof body.detail === 'string' ? body.detail : Array.isArray(body.detail) ? JSON.stringify(body.detail) : undefined);
    return new ApiError(msg ?? `Request failed (${res.status})`, body.error?.code ?? 'http_error', res.status);
  } catch { return new ApiError(`Request failed (${res.status})`, 'http_error', res.status); }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = tokenStore.get();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let res: Response;
  try { res = await fetch(`${API_URL}${path}`, { ...init, headers }); }
  catch { throw new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}. Is it running?`, 'network_error', 0); }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  health: () => request<Health>('/health'),
  register: (email: string, password: string, name: string) =>
    post<AuthResponse>('/api/v1/auth/register', { email, password, name }),
  login: (email: string, password: string) =>
    post<AuthResponse>('/api/v1/auth/login', { email, password }),
  me: () => request<User>('/api/v1/auth/me'),

  uploadVideo: async (file: File, onProgress?: (pct: number) => void): Promise<VideoItem> => {
    // XHR for real upload progress; falls back gracefully.
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_URL}/api/v1/videos`);
      const token = tokenStore.get();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => {
        let body: unknown; try { body = JSON.parse(xhr.responseText); } catch { body = null; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as VideoItem);
        else {
          const b = body as { error?: { message?: string; code?: string } } | null;
          reject(new ApiError(b?.error?.message ?? `Upload failed (${xhr.status})`, b?.error?.code ?? 'upload_error', xhr.status));
        }
      };
      xhr.onerror = () => reject(new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}.`, 'network_error', 0));
      const fd = new FormData(); fd.append('file', file); xhr.send(fd);
    });
  },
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
    let res: Response;
    try { res = await fetch(`${API_URL}/api/v1/analyses/${id}/report?format=${format}`, { headers }); }
    catch { throw new ApiError(`Cannot reach the TrafficVision backend at ${API_URL}.`, 'network_error', 0); }
    if (!res.ok) throw await parseError(res);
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
