import { createContext, useContext } from "react";
import type { Operator, Segment } from "@/types/domain";

export interface SessionValue {
  operator: Operator | null;
  segment: Segment | null;
  loading: boolean;
  needsMfa: boolean;
  signIn: (segment: Segment) => void;
  refreshSession: () => Promise<void>;
  verifyStepUp: (code: string) => Promise<boolean>;
  signOut: () => void;
}

export const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

/** For screens behind RequireSession: the operator is guaranteed. */
export function useMe(): Operator & { segment: Segment } {
  const { operator } = useSession();
  if (!operator) throw new Error("useMe used outside a signed-in route");
  return operator;
}
