import type { AuthStep, Me, Workplace } from '@hms/contracts';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiClient } from '../api';
import { Access } from './access';

type Status = 'loading' | 'anonymous' | 'authenticated';

interface AuthState {
  status: Status;
  me: Me | null;
  workplaces: Workplace[];
  api: ApiClient;
  access: Access;
  /** Runs a login/MFA step; returns the step so the page can continue the flow. */
  applyStep: (step: AuthStep) => Promise<AuthStep>;
  selectWorkplace: (w: Pick<Workplace, 'kind' | 'tenantId'>) => Promise<void>;
  reload: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ api, children }: { api: ApiClient; children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [workplaces, setWorkplaces] = useState<Workplace[]>([]);

  const reload = useCallback(async () => {
    const [m, w] = await Promise.all([
      api.get<Me>('/api/v1/auth/me'),
      api.get<{ data: Workplace[] }>('/api/v1/auth/workplaces'),
    ]);
    setMe(m);
    setWorkplaces(w.data);
    setStatus('authenticated');
  }, [api]);

  useEffect(() => {
    api.onSessionEnded = () => {
      setMe(null);
      setStatus('anonymous');
    };
    // Restore a session from the refresh cookie after a page load.
    void api.refresh().then(async (ok) => {
      if (ok) await reload().catch(() => setStatus('anonymous'));
      else setStatus('anonymous');
    });
  }, [api, reload]);

  const applyStep = useCallback(
    async (step: AuthStep) => {
      if (step.status === 'authenticated') {
        api.setToken(step.accessToken);
        await reload();
      }
      return step;
    },
    [api, reload],
  );

  const selectWorkplace = useCallback(
    async (w: Pick<Workplace, 'kind' | 'tenantId'>) => {
      const res = await api.post<{ accessToken: string }>('/api/v1/auth/workplace', {
        kind: w.kind,
        ...(w.tenantId ? { tenantId: w.tenantId } : {}),
      });
      api.setToken(res.accessToken);
      await reload();
    },
    [api, reload],
  );

  const logout = useCallback(async () => {
    await api.logout();
    setMe(null);
    setWorkplaces([]);
    setStatus('anonymous');
  }, [api]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      me,
      workplaces,
      api,
      access: new Access(me),
      applyStep,
      selectWorkplace,
      reload,
      logout,
    }),
    [status, me, workplaces, api, applyStep, selectWorkplace, reload, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

export const useApi = () => useAuth().api;
export const useAccess = () => useAuth().access;
