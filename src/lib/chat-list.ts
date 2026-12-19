import type { Channel, Inbox } from "@/types/domain";

/** One project on the Chats page: both of its threads folded into a single row. */
export interface ChatRow {
  projectId: string;
  code: string;
  title: string | null;
  unreadClient: number;
  unreadInternal: number;
  unread: number;
  /** The newest message across both threads, or null when neither has one yet. */
  lastAt: string | null;
  lastPreview: string | null;
  lastSender: string | null;
  lastChannel: Channel | null;
}

export type ChatFilter = "all" | "unread";

/** Folds inbox threads into one row per project, newest activity first (no messages last). */
export function chatRows(inbox: Inbox | undefined): ChatRow[] {
  const byProject = new Map<string, ChatRow>();
  for (const t of inbox?.items ?? []) {
    const row = byProject.get(t.projectId) ?? {
      projectId: t.projectId,
      code: t.projectCode,
      title: t.title,
      unreadClient: 0,
      unreadInternal: 0,
      unread: 0,
      lastAt: null,
      lastPreview: null,
      lastSender: null,
      lastChannel: null,
    };
    if (t.channel === "client") row.unreadClient += t.unreadCount;
    else row.unreadInternal += t.unreadCount;
    row.unread += t.unreadCount;
    if (t.lastAt && (!row.lastAt || t.lastAt > row.lastAt)) {
      row.lastAt = t.lastAt;
      row.lastPreview = t.lastPreview;
      row.lastSender = t.lastSender;
      row.lastChannel = t.channel;
    }
    byProject.set(t.projectId, row);
  }
  return [...byProject.values()].sort((a, b) => {
    if (a.lastAt === b.lastAt) return a.code.localeCompare(b.code);
    if (!a.lastAt) return 1;
    if (!b.lastAt) return -1;
    return b.lastAt.localeCompare(a.lastAt);
  });
}

/** Search by project code, title or the last message, then optionally keep only unread rows. */
export function filterChatRows(rows: ChatRow[], query: string, filter: ChatFilter): ChatRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (filter === "all" || r.unread > 0) &&
      (!q || r.code.toLowerCase().includes(q) || (r.title ?? "").toLowerCase().includes(q) || (r.lastPreview ?? "").toLowerCase().includes(q)),
  );
}
