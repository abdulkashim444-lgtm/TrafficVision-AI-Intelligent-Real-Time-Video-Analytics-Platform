import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, demoStore, tokenStore } from './api';
import type { User } from './types';

interface AuthState {
  user: User | null; demo: boolean; ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  enterDemo: () => void; logout: () => void;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [demo, setDemo] = useState(demoStore.get());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const token = tokenStore.get();
    if (!token) { setReady(true); return; }
    api.me().then(u => { setUser(u); demoStore.set(false); setDemo(false); })
      .catch(() => { tokenStore.clear(); })
      .finally(() => setReady(true));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    tokenStore.set(res.access_token); demoStore.set(false); setDemo(false); setUser(res.user);
  }, []);
  const register = useCallback(async (email: string, password: string, name: string) => {
    const res = await api.register(email, password, name);
    tokenStore.set(res.access_token); demoStore.set(false); setDemo(false); setUser(res.user);
  }, []);
  const enterDemo = useCallback(() => { demoStore.set(true); setDemo(true); }, []);
  const logout = useCallback(() => { tokenStore.clear(); demoStore.set(false); setUser(null); setDemo(false); }, []);

  return <Ctx.Provider value={{ user, demo, ready, login, register, enterDemo, logout }}>{children}</Ctx.Provider>;
}
export function useAuth(): AuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
export interface Prefs { defaultModel: string; confidence: number; faceBlur: boolean; inferenceFps: number }
export const prefsStore = {
  get(): Prefs {
    try {
      const raw = JSON.parse(localStorage.getItem('tv_prefs') ?? '{}') as Partial<Prefs>;
      return { defaultModel: raw.defaultModel ?? 'opencv-motion', confidence: raw.confidence ?? 0.5, faceBlur: raw.faceBlur ?? true, inferenceFps: raw.inferenceFps ?? 10 };
    } catch { return { defaultModel: 'opencv-motion', confidence: 0.5, faceBlur: true, inferenceFps: 10 }; }
  },
  set(p: Prefs) { localStorage.setItem('tv_prefs', JSON.stringify(p)); },
};
