import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { findBadWords } from "@/lib/bad-words";
import { Check, Eye, EyeOff, Lock, Paperclip, SendHorizontal, ShieldAlert, Trash2, WifiOff } from "lucide-react";
import { cn } from "@/lib/cn";
import type { Channel, Message, Project } from "@/types/domain";
import { EMPTY, keys, useAction, useMessagePages, useTickets } from "@/api/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { readTarget } from "@/lib/read-target";
import { flattenMessagePages } from "@/api/message-pages";
import * as api from "@/api/portal";
import { createSendIds } from "@/lib/send-ids";
import { useMe } from "@/providers/session";
import { CATEGORIES, chatPostBlockReason, CLIENT_LABEL, HELD_REASON_LABEL, MESSAGE_MAX, SLA } from "@/lib/config";
import { formatDateTime, formatTime } from "@/lib/datetime";
import { rememberSessionFile } from "@/lib/attachment-files";
import { AttachmentPreviewDialog, type PreviewTarget } from "@/components/portal/AttachmentPreviewDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { SlaClock, SkeletonRows, ErrorState, EmptyState } from "@/components/portal/kit";
import { SideTag } from "@/components/portal/pills";
import { toast } from "sonner";
import { CHAT_POLICY, checkUpload, cleanText, createRateLimiter } from "@/lib/input-safety";
import { useThreadRealtime } from "@/lib/realtime";

const VIRTUALIZE_THRESHOLD = 200;
/** Scrolling within this many pixels of the top loads the next older page (PRD 13.6). */
const LOAD_EARLIER_EDGE_PX = 48;
const VIRTUAL_ROW_PX = 88;
const VIRTUAL_OVERSCAN = 18;

interface QueuedMessage {
  id: string;
  /** Kept from the first attempt, so a resend can never duplicate the message. */
  clientMessageId: string;
  body: string;
  files: File[];
  queuedAt: string;
}

type FlatRow = { type: "day"; id: string; label: string } | { type: "msg"; id: string; m: Message };

/** PRD 13.6: 20 messages per minute per user. The server enforces the real limit. */
const sendLimiter = createRateLimiter(20, 60_000);

/**
 * One project channel as portal staff see it: everything, including held and removed
 * messages with their reasons (FR-CH-012 keeps them for audit). What each party sees
 * is annotated, because the portal is the only place both views meet.
 */
export function ChatThread({ project, channel, className }: { project: Project; channel: Channel; className?: string }) {
  const me = useMe();
  const { data, isLoading, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useMessagePages(project.id, channel);
  const tickets = useTickets({ enabled: me.segment === "support" });
  useThreadRealtime(project.id);
  const threadKey = `${project.id}:${channel}`;
  const listRef = useRef<HTMLDivElement>(null);
  const loadEarlierRef = useRef<HTMLButtonElement>(null);
  /** Scroll position saved before an older page loads, so the view does not jump. */
  const scrollAnchorRef = useRef<{ height: number; top: number; refocus: boolean } | null>(null);
  /** Last message id already seen, so only new incoming messages are announced. */
  const announcedRef = useRef<{ key: string; lastId: string | undefined } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const flushingRef = useRef(false);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [offlineQueue, setOfflineQueue] = useState<QueuedMessage[]>([]);
  const [vRange, setVRange] = useState({ start: 0, end: 80 });

  const readOnly = project.status === "completed" || project.status === "cancelled";
  // PRD 13.1 & 4.3 posting rules: the server decides in live mode; local rules cover demo data.
  const blockedReason = chatPostBlockReason(project, channel, me, tickets.data ?? EMPTY);

  // One id per message the operator wrote: a retry of the same text after a failure or a
  // timeout reuses it, so the backend returns the original instead of a second copy.
  const [sendIds] = useState(() => createSendIds());

  const enqueueOffline = useCallback((body: string, pendingFiles: File[], clientMessageId: string) => {
    sendIds.clear();
    setOfflineQueue((q) => [
      ...q,
      { id: `off-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, clientMessageId, body, files: pendingFiles, queuedAt: new Date().toISOString() },
    ]);
    setDraft("");
    setFiles([]);
    toast.info("Offline. Message queued and will send in order on reconnect.");
  }, [sendIds]);

  const send = useAction(
    async (body: string) => {
      const wait = sendLimiter.take();
      if (wait) throw new Error(`PORTAL: You are sending too fast. Wait ${Math.ceil(wait / 1000)} seconds.`);
      for (const f of files) rememberSessionFile(cleanText(f.name, 200), f);
      const clientMessageId = sendIds.idFor(body);
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        enqueueOffline(body, files, clientMessageId);
        return { queuedOffline: true as const };
      }
      try {
        await api.sendMessage(project.id, channel, body, me.id, files, clientMessageId);
        sendIds.clear();
        return { queuedOffline: false as const };
      } catch (err) {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          enqueueOffline(body, files, clientMessageId);
          return { queuedOffline: true as const };
        }
        throw err;
      }
    },
    {
      fallback: "Your message was not sent. It is still saved here.",
      onSuccess: (res) => {
        if (res && typeof res === "object" && "queuedOffline" in res && res.queuedOffline) return;
        setDraft("");
        setFiles([]);
      },
    },
  );
  const canSend = Boolean(draft.trim() || files.length) && !send.isPending;
  const moderate = useAction((v: { id: string; decision: "approve" | "remove" }) => api.moderateMessage(v.id, v.decision, me.id), {
    success: (_r, v) => (v.decision === "approve" ? "Approved and delivered." : "Removed. The recipient never saw it."),
  });

  const flushOfflineQueue = useCallback(async () => {
    if (flushingRef.current || offlineQueue.length === 0) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    flushingRef.current = true;
    try {
      const copy = [...offlineQueue];
      for (const item of copy) {
        await api.sendMessage(project.id, channel, item.body, me.id, item.files, item.clientMessageId);
        setOfflineQueue((prev) => prev.filter((x) => x.id !== item.id));
      }
      void refetch();
      toast.success(`Sent ${copy.length} queued message${copy.length === 1 ? "" : "s"}.`);
    } catch {
      // Remaining messages stay queued for the next reconnect.
    } finally {
      flushingRef.current = false;
    }
  }, [channel, me.id, offlineQueue, project.id, refetch]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      void flushOfflineQueue();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [flushOfflineQueue]);

  const messages = useMemo<Message[]>(() => (data ? flattenMessagePages(data) : EMPTY), [data]);
  const hasEarlier = Boolean(hasNextPage);
  const virtualized = messages.length > VIRTUALIZE_THRESHOLD;
  const firstId = messages[0]?.id;
  const lastId = messages[messages.length - 1]?.id;

  // Read up to the newest message from someone else, a second after it is on screen with
  // the tab visible. The server marker only moves forward, so a repeat is harmless.
  const queryClient = useQueryClient();
  const target = readTarget(messages, me.id)?.id ?? null;
  const marked = useRef<string | null>(null);
  const [pageVisible, setPageVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    if (!target || !pageVisible || marked.current === target) return;
    const timer = window.setTimeout(() => {
      marked.current = target;
      api
        .markThreadRead(project.id, channel, target)
        .then(() => queryClient.invalidateQueries({ queryKey: keys.inbox }))
        .catch(() => {
          marked.current = null;
        });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [target, pageVisible, project.id, channel, queryClient]);

  /** SP-22: fetch the next older page from the server with the backend's cursor. */
  const loadEarlier = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    const el = listRef.current;
    if (el) scrollAnchorRef.current = { height: el.scrollHeight, top: el.scrollTop, refocus: document.activeElement === loadEarlierRef.current };
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  // Older messages were prepended: keep the same message under the reader's eyes.
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    const el = listRef.current;
    if (!anchor || !el || isFetchingNextPage) return;
    scrollAnchorRef.current = null;
    el.scrollTop = anchor.top + (el.scrollHeight - anchor.height);
    // The button goes away on the last page; keep keyboard focus inside the thread.
    if (anchor.refocus && document.activeElement !== loadEarlierRef.current) (loadEarlierRef.current ?? el).focus({ preventScroll: true });
  }, [firstId, isFetchingNextPage]);

  useEffect(() => {
    if (scrollAnchorRef.current) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, threadKey]);

  // Announce only messages that arrive at the bottom after the thread loaded, never older
  // pages and never the operator's own sends.
  useEffect(() => {
    const seen = announcedRef.current;
    announcedRef.current = { key: threadKey, lastId };
    if (!seen || seen.key !== threadKey || !seen.lastId || seen.lastId === lastId) return;
    const idx = messages.findIndex((m) => m.id === seen.lastId);
    const incoming = (idx >= 0 ? messages.slice(idx + 1) : []).filter((m) => m.sender_id !== me.id);
    const newest = incoming[incoming.length - 1];
    if (!newest) return;
    const text = newest.sender_role === "system" ? newest.body : `New message from ${newest.sender_label}: ${newest.body}`;
    setAnnouncement(incoming.length > 1 ? `${incoming.length} new messages. ${text}` : text);
  }, [lastId, threadKey, messages, me.id]);

  const grouped = useMemo(() => groupByDay(messages), [messages]);
  const flatRows = useMemo<FlatRow[]>(() => {
    if (!virtualized) return [];
    const rows: FlatRow[] = [];
    for (const [day, items] of grouped) {
      rows.push({ type: "day", id: `day-${day}`, label: day });
      for (const m of items) rows.push({ type: "msg", id: m.id, m });
    }
    return rows;
  }, [grouped, virtualized]);

  const handleScroll = useCallback(() => {
    if (!listRef.current) return;
    const { scrollTop, clientHeight } = listRef.current;
    // PRD 13.6: upward scroll to the top loads the next 50.
    if (scrollTop <= LOAD_EARLIER_EDGE_PX && hasNextPage && !isFetchingNextPage && !scrollAnchorRef.current) loadEarlier();
    if (!virtualized) return;
    const start = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_PX) - VIRTUAL_OVERSCAN);
    const visibleRows = Math.max(12, Math.ceil(clientHeight / VIRTUAL_ROW_PX) + VIRTUAL_OVERSCAN * 2);
    const end = Math.min(flatRows.length, start + visibleRows);
    setVRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [flatRows.length, virtualized, hasNextPage, isFetchingNextPage, loadEarlier]);

  const isClient = channel === "client";

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className={cn("flex items-center gap-2 border-b px-4 py-2 text-[13px]", isClient ? "border-client/15 bg-client-light/50 text-client-ink" : "border-doer/15 bg-doer-light/50 text-doer-ink")}>
        {isClient ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Lock className="h-3.5 w-3.5" aria-hidden="true" />}
        {isClient ? (
          <span>
            The client sees you as <b>{CLIENT_LABEL.coordinator}</b> and doers by discipline only.
          </span>
        ) : (
          <span>
            The client never sees this chat. Doers see your first name only.
          </span>
        )}
      </div>

      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      <div
        ref={listRef}
        onScroll={handleScroll}
        tabIndex={-1}
        role="log"
        aria-live="off"
        aria-label={isClient ? "Client chat messages" : "Doer chat messages"}
        aria-busy={isFetchingNextPage || undefined}
        className="min-h-0 flex-1 overflow-y-auto bg-surface-2/60 px-4 py-3 focus:outline-none"
      >
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : isLoading ? (
          <SkeletonRows rows={4} />
        ) : messages.length === 0 && offlineQueue.length === 0 ? (
          <EmptyState title="No messages yet" body={isClient ? undefined : "Opens once a doer accepts."} />
        ) : (
          <>
            {hasEarlier ? (
              <div className="mb-3 flex justify-center">
                <Button ref={loadEarlierRef} size="xs" variant="outline" aria-busy={isFetchingNextPage || undefined} onClick={loadEarlier}>
                  {isFetchingNextPage ? "Loading earlier messages" : "Load earlier messages"}
                </Button>
              </div>
            ) : null}
            {virtualized ? (
              <div>
                {vRange.start > 0 ? <div style={{ height: vRange.start * VIRTUAL_ROW_PX }} aria-hidden="true" /> : null}
                <ul className="space-y-2.5">
                  {flatRows.slice(vRange.start, vRange.end).map((row) =>
                    row.type === "day" ? (
                      <li key={row.id} className="my-3 flex items-center gap-3 text-[12px] font-medium text-ink-3">
                        <span className="h-px flex-1 bg-line-card" />
                        {row.label}
                        <span className="h-px flex-1 bg-line-card" />
                      </li>
                    ) : (
                      <MessageRow
                        key={row.id}
                        m={row.m}
                        mine={row.m.sender_id === me.id}
                        onModerate={(decision) => moderate.mutate({ id: row.m.id, decision })}
                        onPreview={setPreview}
                        busy={moderate.isPending && moderate.variables?.id === row.m.id}
                      />
                    ),
                  )}
                </ul>
                {vRange.end < flatRows.length ? <div style={{ height: (flatRows.length - vRange.end) * VIRTUAL_ROW_PX }} aria-hidden="true" /> : null}
              </div>
            ) : (
              grouped.map(([day, items]) => (
                <div key={day}>
                  <div className="my-3 flex items-center gap-3 text-[12px] font-medium text-ink-3">
                    <span className="h-px flex-1 bg-line-card" />
                    {day}
                    <span className="h-px flex-1 bg-line-card" />
                  </div>
                  <ul className="space-y-2.5">
                    {items.map((m) => (
                      <MessageRow
                        key={m.id}
                        m={m}
                        mine={m.sender_id === me.id}
                        onModerate={(decision) => moderate.mutate({ id: m.id, decision })}
                        onPreview={setPreview}
                        busy={moderate.isPending && moderate.variables?.id === m.id}
                      />
                    ))}
                  </ul>
                </div>
              ))
            )}
            {offlineQueue.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {offlineQueue.map((q) => (
                  <li key={q.id} className="flex justify-end">
                    <div className="max-w-[82%] rounded-2xl rounded-br-md border border-dashed border-warning-dot bg-warning-bg/70 px-3.5 py-2 text-[13px] text-ink">
                      <div className="mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-warning-ink">
                        <WifiOff className="h-3 w-3" aria-hidden="true" />
                        <span>Queued offline · sends automatically in order</span>
                      </div>
                      <p className="prose-plain">{q.body}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>

      {readOnly ? (
        <div className="border-t border-line-subtle bg-surface px-4 py-3 text-center text-[13px] font-medium text-ink-3">This project is {project.status}. Chat is closed.</div>
      ) : blockedReason ? (
        <div className="border-t border-line-subtle bg-surface px-4 py-3 text-center text-[13px] font-medium text-ink-3">{blockedReason}</div>
      ) : (
        <form
          className="border-t border-line-subtle bg-surface p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSend) send.mutate(draft);
          }}
        >
          <div className={cn("rounded-lg border bg-surface transition-[border-color,box-shadow] focus-within:ring-3", isClient ? "border-client/30 focus-within:border-client focus-within:ring-client/12" : "border-doer/30 focus-within:border-doer focus-within:ring-doer/12")}>
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, MESSAGE_MAX))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (canSend) send.mutate(draft);
                }
              }}
              rows={2}
              placeholder={isClient ? `Message the client as ${CLIENT_LABEL.coordinator}` : "Message the doer team"}
              aria-label={isClient ? "Message to the client" : "Message to the doer"}
              className="min-h-[60px] resize-none border-0 shadow-none focus-visible:ring-0"
            />
            {files.length ? (
              <div className="flex flex-wrap gap-1.5 px-3 pb-1">
                {files.map((f) => (
                  <span key={f.name} className="inline-flex items-center gap-1 rounded-md bg-subtle px-2 py-1 text-[13px] font-medium">
                    <Paperclip className="h-3 w-3" aria-hidden="true" />
                    {cleanText(f.name, 200)}
                    <button type="button" className="ml-0.5 text-ink-3 hover:text-danger-ink" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.name !== f.name))}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
              <button type="button" className="rounded-md p-1.5 text-ink-3 hover:bg-hover hover:text-ink" aria-label="Attach a file" onClick={() => document.getElementById(`file-${project.id}-${channel}`)?.click()}>
                <Paperclip className="h-4 w-4" />
              </button>
              <input
                id={`file-${project.id}-${channel}`}
                type="file"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  const problem = await checkUpload(f, CHAT_POLICY);
                  if (problem) toast.error(problem);
                  else if (files.length >= 5) toast.error("Attach up to five files per message.");
                  else setFiles((x) => [...x.filter((y) => y.name !== f.name), f]);
                }}
              />
              <SideTag side={isClient ? "client" : "doer"} />
              <span className={cn("ml-auto text-[12.5px] tabular", draft.length > MESSAGE_MAX * 0.9 ? "text-warning-ink" : "text-ink-3")}>
                {draft.length}/{MESSAGE_MAX}
              </span>
              <Button type="submit" size="sm" variant={isClient ? "client" : "doer"} loading={send.isPending} disabled={!canSend}>
                <SendHorizontal /> Send
              </Button>
            </div>
          </div>
          <div className="mt-1.5 flex items-center justify-between px-1 text-[12.5px] text-ink-3">
            <span>Enter to send. Shift+Enter for a new line.</span>
            {!online ? (
              <span className="inline-flex items-center gap-1 font-semibold text-warning-ink">
                <WifiOff className="h-3 w-3" aria-hidden="true" /> Offline queue active
              </span>
            ) : offlineQueue.length > 0 ? (
              <button type="button" onClick={() => void flushOfflineQueue()} className="font-semibold text-primary-ink hover:underline">
                Retry {offlineQueue.length} queued
              </button>
            ) : null}
          </div>
        </form>
      )}
      <AttachmentPreviewDialog item={preview} open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)} />
    </div>
  );
}

function MessageRow({
  m,
  mine,
  onModerate,
  onPreview,
  busy,
}: {
  m: Message;
  mine: boolean;
  onModerate: (d: "approve" | "remove") => void;
  onPreview: (target: PreviewTarget) => void;
  busy: boolean;
}) {
  if (m.sender_role === "system") {
    return (
      <li className="flex items-center gap-3 py-1 text-[12px] font-medium text-ink-3">
        <span className="h-px flex-1 bg-line-subtle" />
        <span title={formatDateTime(m.created_at)}>{m.body}</span>
        <span className="h-px flex-1 bg-line-subtle" />
      </li>
    );
  }

  const clientView =
    m.sender_role === "coordinator" ? CLIENT_LABEL.coordinator : m.sender_role === "expert" ? (m.discipline ? CATEGORIES[m.discipline].expert : "Expert") : m.sender_role === "support" ? CLIENT_LABEL.support : null;
  const held = m.state === "held";
  const removed = m.state === "removed";

  return (
    <li className={cn("flex", mine ? "justify-end" : "justify-start")}>
      <div className={cn("max-w-[82%]", removed && "opacity-60")}>
        <div className={cn("mb-1 flex items-center gap-1.5 text-[13px]", mine && "justify-end")}>
          <span className="font-bold text-ink-2">{m.sender_label}</span>
          {clientView && m.channel === "client" ? <span className="text-ink-3">client sees {clientView}</span> : null}
          <span className="text-ink-3">· {formatTime(m.created_at)}</span>
        </div>
        <div
          className={cn(
            "prose-plain rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-relaxed",
            mine ? "rounded-br-md bg-ink text-inverse" : m.sender_role === "client" ? "rounded-bl-md border border-client/20 bg-client-light/60" : m.sender_role === "expert" ? "rounded-bl-md border border-doer/20 bg-doer-light/60" : "rounded-bl-md border border-line-card bg-surface",
            held && "border-2 border-dashed border-warning-dot bg-warning-bg/70 text-ink",
            removed && "line-through decoration-ink-3/60",
          )}
        >
          {m.body}
          {m.attachments.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {m.attachments.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() =>
                    onPreview({
                      id: a.id,
                      filename: a.filename,
                      mime_type: a.mime_type,
                      size_bytes: a.size_bytes,
                      scan_status: a.scan_status,
                      download_url: a.download_url,
                      subtitle: `Chat attachment (${m.sender_label})`,
                    })
                  }
                  className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px] font-medium hover:underline", mine ? "bg-white/10" : "bg-subtle")}
                >
                  <Paperclip className="h-3 w-3" aria-hidden="true" />
                  {a.filename}
                  <Eye className="ml-0.5 h-3 w-3 opacity-75" aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {!removed && findBadWords(m.body).length ? (
          <p className={cn("mt-1 text-[12px] font-semibold text-danger-ink", mine && "text-right")}>Abusive words flagged for the quality team</p>
        ) : null}
        {held ? (
          <div className="mt-1.5 rounded-lg border border-warning-dot/40 bg-surface p-2.5 shadow-soft-sm">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-3.5 w-3.5 text-warning-ink" aria-hidden="true" />
              <span className="text-[12px] font-bold text-warning-ink">On hold: {m.held_reason ? HELD_REASON_LABEL[m.held_reason] : "Review"}</span>
              <SlaClock since={m.created_at} target={SLA.moderation.target} escalate={SLA.moderation.escalate} className="ml-auto" />
            </div>
            {m.screen_note ? <p className="mt-1 text-[12px] text-ink-muted">{m.screen_note}</p> : null}
            <p className="mt-1 text-[13px] text-ink-3">The recipient sees nothing. {m.sender_role === "client" ? "The client sees it as under review." : "The doer sees it blocked."}</p>
            <div className="mt-2 flex gap-2">
              <Button size="xs" variant="success" onClick={() => onModerate("approve")} loading={busy}>
                <Check /> Approve
              </Button>
              <Button size="xs" variant="danger-soft" onClick={() => onModerate("remove")} disabled={busy}>
                <Trash2 /> Remove
              </Button>
            </div>
          </div>
        ) : null}
        {m.state === "approved" || removed ? (
          <p className={cn("mt-1 text-[12.5px] text-ink-3", mine && "text-right")}>
            {removed ? "Removed after review" : "Approved after review"} {m.moderated_at ? `at ${formatTime(m.moderated_at)}` : ""}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function groupByDay(messages: Message[]): [string, Message[]][] {
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
  const today = fmt.format(new Date());
  const map = new Map<string, Message[]>();
  for (const m of messages) {
    const label = fmt.format(new Date(m.created_at));
    const key = label === today ? "Today" : label;
    const list = map.get(key) ?? [];
    list.push(m);
    map.set(key, list);
  }
  return Array.from(map.entries());
}
