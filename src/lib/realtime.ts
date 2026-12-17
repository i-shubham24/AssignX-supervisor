import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { io, type Socket } from "socket.io-client";
import { env } from "./env";
import { getRestAccessToken } from "./rest-auth";
import { refreshRestSession } from "@/api/client";
import { mapRestSocketMessage } from "@/api/rest-adapter";
import { markRemovedInPages, upsertMessageInPages, type MessagePages } from "@/api/message-pages";

/**
 * Real-time client for NestJS `assignX-backend` Socket.IO `/chat` gateway.
 *
 * Matches `src/modules/chat/chat.gateway.ts`:
 * - Connects to `${env.socketOrigin}/chat` with JWT auth `{ token }` and credentials.
 * - Joins per-project staff rooms with `chat:join` `{ projectId }` and leaves with `chat:leave`.
 * - Listens to `message:new`, `message:updated`, `message:removed`, `moderation:held`,
 *   `moderation:resolved`, plus forward-compatible `queue:changed` and `project:updated`.
 */

interface ChatEventPayload {
  id?: string;
  projectId?: string;
  channel?: "client" | "internal";
  queue?: string;
}

let sharedSocket: Socket | null = null;
let subscriberCount = 0;
let attachedClient: QueryClient | null = null;
const joinedProjects = new Map<string, number>();

function socketUrl(): string {
  return env.socketOrigin ? `${env.socketOrigin}/chat` : "/chat";
}

/**
 * SP-22: upserts a full message payload into the open thread's paged cache, de-duplicated by
 * id, so a live message never reloads every older page. Returns false when the payload is not
 * a full message or the thread is not loaded, and the caller refetches instead.
 */
export function applyChatEvent(qc: QueryClient, event: "message:new" | "message:updated" | "message:removed", payload: unknown): boolean {
  const p = payload as ChatEventPayload | undefined;
  if (!p?.projectId || (p.channel !== "client" && p.channel !== "internal")) return false;
  const key = ["portal", "messages", p.projectId, p.channel] as const;
  if (!qc.getQueryData<MessagePages>(key)) return false;
  if (event === "message:removed") {
    if (!p.id) return false;
    qc.setQueryData<MessagePages>(key, (old) => markRemovedInPages(old, p.id!));
    return true;
  }
  const msg = mapRestSocketMessage(payload);
  if (!msg) return false;
  qc.setQueryData<MessagePages>(key, (old) => upsertMessageInPages(old, msg));
  return true;
}

function invalidateChatEvent(qc: QueryClient, payload: ChatEventPayload | undefined, includeHeld = false, messagesMerged = false): void {
  const projectId = payload?.projectId;
  const channel = payload?.channel;
  if (messagesMerged) {
    // The thread cache already holds the change; only the counts and queues refresh.
  } else if (projectId && channel) {
    void qc.invalidateQueries({ queryKey: ["portal", "messages", projectId, channel] });
  } else if (projectId) {
    void qc.invalidateQueries({ queryKey: ["portal", "messages", projectId] });
  } else {
    void qc.invalidateQueries({ queryKey: ["portal", "messages"] });
  }
  if (includeHeld) {
    void qc.invalidateQueries({ queryKey: ["portal", "held"] });
  }
  if (projectId) {
    void qc.invalidateQueries({ queryKey: ["portal", "project", projectId] });
  }
  void qc.invalidateQueries({ queryKey: ["portal", "projects"] });
}

function attachSocketListeners(socket: Socket): void {
  // The gateway emits `chat:error` 401 and drops the socket when the access token is bad or
  // expired. Socket.IO does not reconnect after a server-side drop, so refresh once and retry.
  let refreshing = false;
  socket.on("chat:error", (payload: { status?: number }) => {
    if (payload?.status !== 401 || refreshing) return;
    refreshing = true;
    void refreshRestSession()
      .then((ok) => {
        if (ok && sharedSocket === socket) socket.connect();
      })
      .finally(() => {
        refreshing = false;
      });
  });

  socket.on("connect", () => {
    for (const [projectId, count] of joinedProjects.entries()) {
      if (count > 0) socket.emit("chat:join", { projectId });
    }
  });

  for (const event of ["message:new", "message:updated", "message:removed"] as const) {
    socket.on(event, (payload: ChatEventPayload) => {
      if (!attachedClient) return;
      invalidateChatEvent(attachedClient, payload, false, applyChatEvent(attachedClient, event, payload));
    });
  }

  socket.on("moderation:held", (payload: ChatEventPayload) => {
    if (attachedClient) invalidateChatEvent(attachedClient, payload, true);
  });

  socket.on("moderation:resolved", (payload: ChatEventPayload) => {
    if (attachedClient) invalidateChatEvent(attachedClient, payload, true);
  });

  socket.on("queue:changed", (payload: ChatEventPayload) => {
    if (!attachedClient) return;
    void attachedClient.invalidateQueries({ queryKey: ["portal", "projects"] });
    if (payload?.projectId) {
      void attachedClient.invalidateQueries({ queryKey: ["portal", "project", payload.projectId] });
    }
    if (payload?.queue === "disbursement") {
      void attachedClient.invalidateQueries({ queryKey: ["portal", "disbursements"] });
    }
    void attachedClient.invalidateQueries({ queryKey: ["portal", "activity"] });
  });

  socket.on("project:updated", (payload: ChatEventPayload) => {
    if (!attachedClient) return;
    void attachedClient.invalidateQueries({ queryKey: ["portal", "projects"] });
    if (payload?.id) {
      void attachedClient.invalidateQueries({ queryKey: ["portal", "project", payload.id] });
      void attachedClient.invalidateQueries({ queryKey: ["portal", "history", payload.id] });
    }
  });
}

function retainSocket(qc: QueryClient): () => void {
  if (env.demoMode || env.configError || env.backendMode !== "rest") {
    return () => {};
  }
  const token = getRestAccessToken();
  if (!token) {
    return () => {};
  }

  attachedClient = qc;
  subscriberCount += 1;

  if (!sharedSocket) {
    sharedSocket = io(socketUrl(), {
      auth: (cb) => cb({ token: getRestAccessToken() ?? "" }),
      withCredentials: true,
      transports: ["websocket", "polling"],
      reconnectionAttempts: 5,
    });
    attachSocketListeners(sharedSocket);
  }

  return () => {
    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0) {
      disconnectPortalSocket();
    }
  };
}

export function disconnectPortalSocket(): void {
  joinedProjects.clear();
  if (sharedSocket) {
    sharedSocket.disconnect();
    sharedSocket = null;
  }
  attachedClient = null;
  subscriberCount = 0;
}

/**
 * Subscribe to real-time messages for an open project channel via Socket.IO `/chat`.
 */
export function useThreadRealtime(projectId: string | null) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!projectId || env.demoMode || env.configError) return;
    const release = retainSocket(queryClient);

    const prevCount = joinedProjects.get(projectId) ?? 0;
    joinedProjects.set(projectId, prevCount + 1);
    if (prevCount === 0 && sharedSocket?.connected) {
      sharedSocket.emit("chat:join", { projectId });
    }

    return () => {
      const nextCount = Math.max(0, (joinedProjects.get(projectId) ?? 1) - 1);
      if (nextCount === 0) {
        joinedProjects.delete(projectId);
        if (sharedSocket?.connected) {
          sharedSocket.emit("chat:leave", { projectId });
        }
      } else {
        joinedProjects.set(projectId, nextCount);
      }
      release();
    };
  }, [projectId, queryClient]);
}

/**
 * Stream moderation queue updates (`moderation:held` / `moderation:resolved`).
 */
export function useModerationRealtime() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (env.demoMode || env.configError) return;
    return retainSocket(queryClient);
  }, [queryClient]);
}

/**
 * Stream live project updates (status changes, doer assignments).
 */
export function useProjectRealtime(projectId: string | null) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!projectId || env.demoMode || env.configError) return;
    return retainSocket(queryClient);
  }, [projectId, queryClient]);
}

/**
 * Stream operator notification updates while signed in.
 */
export function useNotificationsRealtime(userId: string | null) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!userId || env.demoMode || env.configError) return;
    return retainSocket(queryClient);
  }, [userId, queryClient]);
}

/**
 * Stream disbursement and stalled queue updates for QQD.
 */
export function useDisbursementsRealtime() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (env.demoMode || env.configError) return;
    return retainSocket(queryClient);
  }, [queryClient]);
}
