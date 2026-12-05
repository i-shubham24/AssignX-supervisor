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
import { portalError } from "@/lib/user-error";
import type {
  Attachment,
  Channel,
  HeldItem,
  HeldReason,
  Message,
  MessageState,
  PortalNotification,
  ProjectStatus,
  SenderRole,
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
  heldReason?: HeldReason;
  attachments?: NestAttachment[];
  createdAt: string;
  moderation?: {
    heldReason?: HeldReason | null;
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

function mapProjectStatus(raw?: string): ProjectStatus {
  const s = (raw ?? "in_progress").trim().toLowerCase();
  if (s === "awaiting_quote" || s === "awaiting_payment" || s === "in_progress" || s === "in_review" || s === "delivered" || s === "completed" || s === "cancelled") {
    return s;
  }
  if (s === "under_review") return "in_review";
  if (s === "revision_requested") return "in_progress";
  return "in_progress";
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
    discipline: null,
    body: m.body,
    state: mapMessageState(m.status),
    held_reason: m.heldReason ?? m.moderation?.heldReason ?? null,
    screen_note: m.moderation?.screeningNote ?? null,
    moderated_by: m.moderation?.moderatedBy?.name ?? m.moderation?.moderatedBy?.id ?? null,
    moderated_at: m.moderation?.moderatedAt ?? null,
    created_at: m.createdAt,
    attachments: (m.attachments ?? []).map(mapAttachment),
  };
}

const noopDemo = () => undefined as never;

export async function fetchRestMessages(projectId: string, channel: Channel): Promise<Message[]> {
  const path =
    channel === "internal"
      ? `/api/projects/${encodeURIComponent(projectId)}/internal-messages`
      : `/api/projects/${encodeURIComponent(projectId)}/messages`;
  const res = await call<NestMessagesResponse>(GET(path), noopDemo);
  return (res.messages ?? []).map(mapNestMessage);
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

export async function sendRestMessage(
  projectId: string,
  channel: Channel,
  bodyText: string,
  attachments: Array<string | File> = [],
): Promise<Message> {
  const files = attachments.filter((a): a is File => typeof a !== "string");
  const attachmentIds = await Promise.all(files.map((file) => uploadRestChatAttachment(projectId, file)));

  const path =
    channel === "internal"
      ? `/api/projects/${encodeURIComponent(projectId)}/internal-messages`
      : `/api/projects/${encodeURIComponent(projectId)}/messages`;

  const created = await call<NestMessage>(POST(path), noopDemo, {
    body: {
      body: bodyText,
      clientMessageId: newIdempotencyKey("msg"),
      ...(attachmentIds.length ? { attachmentIds } : {}),
    },
  });
  return mapNestMessage(created);
}

export async function fetchRestHeld(): Promise<HeldItem[]> {
  const res = await call<NestHeldResponse>(GET("/api/portal/messages/held"), noopDemo);
  return (res.items ?? []).map((item) => ({
    message: mapNestMessage(item.message),
    project: {
      id: item.project.id,
      code: item.project.projectCode ?? item.project.code ?? item.project.id,
      title: item.project.title ?? "Project",
      category: normalizeCategorySlug(item.project.category),
      status: mapProjectStatus(item.project.status),
    },
    context: [],
  }));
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

export async function moderateRestMessagesBulk(
  messageIds: string[],
  decision: "approve" | "remove",
): Promise<{ count: number }> {
  const settled = await Promise.allSettled(messageIds.map((id) => moderateRestMessage(id, decision)));
  const count = settled.filter((r) => r.status === "fulfilled").length;
  if (count === 0 && messageIds.length > 0) {
    throw portalError("Could not update the selected messages. Try again.");
  }
  return { count };
}

export async function fetchRestNotifications(): Promise<PortalNotification[]> {
  const res = await call<NestNotificationsResponse>(GET("/api/notifications"), noopDemo);
  return (res.notifications ?? []).map((n) => ({
    id: n.id,
    title: n.title ?? "Notification",
    body: n.message ?? n.projectTitle ?? "",
    href: n.actionRoute ?? null,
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
