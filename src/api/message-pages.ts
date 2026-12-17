/**
 * Chat history paging (PRD 13.6, SP-22). History loads newest first in pages of 50 and
 * older pages load on upward scroll with `before` set to the backend's `nextCursor`.
 *
 * The cache holds a TanStack infinite query: `pages[0]` is the newest page and each later
 * page is older. Inside a page messages run oldest first, as the backend returns them.
 * Realtime messages upsert into this cache by id, so a message never shows twice.
 */
import type { InfiniteData } from "@tanstack/react-query";
import type { Message, MessagePage } from "@/types/domain";

export const CHAT_PAGE_SIZE = 50;

export type MessagePages = InfiniteData<MessagePage, unknown>;

/** The `before` value for the next older page, or undefined when there is none. */
export function nextOlderCursor(last: MessagePage | undefined): string | undefined {
  return last?.hasMore && last.nextCursor ? last.nextCursor : undefined;
}

/** Every loaded message, oldest first, one row per id (the newest copy of a message wins). */
export function flattenMessagePages(data: MessagePages | undefined): Message[] {
  if (!data) return [];
  const byId = new Map<string, Message>();
  for (let i = data.pages.length - 1; i >= 0; i--) {
    for (const m of data.pages[i]!.messages) byId.set(m.id, m);
  }
  return [...byId.values()];
}

const byTime = (a: Message, b: Message) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

/**
 * Upserts one realtime message. A message already loaded (on any page) is replaced in
 * place, for example a held message that was approved. A new one joins the newest page in
 * time order. Returns the same object when nothing is loaded yet.
 */
export function upsertMessageInPages(data: MessagePages | undefined, msg: Message): MessagePages | undefined {
  if (!data || data.pages.length === 0) return data;
  let found = false;
  const pages = data.pages.map((page) => {
    if (!page.messages.some((m) => m.id === msg.id)) return page;
    found = true;
    return { ...page, messages: page.messages.map((m) => (m.id === msg.id ? msg : m)) };
  });
  if (!found) {
    const first = pages[0]!;
    pages[0] = { ...first, messages: [...first.messages, msg].sort(byTime) };
  }
  return { ...data, pages };
}

/**
 * `message:removed`. Staff keep removed messages on screen with their reason (FR-CH-012),
 * so the row is marked removed instead of dropped.
 */
export function markRemovedInPages(data: MessagePages | undefined, id: string, at: string = new Date().toISOString()): MessagePages | undefined {
  if (!data) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    if (!page.messages.some((m) => m.id === id && m.state !== "removed")) return page;
    changed = true;
    return { ...page, messages: page.messages.map((m) => (m.id === id ? { ...m, state: "removed" as const, moderated_at: m.moderated_at ?? at } : m)) };
  });
  return changed ? { ...data, pages } : data;
}
