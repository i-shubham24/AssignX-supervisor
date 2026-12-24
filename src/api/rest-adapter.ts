/**
 * NestJS `assignX-backend` wire adapter for implemented backend modules (`chat`,
 * `moderation`, `notifications`).
 *
 * `src/types/domain.ts` uses snake_case PRD field names while NestJS controllers return
 * camelCase DTOs (`ChatController`, `NotificationsController`). This module translates
 * cleanly at the boundary so screens stay unchanged across Demo and Live modes.
 */
import {
  buildPortalHeaders,
  call,
  GET,
  newIdempotencyKey,
  PATCH,
  POST,
  refreshRestSession,
  requestTimeoutSignal,
  resolvePortalUrl,
  UPLOAD_REQUEST_TIMEOUT_MS,
} from "./client";
import { normalizeCategorySlug } from "@/lib/rest-auth";
import { PROJECT_STATUSES } from "@/lib/config";
import { isNotConnected, portalError } from "@/lib/user-error";
import { CHAT_PAGE_SIZE } from "./message-pages";
import { blankProject } from "./contract";
import type {
  Attachment,
  CategorySlug,
  Channel,
  BulkModerationResult,
  HeldItem,
  HeldReason,
  HeldStats,
  Inbox,
  Message,
  MessagePage,
  MessageState,
  PortalNotification,
  Project,
  ProjectDoer,
  ProjectStatus,
  SenderRole,
  ServerBlockReason,
} from "@/types/domain";

interface NestAttachment {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  downloadPath?: string;
}

interface NestMessage {
  id: string;
  projectId: string;
  channel: Channel;
  kind?: "message" | "system";
  sender: {
    role: SenderRole;
    label: string | null;
    isOwn?: boolean;
    doerCode?: string;
    userId?: string;
    name?: string | null;
  };
  body: string;
  status: "sending" | "sent" | "in_review" | "blocked" | "held" | "removed";
  heldReason?: string;
  attachments?: NestAttachment[];
  createdAt: string;
  moderation?: {
    heldReason?: string | null;
    screeningNote?: string | null;
    moderatedAt?: string | null;
    moderatedBy?: { id: string; name?: string | null; role?: string } | null;
  };
}

interface NestHeldResponse {
  total?: number;
  items?: Array<{
    project: {
      id: string;
      projectCode?: string;
      code?: string;
      title?: string;
      category?: string;
      status?: string;
    };
    waitingMinutes?: number;
    message: NestMessage;
  }>;
}

interface NestMessagesResponse {
  channel?: Channel;
  messages?: NestMessage[];
  hasMore?: boolean;
  nextCursor?: string | null;
}

/** `GET /projects/:id/chat` (ChatService.getChatMeta). */
interface NestChatMeta {
  projectId: string;
  projectCode: string;
  title: string;
  status: string;
  readOnly: boolean;
  canModerate: boolean;
  channels: {
    client: { canRead: boolean; canSend: boolean; blockedReason?: ServerBlockReason | null };
    internal: { canRead: boolean; canSend: boolean; blockedReason?: ServerBlockReason | null };
  };
  participants: Array<{ role: string; label: string | null; isYou?: boolean; doerCode?: string | null; userId?: string; name?: string | null }>;
}

interface NestNotificationsResponse {
  notifications?: Array<{
    id: string;
    category?: string;
    title?: string;
    message?: string;
    projectTitle?: string | null;
    actionRoute?: string | null;
    isRead?: boolean;
    createdAt: string;
  }>;
}

function mapMessageState(status: NestMessage["status"]): MessageState {
  if (status === "removed") return "removed";
  if (status === "held" || status === "in_review" || status === "blocked" || status === "sending") return "held";
  return "delivered";
}

/**
 * Maps backend `ProjectStatus` values into the 7 PRD 17.4 statuses.
 * Unknown statuses or internal client drafts throw instead of silently guessing (SP-02, SP-16).
 */
export function mapProjectStatus(raw?: string): ProjectStatus {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "under_review") return "awaiting_quote";
  if (s === "revision_requested") return "in_progress";
  if (s === "draft") {
    throw portalError("Draft tasks are not shown in the portal.");
  }
  if ((PROJECT_STATUSES as readonly string[]).includes(s)) {
    return s as ProjectStatus;
  }
  throw portalError(`Unexpected project status from server: ${raw || "(empty)"}`);
}

const HELD_REASONS: readonly HeldReason[] = ["contact_details", "identity_reveal", "screening_unavailable"];

/** Backend `HeldReason`, lowercased by the serializer. Unknown values show as a plain hold. */
export function mapHeldReason(raw: unknown): HeldReason | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return (HELD_REASONS as readonly string[]).includes(v) ? (v as HeldReason) : null;
}

function mapAttachment(a: NestAttachment): Attachment {
  return {
    id: a.id,
    kind: "chat",
    filename: a.fileName,
    mime_type: a.fileType,
    size_bytes: a.fileSize,
    uploaded_by_role: "coordinator",
    scan_status: "clean",
    client_visible: true,
    download_url: a.downloadPath ?? null,
    created_at: new Date().toISOString(),
  };
}

function mapNestMessage(m: NestMessage): Message {
  const senderLabel =
    m.sender.name ??
    (m.sender.doerCode ? m.sender.doerCode : undefined) ??
    m.sender.label ??
    (m.sender.role === "system" ? "System" : m.sender.role);

  return {
    id: m.id,
    project_id: m.projectId,
    channel: m.channel,
    sender_role: m.sender.role,
    sender_label: senderLabel,
    sender_id: m.sender.userId ?? null,
    ...(typeof m.sender.isOwn === "boolean" ? { is_own: m.sender.isOwn } : {}),
    discipline: m.sender.role === "expert" ? categoryFromExpertLabel(m.sender.label) : null,
    body: m.body,
    state: mapMessageState(m.status),
    held_reason: mapHeldReason(m.heldReason ?? m.moderation?.heldReason ?? null),
    screen_note: m.moderation?.screeningNote ?? null,
    moderated_by: m.moderation?.moderatedBy?.name ?? m.moderation?.moderatedBy?.id ?? null,
    moderated_at: m.moderation?.moderatedAt ?? null,
    created_at: m.createdAt,
    attachments: (m.attachments ?? []).map(mapAttachment),
  };
}

const noopDemo = () => undefined as never;

/**
 * One page of chat history (PRD 13.6, SP-22). The first call sends no `before` and gets the
 * newest `limit` messages; each older page sends the previous page's `nextCursor`.
 */
export async function fetchRestMessagePage(
  projectId: string,
  channel: Channel,
  before?: string | null,
  limit = CHAT_PAGE_SIZE,
  opts: { markRead?: boolean } = {},
): Promise<MessagePage> {
  const path =
    channel === "internal"
      ? `/api/projects/${encodeURIComponent(projectId)}/internal-messages`
      : `/api/projects/${encodeURIComponent(projectId)}/messages`;
  // ListMessagesQueryDto: limit 1..100, before must be a message id (UUID).
  const safeLimit = Math.min(Math.max(1, Math.trunc(limit) || CHAT_PAGE_SIZE), HISTORY_MAX_PAGE_SIZE);
  const query = `?limit=${safeLimit}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
  const res = await call<NestMessagesResponse>(GET(path + query), noopDemo);
  const messages = (res.messages ?? []).map(mapNestMessage);
  const hasMore = Boolean(res.hasMore && res.nextCursor);
  // CH-004: the newest page is on screen, so move the private read marker forward.
  if (opts.markRead && !before) {
    const newest = messages[messages.length - 1];
    if (newest) void markRestThreadRead(newest.project_id || projectId, channel, newest.id).catch(() => undefined);
  }
  return { messages, hasMore, nextCursor: hasMore ? (res.nextCursor ?? null) : null };
}

/** Backend `HISTORY_MAX_PAGE_SIZE` (chat.constants.ts): history and held queue pages cap at 100. */
export const HISTORY_MAX_PAGE_SIZE = 100;
/** Backend `BULK_MODERATE_MAX` (chat.constants.ts): one bulk moderation call takes at most 50 ids. */
export const BULK_MODERATE_MAX = 50;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `POST /projects/:id/chat/read` (CH-004, MarkReadDto `{ channel, lastReadMessageId }`, 204).
 * Read markers are private to the reader; nobody else sees a receipt.
 */
const lastMarkedRead = new Map<string, string>();

export async function markRestThreadRead(projectId: string, channel: Channel, lastReadMessageId: string): Promise<void> {
  if (!UUID_RE.test(lastReadMessageId)) return;
  // A refetch of an unchanged thread sends nothing (the backend answers every call with a
  // `chat:read` event, which would refresh the queues again).
  const key = `${projectId}:${channel}`;
  if (lastMarkedRead.get(key) === lastReadMessageId) return;
  lastMarkedRead.set(key, lastReadMessageId);
  try {
    await call<void>(POST(`/api/projects/${encodeURIComponent(projectId)}/chat/read`), noopDemo, {
      body: { channel, lastReadMessageId },
    });
  } catch (err) {
    lastMarkedRead.delete(key);
    throw err;
  }
}

/** One row of `GET /chat/inbox` (chat-inbox.service.ts InboxItem). */
export interface NestInboxItem {
  projectId: string;
  projectCode: string;
  title: string | null;
  category: string;
  status: string;
  channel: Channel;
  last: { id: string; kind: "message" | "system"; senderLabel: string | null; isOwn: boolean; preview: string; createdAt: string } | null;
  unreadCount: number;
  updatedAt: string;
}

export async function fetchRestInboxItems(): Promise<NestInboxItem[]> {
  const res = await call<{ items?: NestInboxItem[]; totalUnread?: number }>(GET("/api/chat/inbox"), noopDemo);
  return Array.isArray(res?.items) ? res.items : [];
}

/** Unread counts per project from the inbox rows (client and internal threads). */
export function inboxUnread(items: NestInboxItem[]): Map<string, { client: number; internal: number }> {
  const out = new Map<string, { client: number; internal: number }>();
  for (const it of items) {
    if (!it?.projectId) continue;
    const row = out.get(it.projectId) ?? { client: 0, internal: 0 };
    const n = typeof it.unreadCount === "number" && it.unreadCount > 0 ? it.unreadCount : 0;
    if (it.channel === "internal") row.internal += n;
    else row.client += n;
    out.set(it.projectId, row);
  }
  return out;
}

/**
 * Builds chat-only projects from the inbox while the project queues (PRT-001) are not on the
 * backend. The inbox scope is the backend's: a supervisor's assigned projects (both threads),
 * QQD's pre-payment projects (client thread), nothing for Support. Rows with a status the
 * portal does not show (drafts, unknown) are skipped.
 */
export function mapInboxProjects(items: NestInboxItem[], opts: { supervisorId?: string | null } = {}): Project[] {
  const unread = inboxUnread(items);
  const byId = new Map<string, Project>();
  for (const it of items) {
    if (!it?.projectId || byId.has(it.projectId)) continue;
    let status: ProjectStatus;
    try {
      status = mapProjectStatus(it.status);
    } catch {
      continue;
    }
    const counts = unread.get(it.projectId) ?? { client: 0, internal: 0 };
    const updated = it.updatedAt || new Date().toISOString();
    const sameProject = items.filter((x) => x.projectId === it.projectId);
    byId.set(
      it.projectId,
      blankProject(it.projectId, {
        code: it.projectCode || it.projectId,
        title: it.title || "Project",
        category: normalizeCategorySlug(it.category),
        status,
        supervisor_id: opts.supervisorId ?? null,
        created_at: updated,
        updated_at: sameProject.map((x) => x.updatedAt).filter(Boolean).sort().at(-1) ?? updated,
        unread_client: counts.client,
        unread_internal: counts.internal,
      }),
    );
  }
  return [...byId.values()];
}

/** The newest `limit` messages only, for the held queue's context lines. */
export async function fetchRestMessages(projectId: string, channel: Channel, before?: string | null, limit = 100): Promise<Message[]> {
  return (await fetchRestMessagePage(projectId, channel, before, limit)).messages;
}

/**
 * Maps a Socket.IO chat payload. `message:new` and `message:updated` carry the serialized
 * message (chat.service publishVisible / publishHeld / publishModeration); anything that
 * does not look like one returns null and the caller refetches instead.
 */
export function mapRestSocketMessage(payload: unknown): Message | null {
  const p = payload as Partial<NestMessage> | null;
  if (!p || typeof p !== "object") return null;
  if (typeof p.id !== "string" || typeof p.projectId !== "string" || typeof p.createdAt !== "string") return null;
  if (p.channel !== "client" && p.channel !== "internal") return null;
  if (!p.sender || typeof p.sender !== "object" || typeof p.body !== "string") return null;
  try {
    return mapNestMessage(p as NestMessage);
  } catch {
    return null;
  }
}

/** Backend discipline words (chat.constants CATEGORY_DISCIPLINE) to PRD categories. */
const DISCIPLINE_TO_CATEGORY: Record<string, CategorySlug> = {
  development: "it",
  design: "design",
  media: "creative",
  automation: "ai",
  marketing: "marketing",
  writing: "writing",
  research: "research",
};

function categoryFromExpertLabel(label: string | null | undefined): CategorySlug {
  const word = (label ?? "").replace(/\s*expert$/i, "").trim().toLowerCase();
  return DISCIPLINE_TO_CATEGORY[word] ?? "other";
}

/**
 * Until the backend has `GET /portal/projects/:id`, build the smallest honest project from
 * the chat endpoint so staff can still open a project's chats (for example from the held
 * queue). Everything the chat endpoint does not know is left empty and the screen hides it.
 */
export async function fetchRestChatProject(projectId: string): Promise<Project> {
  const meta = await call<NestChatMeta>(GET(`/api/projects/${encodeURIComponent(projectId)}/chat`), noopDemo);
  const status = mapProjectStatus(meta.status);
  const experts = meta.participants.filter((x) => x.role === "expert");
  const category = experts.length ? categoryFromExpertLabel(experts[0]!.label) : "other";
  const now = new Date().toISOString();
  const doers: ProjectDoer[] = experts.map((x, i) => ({
    id: `${meta.projectId}-expert-${i}`,
    project_id: meta.projectId,
    doer_id: x.userId ?? `expert-${i}`,
    doer_code: x.doerCode ?? x.label ?? "Expert",
    discipline: categoryFromExpertLabel(x.label),
    payout_amount_inr: 0,
    scope_note: null,
    working_link: null,
    offered_at: now,
    offer_expires_at: now,
    accepted_at: null,
    status: "accepted",
    decline_reason: null,
    liability_decision: null,
    partial_payout_inr: null,
    payout_status: "queued",
    required_module_id: null,
    workspace_identity: null,
  }));
  return {
    id: meta.projectId,
    code: meta.projectCode,
    client: { id: "", display_name: "Client", segment: "individual", country: "", currency: "INR", projects_count: 0 },
    category,
    title: meta.title,
    description: "",
    category_answers: [],
    urgency: "standard",
    deadline_utc: null,
    status,
    quote_amount: null,
    quote_currency: "INR",
    quote_amount_inr: null,
    quote_note: null,
    delivery_duration_hours: null,
    quote_expires_at: null,
    quote_sent_at: null,
    credits_applied_inr: 0,
    expected_doer_cost_inr: null,
    margin_inr: null,
    qqd_id: null,
    supervisor_id: null,
    supervisor_assigned_at: null,
    progress_percent: null,
    progress_label: null,
    progress_updated_at: null,
    flag_count: 0,
    revision_count: 0,
    qc_bounce_count: 0,
    last_bounce_reason: null,
    client_revision_reason: null,
    paid_at: null,
    delivered_at: null,
    approved_at: null,
    payout_released_at: null,
    cancelled_at: null,
    cancellation_reason: null,
    created_at: now,
    updated_at: now,
    doers,
    failed_offer_count: 0,
    in_open_pool: false,
    self_assigned: false,
    qc: null,
    delivery_note: null,
    attachments: [],
    flags: [],
    unread_client: 0,
    unread_internal: 0,
    held_count: 0,
    chat_only: true,
    chat_can_send: {
      client: !meta.readOnly && meta.channels.client.canSend,
      internal: !meta.readOnly && meta.channels.internal.canSend,
    },
    chat_blocked_reason: {
      client: meta.channels.client.blockedReason ?? null,
      internal: meta.channels.internal.blockedReason ?? null,
    },
  };
}

async function uploadRestChatAttachment(projectId: string, file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);

  const path = `/api/projects/${encodeURIComponent(projectId)}/chat/attachments`;
  const send = () =>
    fetch(resolvePortalUrl(path), {
      method: "POST",
      headers: buildPortalHeaders(undefined, true, "POST"),
      credentials: "include",
      signal: requestTimeoutSignal(UPLOAD_REQUEST_TIMEOUT_MS),
      body: form,
    });

  let res = await send();
  if (res.status === 401 && (await refreshRestSession())) {
    res = await send();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw portalError(err?.message || `Attachment upload failed (${res.status})`, res.status);
  }
  const created = (await res.json()) as { id: string };
  return created.id;
}

/**
 * Sends one message. Pass the same `clientMessageId` on every retry of the same message:
 * the backend then returns the original instead of a duplicate. Strings in `attachments`
 * are ids already uploaded; files are uploaded first.
 */
export async function sendRestMessage(
  projectId: string,
  channel: Channel,
  bodyText: string,
  attachments: Array<string | File> = [],
  clientMessageId: string = newIdempotencyKey("msg"),
): Promise<Message> {
  const files = attachments.filter((a): a is File => typeof a !== "string");
  const uploaded = await Promise.all(files.map((file) => uploadRestChatAttachment(projectId, file)));
  const attachmentIds = [...attachments.filter((a): a is string => typeof a === "string"), ...uploaded];

  const path =
    channel === "internal"
      ? `/api/projects/${encodeURIComponent(projectId)}/internal-messages`
      : `/api/projects/${encodeURIComponent(projectId)}/messages`;

  const created = await call<NestMessage>(POST(path), noopDemo, {
    body: {
      body: bodyText,
      clientMessageId,
      ...(attachmentIds.length ? { attachmentIds } : {}),
    },
  });
  return mapNestMessage(created);
}

/** One raw row of `GET /portal/messages/held` (chat.service.ts getHeldQueue). */
export type NestHeldItem = NonNullable<NestHeldResponse["items"]>[number];

/**
 * Maps one held row. Status is optional: the backend selects only id, projectCode, title
 * and category for the project, so a missing status is "unknown", never an error (SP-17).
 * Returns null for a row that cannot be shown, so one bad row never breaks the queue.
 */
export function mapRestHeldItem(item: NestHeldItem): HeldItem | null {
  try {
    if (!item?.project?.id || !item.message?.id) return null;
    let status: ProjectStatus | null = null;
    if (item.project.status) {
      try {
        status = mapProjectStatus(item.project.status);
      } catch {
        status = null;
      }
    }
    return {
      message: mapNestMessage(item.message),
      project: {
        id: item.project.id,
        code: item.project.projectCode ?? item.project.code ?? item.project.id,
        title: item.project.title ?? "Project",
        category: normalizeCategorySlug(item.project.category),
        status,
      },
      context: [],
      ...(typeof item.waitingMinutes === "number" ? { waiting_minutes: item.waitingMinutes } : {}),
    };
  } catch {
    return null;
  }
}

export async function fetchRestHeld(): Promise<HeldItem[]> {
  const res = await call<NestHeldResponse>(GET(`/api/portal/messages/held?limit=${HISTORY_MAX_PAGE_SIZE}`), noopDemo);
  const baseItems: HeldItem[] = [];
  let skipped = 0;
  for (const raw of res.items ?? []) {
    const mapped = mapRestHeldItem(raw);
    if (mapped) baseItems.push(mapped);
    else skipped += 1;
  }
  if (skipped && import.meta.env.DEV) console.warn(`[portal] skipped ${skipped} held row(s) that could not be read`);

  // PRD 13.4: fetch the prior 5 channel messages per project thread so moderators see context.
  const threadCache = new Map<string, Promise<Message[]>>();
  const loadThread = (projectId: string, channel: Channel) => {
    const key = `${projectId}:${channel}`;
    let pending = threadCache.get(key);
    if (!pending) {
      pending = fetchRestMessages(projectId, channel).catch(() => []);
      threadCache.set(key, pending);
    }
    return pending;
  };

  return Promise.all(
    baseItems.map(async (item) => {
      const thread = await loadThread(item.project.id, item.message.channel);
      const context = thread
        .filter((m) => m.id !== item.message.id && m.state !== "removed" && m.created_at < item.message.created_at)
        .slice(-5);
      return { ...item, context };
    }),
  );
}

export async function moderateRestMessage(messageId: string, decision: "approve" | "remove"): Promise<void> {
  await call<NestMessage>(
    POST(`/api/portal/messages/${encodeURIComponent(messageId)}/moderate`),
    noopDemo,
    {
      body: { action: decision },
    },
  );
}

interface NestBulkResponse {
  results?: Array<{ id: string; ok: boolean; error?: { status?: number; message?: string } }>;
}

/** Maps `{ results }` (one per id, in order) to a count and the per-id failures. */
export function mapBulkResult(res: NestBulkResponse): BulkModerationResult {
  const results = res.results ?? [];
  return {
    count: results.filter((r) => r.ok).length,
    failed: results
      .filter((r) => !r.ok)
      .map((r) => ({
        id: r.id,
        message: r.error?.status === 409 ? "Already handled by someone else." : r.error?.message || "Could not update this message.",
      })),
  };
}

/**
 * CH-003 bulk route `{ action, ids }`, at most 50 ids per call. Each id is moderated and audited
 * on its own and one failure never stops the rest. Ids that are not UUIDs can never be held
 * messages (`ParseUUIDPipe`) and are dropped before sending.
 */
export async function moderateRestMessagesBulk(
  messageIds: string[],
  decision: "approve" | "remove",
): Promise<BulkModerationResult> {
  const ids = [...new Set(messageIds)].filter((id) => UUID_RE.test(id));
  if (!ids.length) {
    if (messageIds.length) throw portalError("Could not update the selected messages. Try again.");
    return { count: 0, failed: [] };
  }
  const total: BulkModerationResult = { count: 0, failed: [] };
  for (let i = 0; i < ids.length; i += BULK_MODERATE_MAX) {
    const chunk = ids.slice(i, i + BULK_MODERATE_MAX);
    try {
      const res = await call<NestBulkResponse>(POST("/api/portal/messages/moderate"), noopDemo, {
        body: { action: decision, ids: chunk },
      });
      const part = mapBulkResult(res);
      total.count += part.count;
      total.failed.push(...part.failed);
    } catch (err) {
      // An older backend without the bulk route: fall back to one call per message.
      if (!isNotConnected(err)) {
        if (total.count === 0 && i === 0) throw err;
        continue;
      }
      const settled = await Promise.allSettled(chunk.map((id) => moderateRestMessage(id, decision)));
      settled.forEach((r, idx) => {
        if (r.status === "fulfilled") {
          total.count += 1;
        } else {
          total.failed.push({ id: chunk[idx]!, message: "Could not update this message." });
        }
      });
    }
  }
  if (total.count === 0 && messageIds.length > 0) {
    throw portalError(total.failed[0]?.message ?? "Could not update the selected messages. Try again.");
  }
  return total;
}

/** `GET /portal/messages/held/stats`. */
export async function fetchRestHeldStats(): Promise<HeldStats> {
  const res = await call<Partial<HeldStats>>(GET("/api/portal/messages/held/stats"), noopDemo);
  return {
    count: res.count ?? 0,
    oldestAgeSeconds: res.oldestAgeSeconds ?? null,
    overdueCount: res.overdueCount ?? 0,
    byReason: {
      contact_details: res.byReason?.contact_details ?? 0,
      identity_reveal: res.byReason?.identity_reveal ?? 0,
      screening_unavailable: res.byReason?.screening_unavailable ?? 0,
    },
  };
}

/**
 * Notification deep links are written for each recipient's own app. Only links that exist in
 * this portal are kept; anything else (for example a client-app route) opens nothing.
 */
export function portalNotificationHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (v === "/moderation") return v;
  const m = /^\/projects\/([A-Za-z0-9_-]{1,64})\/?$/.exec(v);
  return m ? `/projects/${m[1]}` : null;
}

export async function fetchRestNotifications(): Promise<PortalNotification[]> {
  const res = await call<NestNotificationsResponse>(GET("/api/notifications"), noopDemo);
  return (res.notifications ?? []).map((n) => ({
    id: n.id,
    title: n.title ?? "Notification",
    body: n.message ?? n.projectTitle ?? "",
    href: portalNotificationHref(n.actionRoute),
    tone: n.category === "approvals" || n.category === "payments" ? "warning" : "info",
    created_at: n.createdAt,
    read_at: n.isRead ? n.createdAt : null,
  }));
}

export async function markRestNotificationRead(id: string | "all"): Promise<void> {
  const path =
    id === "all"
      ? "/api/notifications/read-all"
      : `/api/notifications/${encodeURIComponent(id)}/read`;
  await call<unknown>(PATCH(path), noopDemo);
}

interface NestInboxResponse {
  items?: Array<{
    projectId: string;
    projectCode: string;
    title: string | null;
    channel: Channel;
    last: { preview: string; createdAt: string; senderLabel?: string | null; isOwn?: boolean } | null;
    unreadCount: number;
  }>;
  totalUnread?: number;
}

/** Maps `GET /chat/inbox`. */
export function mapInbox(res: NestInboxResponse): Inbox {
  const items = (res.items ?? []).map((i) => ({
    projectId: i.projectId,
    projectCode: i.projectCode,
    title: i.title,
    channel: i.channel,
    unreadCount: i.unreadCount ?? 0,
    lastPreview: i.last?.preview ?? null,
    lastAt: i.last?.createdAt ?? null,
    lastSender: i.last ? (i.last.isOwn ? "You" : (i.last.senderLabel ?? null)) : null,
  }));
  return { items, totalUnread: res.totalUnread ?? items.reduce((n, i) => n + i.unreadCount, 0) };
}

export async function fetchRestInbox(): Promise<Inbox> {
  return mapInbox(await call<NestInboxResponse>(GET("/api/chat/inbox"), noopDemo));
}
