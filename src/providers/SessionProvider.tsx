import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Operator, Segment } from "@/types/domain";
import { loadDemoSeed } from "@/demo/load";
import { env } from "@/lib/env";
import { configureCategories } from "@/lib/config";
import {
  clearRestTokens,
  extractRestUser,
  getRestAccessToken,
  getRestRefreshToken,
  operatorFromRestUser,
} from "@/lib/rest-auth";
import { buildPortalHeaders, refreshRestSession, resolvePortalUrl } from "@/api/client";
import { disconnectPortalSocket } from "@/lib/realtime";
import { useQueryClient } from "@tanstack/react-query";
import { SessionContext } from "./session";

/**
 * Who is signed in, and which segment they hold.
 *
 * Live mode (`VITE_DEMO_MODE=false`): connects to NestJS `assignX-backend` via JWT/cookie
 * session hydration (`/api/portal/me` falling back to `/api/auth/me`) and refresh.
 * Demo mode: the sign-in screen picks a segment stored in sessionStorage.
 */

const STORAGE_KEY = "assignx.portal.demo-session";

function readStored(): Segment | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw === "qqd" || raw === "supervisor" || raw === "support" ? raw : null;
  } catch {
    return null;
  }
}

async function fetchRestMe(token: string | null): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const portalRes = await fetch(resolvePortalUrl("/api/portal/me"), { headers, credentials: "include" }).catch(() => null);
  if (portalRes && portalRes.ok) return portalRes;
  return fetch(resolvePortalUrl("/api/auth/me"), { headers, credentials: "include" });
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [demoSegment, setDemoSegment] = useState<Segment | null>(() => (env.demoMode ? readStored() : null));
  const [demoOperators, setDemoOperators] = useState<Operator[]>([]);
  const [demoIdentity, setDemoIdentity] = useState<Record<Segment, string> | null>(null);
  const [liveState, setLiveState] = useState<{ operator: Operator | null; segment: Segment | null; loading: boolean }>({
    operator: null,
    segment: null,
    loading: !env.demoMode && !env.configError,
  });

  const queryClient = useQueryClient();

  useEffect(() => {
    if (!__PORTAL_DEMO__) return;
    let active = true;
    void loadDemoSeed().then((seed) => {
      if (!active) return;
      setDemoOperators(seed.operators);
      setDemoIdentity(seed.DEMO_IDENTITY);
    });
    return () => {
      active = false;
    };
  }, []);

  const hydrateLive = useCallback(async () => {
    if (env.demoMode || env.configError) return;
    try {
      const token = getRestAccessToken();
      let res = await fetchRestMe(token);
      if (res.status === 401 && (await refreshRestSession())) {
        res = await fetchRestMe(getRestAccessToken());
      }
      if (!res.ok) {
        if (res.status === 401) clearRestTokens();
        setLiveState({ operator: null, segment: null, loading: false });
        return;
      }
      const rawPayload = (await res.json()) as unknown;
      const user = extractRestUser(rawPayload);
      const liveOp = user ? operatorFromRestUser(user) : null;
      if (!liveOp) {
        setLiveState({ operator: null, segment: null, loading: false });
        return;
      }
      setLiveState({ operator: liveOp, segment: liveOp.segment, loading: false });
    } catch {
      setLiveState({ operator: null, segment: null, loading: false });
    }
  }, []);

  useEffect(() => {
    if (env.demoMode || env.configError) return;
    void hydrateLive();
    // Hydrate PRD category catalogue from AdminX config when available (SP-22).
    void fetch(resolvePortalUrl("/api/config/categories"), {
      headers: { Accept: "application/json" },
      credentials: "include",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { categories?: Array<{ slug: string; label?: string; short?: string; expert?: string }> } | null) => {
        if (data?.categories && Array.isArray(data.categories)) {
          configureCategories(
            data.categories as Array<{ slug: Parameters<typeof configureCategories>[0][number]["slug"]; label?: string; short?: string; expert?: string }>,
          );
        }
      })
      .catch(() => undefined);
  }, [hydrateLive]);

  const operator = useMemo(() => {
    if (!env.demoMode) return liveState.operator;
    if (!demoSegment || !demoIdentity) return null;
    return demoOperators.find((o) => o.id === demoIdentity[demoSegment]) ?? null;
  }, [demoSegment, demoOperators, demoIdentity, liveState.operator]);

  const segment = env.demoMode ? demoSegment : liveState.segment;

  // Role-scoped theming: the primary hue follows the segment.
  useLayoutEffect(() => {
    document.documentElement.dataset.segment = segment ?? "supervisor";
  }, [segment]);

  const signIn = useCallback(
    (next: Segment) => {
      // A new identity never reads the previous one's cached data.
      queryClient.clear();
      try {
        sessionStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Private mode: the session lasts until reload.
      }
      setDemoSegment(next);
    },
    [queryClient],
  );

  const signOut = useCallback(() => {
    queryClient.clear();
    disconnectPortalSocket();
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    if (env.demoMode) {
      setDemoSegment(null);
      return;
    }
    const refreshToken = getRestRefreshToken();
    const headers = buildPortalHeaders(undefined, false, "POST");
    clearRestTokens();
    setLiveState({ operator: null, segment: null, loading: false });
    void fetch(resolvePortalUrl("/api/auth/logout"), {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify(refreshToken ? { refreshToken } : {}),
    }).catch(() => undefined);
  }, [queryClient]);

  const verifyStepUp = useCallback(async (code: string): Promise<boolean> => {
    const clean = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(clean)) return false;
    if (env.demoMode) return clean === "123456";
    try {
      const res = await fetch(resolvePortalUrl("/api/auth/2fa/step-up"), {
        method: "POST",
        headers: buildPortalHeaders(undefined, false, "POST"),
        credentials: "include",
        body: JSON.stringify({ code: clean }),
      });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => ({}))) as { verified?: boolean };
      return Boolean(data.verified);
    } catch {
      return false;
    }
  }, []);

  const value = useMemo(
    () => ({
      operator,
      segment,
      loading: env.demoMode ? false : liveState.loading,
      needsMfa: false,
      signIn,
      refreshSession: hydrateLive,
      verifyStepUp,
      signOut,
    }),
    [operator, segment, liveState.loading, signIn, hydrateLive, verifyStepUp, signOut],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
