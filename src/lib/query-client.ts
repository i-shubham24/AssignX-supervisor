import { QueryClient } from "@tanstack/react-query";
import { getErrorStatus, isNotConnected } from "./user-error";

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (isNotConnected(error)) return false;
  const status = getErrorStatus(error);
  if (status !== undefined) {
    // Never retry permanent 4xx errors; allow transient 408 timeout and 429 rate-limit backoff.
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      return false;
    }
  }
  if (error instanceof Error && error.message.startsWith("PORTAL:") && status === undefined) {
    return false;
  }
  return true;
}

export function queryRetryDelay(attemptIndex: number): number {
  return Math.min(1000 * 2 ** attemptIndex, 8000);
}

/**
 * Server state lives here and nowhere else. Zustand holds UI state only.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: shouldRetryQuery,
        retryDelay: queryRetryDelay,
        refetchOnWindowFocus: false,
      },
      mutations: { retry: 0 },
    },
  });
}
