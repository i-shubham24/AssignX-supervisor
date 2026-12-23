import { infiniteQueryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as api from "./portal";
import { CHAT_PAGE_SIZE, nextOlderCursor } from "./message-pages";
import type { Channel, Inbox, Segment } from "@/types/domain";
import { isNotConnected, toUserError } from "@/lib/user-error";
import { useSession } from "@/providers/session";
import { env } from "@/lib/env";

/** Every query key lives under one root so a mutation can refresh the whole portal. */
export const keys = {
  root: ["portal"] as const,
  operators: ["portal", "operators"] as const,
  projects: (actor: string) => ["portal", "projects", actor] as const,
  project: (id: string, actor: string) => ["portal", "project", id, actor] as const,
  messages: (id: string, channel: Channel) => ["portal", "messages", id, channel] as const,
  held: ["portal", "held"] as const,
  /** Under "held" so anything that refreshes the queue refreshes the counts. */
  heldStats: ["portal", "held", "stats"] as const,
  inbox: ["portal", "inbox"] as const,
  doers: ["portal", "doers"] as const,
  doer: (id: string) => ["portal", "doer", id] as const,
  doerProjects: (id: string, actor: string) => ["portal", "doer-projects", id, actor] as const,
  tickets: ["portal", "tickets"] as const,
  ticket: (id: string) => ["portal", "ticket", id] as const,
  verification: ["portal", "verification"] as const,
  refunds: ["portal", "refunds"] as const,
  training: ["portal", "training"] as const,
  rateBands: ["portal", "rate-bands"] as const,
  ledger: ["portal", "ledger"] as const,
  audit: ["portal", "audit"] as const,
  activity: ["portal", "activity"] as const,
  notifications: (segment: Segment) => ["portal", "notifications", segment] as const,
  disbursements: ["portal", "disbursements"] as const,
  payoutAttention: ["portal", "payout-attention"] as const,
};

// Queues stay fresh via realtime broadcasts in live mode, with a periodic safety net.
/** Poll, but stop once the backend says the route does not exist yet. */
const pollEvery = (ms: number) => ({
  refetchInterval: (query: { state: { error: unknown } }) => (isNotConnected(query.state.error) ? false : ms),
});
const LIVE = pollEvery(env.demoMode ? 30_000 : 60_000);
const FAST_LIVE = pollEvery(env.demoMode ? 15_000 : 45_000);

export const useOperators = () => useQuery({ queryKey: keys.operators, queryFn: api.fetchOperators });
/** Projects are scoped to the signed-in operator, and so is their cache key. */
const useActor = () => useSession().operator?.id ?? "anonymous";
export const useProjects = () => {
  const actor = useActor();
  const segment = useSession().segment;
  return useQuery({ queryKey: keys.projects(actor), queryFn: () => api.fetchProjects(actor, segment), ...LIVE });
};
export const useProject = (id: string) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.project(id, actor), queryFn: () => api.fetchProject(id, actor), ...LIVE, retry: false });
};
/**
 * SP-22 chat history: newest 50 first, `fetchNextPage` loads the next older 50 with the
 * backend's `nextCursor`. Realtime events upsert into this cache (src/lib/realtime.ts).
 */
export const messagePagesOptions = (id: string, channel: Channel) =>
  infiniteQueryOptions({
    queryKey: keys.messages(id, channel),
    queryFn: ({ pageParam }) => api.fetchMessagePage(id, channel, pageParam, CHAT_PAGE_SIZE),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => nextOlderCursor(last),
  });
export const useMessagePages = (id: string, channel: Channel) => useInfiniteQuery({ ...messagePagesOptions(id, channel), ...FAST_LIVE });
export const useHeld = () => useQuery({ queryKey: keys.held, queryFn: api.fetchHeld, ...FAST_LIVE });
export const useInbox = () => {
  const actor = useActor();
  return useQuery({ queryKey: keys.inbox, queryFn: () => api.fetchInbox(actor), ...LIVE });
};
/** Unread messages in one project, or one of its threads. */
export function unreadIn(inbox: Inbox | undefined, projectId: string, channel?: Channel): number {
  return (inbox?.items ?? []).filter((i) => i.projectId === projectId && (!channel || i.channel === channel)).reduce((n, i) => n + i.unreadCount, 0);
}
export const useHeldStats = () => useQuery({ queryKey: keys.heldStats, queryFn: api.fetchHeldStats, ...FAST_LIVE });
export const useDoers = () => useQuery({ queryKey: keys.doers, queryFn: api.fetchDoers });
export const useProjectHistory = (id: string) => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "history", id, actor], queryFn: () => api.fetchProjectHistory(id, actor) });
};
export const usePreferences = () => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "prefs", actor], queryFn: () => api.fetchPreferences(actor) });
};
export const useDoer = (id: string) => useQuery({ queryKey: keys.doer(id), queryFn: () => api.fetchDoer(id) });
export const useDoerProjects = (id: string) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.doerProjects(id, actor), queryFn: () => api.fetchDoerProjects(id, actor) });
};
type Opts = { enabled?: boolean };
export const useTickets = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.tickets, queryFn: () => api.fetchTickets(actor), ...LIVE, enabled: o.enabled ?? true });
};
export const useTicket = (id: string) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.ticket(id), queryFn: () => api.fetchTicket(id, actor) });
};
export const useVerification = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.verification, queryFn: () => api.fetchVerification(actor), enabled: o.enabled ?? true });
};
export const useRefunds = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.refunds, queryFn: () => api.fetchRefunds(actor), enabled: o.enabled ?? true });
};
export const useTraining = () => useQuery({ queryKey: keys.training, queryFn: api.fetchTraining });
export const useTrainingModule = (id: string) => useQuery({ queryKey: ["portal", "training", id], queryFn: () => api.fetchTrainingModule(id) });
export const useApplications = (o: { enabled?: boolean } = {}) =>
  useQuery({ queryKey: ["portal", "applications"], queryFn: api.fetchApplications, enabled: o.enabled ?? true });
export const useWorkspaceLogins = () => useQuery({ queryKey: ["portal", "workspace-logins"], queryFn: api.fetchWorkspaceLogins });
export const useRateBands = () => useQuery({ queryKey: keys.rateBands, queryFn: api.fetchRateBands, staleTime: 10 * 60_000 });
export const useLedger = (projectId?: string) => {
  const actor = useActor();
  return useQuery({ queryKey: [...keys.ledger, projectId ?? "all"], queryFn: () => api.fetchLedger(actor, projectId) });
};
export const useAuditLog = () => {
  const actor = useActor();
  return useQuery({ queryKey: keys.audit, queryFn: () => api.fetchAuditLog(actor) });
};
export const useQcTemplate = (projectId: string) =>
  useQuery({ queryKey: ["portal", "qc-template", projectId], queryFn: () => api.fetchQcTemplate(projectId), enabled: !env.demoMode, retry: false });
export const useActivity = () => useQuery({ queryKey: keys.activity, queryFn: api.fetchActivity, ...LIVE });
export const useNotifications = (segment: Segment) =>
  useQuery({ queryKey: keys.notifications(segment), queryFn: () => api.fetchNotifications(segment), ...LIVE });
export const useDisbursements = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.disbursements, queryFn: () => api.fetchDisbursements(actor), enabled: o.enabled ?? true });
};
export const usePayoutAttention = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: keys.payoutAttention, queryFn: () => api.fetchPayoutAttention(actor), enabled: o.enabled ?? true });
};

export const useQuality = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "quality", actor], queryFn: () => api.fetchQuality(actor), enabled: o.enabled ?? true });
};
export const useRecheck = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "recheck", actor], queryFn: () => api.fetchRecheck(actor), ...LIVE, enabled: o.enabled ?? true });
};
export const useEscalations = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "escalations", actor], queryFn: () => api.fetchEscalations(actor), ...FAST_LIVE, enabled: o.enabled ?? true });
};
export const useLanguageFlags = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "language-flags", actor], queryFn: () => api.fetchLanguageFlags(actor), ...LIVE, enabled: o.enabled ?? true });
};
export const useResumeReviews = (o: Opts = {}) => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "resume-reviews", actor], queryFn: () => api.fetchResumeReviews(actor), ...LIVE, enabled: o.enabled ?? true });
};
export const useMyTraining = () => {
  const actor = useActor();
  return useQuery({ queryKey: ["portal", "my-training", actor], queryFn: () => api.fetchMyTraining(actor) });
};

/**
 * A portal action: runs the call, toasts the outcome, refreshes every portal query.
 * Errors pass through toUserError so database detail never reaches the screen.
 */
export function useAction<TVars, TResult = unknown>(
  fn: (vars: TVars) => Promise<TResult>,
  opts: { success?: string | ((result: TResult, vars: TVars) => string); fallback?: string; onSuccess?: (result: TResult, vars: TVars) => void } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result, vars) => {
      const msg = typeof opts.success === "function" ? opts.success(result, vars) : opts.success;
      if (msg) toast.success(msg);
      opts.onSuccess?.(result, vars);
      void qc.invalidateQueries({ queryKey: keys.root });
    },
    onError: (error) => {
      toast.error(toUserError(error, opts.fallback ?? "That did not go through. Try again."));
    },
  });
}

/** A stable empty list, so `data ?? EMPTY` does not defeat useMemo dependencies. */
export const EMPTY: never[] = [];
