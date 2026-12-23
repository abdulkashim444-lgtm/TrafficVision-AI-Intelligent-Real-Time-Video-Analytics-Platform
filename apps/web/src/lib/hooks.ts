import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { useAuth } from './auth';
import { DEMO_ALERTS, DEMO_ANALYSES, demoAnalytics } from './demo';
import type { AlertItem, Analysis, AnalyticsSummary } from './types';

interface AsyncState<T> { data: T | null; loading: boolean; error: string | null; reload: () => void }

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce(n => n + 1), []);
  useEffect(() => {
    let alive = true; setLoading(true); setError(null);
    fn().then(d => { if (alive) setData(d); })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : 'Request failed'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  return { data, loading, error, reload };
}

export function useAnalyses(status?: string) {
  const { demo } = useAuth();
  return useAsync<Analysis[]>(async () => {
    if (demo) return status ? DEMO_ANALYSES.filter(a => a.status === status) : DEMO_ANALYSES;
    return (await api.listAnalyses({ status, limit: 100 })).items;
  }, [demo, status]);
}
export function useAlerts() {
  const { demo } = useAuth();
  return useAsync<AlertItem[]>(async () => demo ? DEMO_ALERTS : (await api.listAlerts()).items, [demo]);
}
export function useAnalytics() {
  const { demo } = useAuth();
  return useAsync<AnalyticsSummary>(async () => demo ? demoAnalytics() : api.analyticsSummary(), [demo]);
}
export { useAsync };
