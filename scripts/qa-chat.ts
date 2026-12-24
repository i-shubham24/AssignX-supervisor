/**
 * QA: chat module (SP-CH-01..04). Pure checks of the realtime layer, sends, moderation and
 * inbox against the backend contract in assignX-backend docs/chat-api-contract.md. Runs in
 * live ("rest") mode against a fetch stub, like QA Phase 7.
 */
import { QueryClient } from "@tanstack/react-query";
import { applyChatEvent, joinWithRetry, keysForEvent, type JoinSocket } from "../src/lib/realtime";
import { createSendIds } from "../src/lib/send-ids";
import { chatPostBlockReason, serverBlockCopy } from "../src/lib/config";
import { sendRestMessage, fetchRestChatProject, mapBulkResult, moderateRestMessagesBulk, fetchRestHeldStats, mapRestHeldItem } from "../src/api/rest-adapter";
import { heldStatsFrom } from "../src/api/portal";
import { mapInbox, fetchRestInbox, markRestThreadRead } from "../src/api/rest-adapter";
import { unreadIn } from "../src/api/hooks";
import { readTarget } from "../src/lib/read-target";
import { chatsBadge, moderationBadge } from "../src/features/shell/useBadges";
import { chatRows, filterChatRows } from "../src/lib/chat-list";

type Seen = { method: string; path: string; body: unknown };
const seen: Seen[] = [];
let routes: Array<{ match: (s: Seen) => boolean; status?: number; json: unknown }> = [];
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = init?.body;
  const s: Seen = { method: (init?.method ?? "GET").toUpperCase(), path: String(input), body: typeof raw === "string" ? JSON.parse(raw) : raw };
  seen.push(s);
  const hit = routes.find((r) => r.match(s));
  return new Response(hit?.status === 204 ? null : JSON.stringify(hit ? hit.json : {}), { status: hit?.status ?? 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export { seen, routes, eq };
export const setRoutes = (r: typeof routes) => {
  routes = r;
};

function fakeJoinSocket(statuses: number[]) {
  const joins: string[] = [];
  const socket: JoinSocket = {
    connected: true,
    timeout: () => ({
      emit: (_event, payload, ack) => {
        joins.push((payload as { projectId: string }).projectId);
        const status = statuses.shift() ?? 200;
        ack(null, status === 200 ? { ok: true } : { ok: false, error: { status } });
      },
    }),
  };
  return { socket, joins };
}

async function realtime() {
  console.log("\nSP-CH-01 realtime");
  const delays: number[] = [];
  const run = (fn: () => void, ms: number) => {
    delays.push(ms);
    fn();
  };
  const a = fakeJoinSocket([401, 401, 200]);
  joinWithRetry(a.socket, "p1", () => true, run);
  assert(eq(a.joins, ["p1", "p1", "p1"]) && eq(delays, [300, 600]), "join retries a 401 with backoff, then stops on ok");

  const b = fakeJoinSocket([403]);
  joinWithRetry(b.socket, "p1", () => true, run);
  assert(b.joins.length === 1, "a 403 join is final");

  const c = fakeJoinSocket([401, 401]);
  let wanted = true;
  joinWithRetry(c.socket, "p1", () => wanted, (fn) => {
    wanted = false;
    fn();
  });
  assert(c.joins.length === 1, "no retry once the room is no longer wanted");

  const d = fakeJoinSocket([401, 401, 401, 401, 401, 401, 401]);
  joinWithRetry(d.socket, "p1", () => true, (fn) => fn());
  assert(d.joins.length === 6, "at most 5 retries");

  assert(
    eq(keysForEvent("project:updated", { projectId: "p1" }), [["portal", "projects"], ["portal", "project", "p1"], ["portal", "history", "p1"], ["portal", "chat-meta", "p1"], ["portal", "inbox"]]),
    "project:updated refreshes the project, its chat rules and the inbox (payload.projectId)",
  );
  assert(eq(keysForEvent("moderation:overdue", {}), [["portal", "held"], ["portal", "notifications"]]), "moderation:overdue refreshes the held queue and its stats");
  assert(eq(keysForEvent("chat:read", { projectId: "p1" }), [["portal", "inbox"]]), "chat:read refreshes the inbox");
  assert(eq(keysForEvent("notification:new", {}), [["portal", "notifications"], ["portal", "inbox"]]), "notification:new refreshes alerts and the inbox");

  const qc = new QueryClient();
  assert(!applyChatEvent(qc, "message:new", { id: "m1", projectId: "p1", channel: "client" }), "an event for a thread that is not open asks for a refetch");
  qc.setQueryData(["portal", "messages", "p1", "internal"], { pages: [{ messages: [], hasMore: false, nextCursor: null }], pageParams: [null] });
  assert(!applyChatEvent(qc, "message:new", { id: "m1", projectId: "p1", channel: "client" }), "a client-channel event never lands in the internal thread");
}

async function main() {
  await realtime();
  for (const extra of extraSuites) await extra();
  console.log(`\n=================================================`);
  console.log(`QA Chat Summary: ${passed} passed, ${failed} failed`);
  console.log(`=================================================\n`);
  if (failed > 0) process.exit(1);
}

async function sends() {
  console.log("\nSP-CH-02 idempotent sends and posting rules");
  let n = 0;
  const ids = createSendIds(() => `msg_${++n}`);
  const first = ids.idFor("hello");
  assert(ids.idFor("hello") === first, "a retry of the same text after a timeout reuses the clientMessageId");
  assert(ids.idFor("hello again") !== first, "a different message gets a new id");
  ids.clear();
  assert(ids.idFor("hello again") === "msg_3", "after a confirmed send the next message gets a new id");

  const sent = { id: "m1", projectId: "p1", channel: "client", kind: "message", body: "hi", status: "sent", createdAt: "2026-12-19T10:00:00.000Z", sender: { role: "coordinator", label: "Coordinator", isOwn: true }, attachments: [] };
  routes = [{ match: (s) => s.method === "POST", json: sent }];
  seen.length = 0;
  await sendRestMessage("p1", "client", "hi", ["att-1"], "msg_queued_1");
  await sendRestMessage("p1", "client", "hi", ["att-1"], "msg_queued_1");
  const posts = seen.filter((s) => s.method === "POST");
  assert(posts.length === 2 && posts.every((p) => eq(p.body, { body: "hi", clientMessageId: "msg_queued_1", attachmentIds: ["att-1"] })), "a flush resends with the queued id and keeps uploaded attachment ids");
  assert(posts[0]!.path.endsWith("/api/projects/p1/messages"), "client channel posts to /messages");

  const meta = {
    projectId: "p1", projectCode: "P-1", title: "t", status: "IN_PROGRESS", readOnly: false, canModerate: true,
    channels: { client: { canRead: true, canSend: false, blockedReason: "coordinator_handed_over" }, internal: { canRead: true, canSend: false, blockedReason: "read_only_role" } },
    participants: [],
  };
  routes = [{ match: (s) => s.method === "GET", json: meta }];
  const project = await fetchRestChatProject("p1");
  const qqd = { id: "q1", segment: "qqd" as const };
  assert(chatPostBlockReason(project, "client", qqd, []) === "The supervisor is the coordinator now. Message them instead.", "the server reason maps to the existing copy (handed over)");
  assert(chatPostBlockReason(project, "internal", qqd, []) === "QQD can read this chat but not post.", "read_only_role keeps the role's copy");
  const sup = { id: "s1", segment: "supervisor" as const };
  assert(chatPostBlockReason({ ...project, chat_can_send: { client: true, internal: true } }, "client", sup, []) === null, "live: the assigned supervisor may post when the server allows it");
  assert(chatPostBlockReason({ ...project, chat_can_send: { client: true, internal: true } }, "client", qqd, []) !== null, "a server yes never loosens the QQD rule after payment");
  assert(serverBlockCopy("read_only", "client", "supervisor") === "This thread is read-only now.", "read_only copy");
}

async function moderation() {
  console.log("\nSP-CH-03 moderation");
  const mapped = mapBulkResult({ results: [{ id: "a", ok: true }, { id: "b", ok: false, error: { status: 409, message: "Not awaiting moderation" } }, { id: "c", ok: false, error: { status: 404, message: "Not found" } }] });
  assert(mapped.count === 1 && eq(mapped.failed.map((f) => f.id), ["b", "c"]), "the bulk result maps per id, in order");
  assert(mapped.failed[0]!.message === "Already handled by someone else.", "a 409 reads as already handled");

  const ids = Array.from({ length: 60 }, (_, i) => `5c5c5c5c-0000-4000-8000-${String(i).padStart(12, "0")}`);
  seen.length = 0;
  routes = [{ match: (s) => s.method === "POST", json: { results: [] } }];
  // Echo each id back as ok.
  (routes as Array<{ match: (s: Seen) => boolean; json: unknown }>)[0]!.match = (s) => {
    if (s.method !== "POST") return false;
    routes[0]!.json = { results: (s.body as { ids: string[] }).ids.map((id) => ({ id, ok: true })) };
    return true;
  };
  const out = await moderateRestMessagesBulk(ids, "approve");
  const posts = seen.filter((x) => x.method === "POST");
  assert(posts.length === 2 && posts.every((p) => p.path.endsWith("/api/portal/messages/moderate")), "60 ids go to POST /portal/messages/moderate in two batches");
  assert(eq((posts[0]!.body as { ids: string[]; action: string }).ids.length, 50) && (posts[0]!.body as { action: string }).action === "approve", "batches of at most 50, with the action");
  assert(out.count === 60, "counts every approved id");

  routes = [{ match: (s) => s.method === "GET", json: { count: 4, oldestAgeSeconds: 1200, overdueCount: 1, byReason: { contact_details: 3, identity_reveal: 1, screening_unavailable: 0 } } }];
  const stats = await fetchRestHeldStats();
  assert(seen.at(-1)!.path.endsWith("/api/portal/messages/held/stats"), "stats come from GET /portal/messages/held/stats");
  assert(eq(moderationBadge(stats), { count: 4, urgent: true }), "the badge reads count and turns red when anything is overdue");
  assert(eq(moderationBadge({ count: 2, overdueCount: 0 }), { count: 2, urgent: false }), "no overdue, no red");

  const now = Date.parse("2026-12-19T10:20:00.000Z");
  const local = heldStatsFrom([
    { message: { created_at: "2026-12-19T10:00:00.000Z", held_reason: "contact_details" } },
    { message: { created_at: "2026-12-19T10:15:00.000Z", held_reason: "identity_reveal" } },
  ] as never, now);
  assert(local.count === 2 && local.overdueCount === 1 && local.oldestAgeSeconds === 1200, "demo stats use the same 15 minute rule");

  const row = mapRestHeldItem({ project: { id: "p1", projectCode: "P-1", title: "t", category: "design" }, waitingMinutes: 17, message: { id: "m1", projectId: "p1", channel: "client", kind: "message", body: "x", status: "in_review", createdAt: "2026-12-19T10:00:00.000Z", sender: { role: "expert", label: "Design Expert", isOwn: false }, attachments: [] } } as never);
  assert(row?.waiting_minutes === 17, "a held row keeps the server's waiting minutes for the overdue mark");
}

async function inbox() {
  console.log("\nSP-CH-04 staff inbox and unread");
  const raw = {
    items: [
      { projectId: "p1", projectCode: "P-1", title: "Bakery logo", channel: "client", last: { preview: "hi", createdAt: "2026-12-19T10:00:00.000Z" }, unreadCount: 2 },
      { projectId: "p1", projectCode: "P-1", title: "Bakery logo", channel: "internal", last: null, unreadCount: 1 },
      { projectId: "p2", projectCode: "P-2", title: "Essay", channel: "client", last: null, unreadCount: 0 },
    ],
    totalUnread: 3,
  };
  const mapped = mapInbox(raw as never);
  assert(mapped.totalUnread === 3 && mapped.items.length === 3, "inbox maps every thread and the total");
  assert(unreadIn(mapped, "p1") === 3 && unreadIn(mapped, "p1", "client") === 2 && unreadIn(mapped, "p1", "internal") === 1, "the row shows the project total; each tab its own thread");
  assert(unreadIn(mapped, "p2") === 0 && unreadIn(undefined, "p1") === 0, "nothing unread, no badge");

  seen.length = 0;
  routes = [{ match: (x) => x.method === "GET", json: raw }];
  await fetchRestInbox();
  assert(seen[0]!.path.endsWith("/api/chat/inbox"), "the inbox comes from GET /chat/inbox");

  routes = [{ match: (x) => x.method === "POST", status: 204, json: null }];
  const M9 = "7b7b7b7b-0000-4000-8000-000000000009";
  await markRestThreadRead("p1", "internal", M9);
  const post = seen.at(-1)!;
  assert(post.path.endsWith("/api/projects/p1/chat/read") && eq(post.body, { channel: "internal", lastReadMessageId: M9 }), "mark-read posts the channel and the newest message id");

  const msg = (id: string, over: Record<string, unknown>) => ({ id, sender_id: "x", state: "delivered", ...over }) as never;
  assert(readTarget([msg("a", {}), msg("b", { is_own: true }), msg("c", { state: "held" })], "me")?.id === "a", "reads up to the newest delivered message from someone else");
  assert(readTarget([msg("a", { sender_id: "me" })], "me") === null, "own messages never need reading (demo, by sender id)");
}

async function chatsPage() {
  console.log("\nChats page (inbox list)");
  const t = (projectId: string, projectCode: string, channel: "client" | "internal", unreadCount: number, lastAt: string | null, lastPreview: string | null = null, lastSender: string | null = null) =>
    ({ projectId, projectCode, title: projectCode === "AX-2" ? "Bakery logo" : null, channel, unreadCount, lastAt, lastPreview, lastSender });
  const inboxData = {
    totalUnread: 4,
    items: [
      t("p1", "AX-1", "client", 2, "2026-12-19T10:00:00Z", "older client note", "Chat Client"),
      t("p1", "AX-1", "internal", 1, "2026-12-19T11:00:00Z", "draft is up", "D-1001"),
      t("p2", "AX-2", "client", 0, "2026-12-19T12:00:00Z", "Thanks", "You"),
      t("p3", "AX-3", "client", 1, null),
    ],
  };
  const rows = chatRows(inboxData);
  assert(eq(rows.map((r) => r.code), ["AX-2", "AX-1", "AX-3"]), "one row per project, newest activity first, empty threads last");
  const p1 = rows.find((r) => r.projectId === "p1")!;
  assert(p1.unread === 3 && p1.unreadClient === 2 && p1.unreadInternal === 1, "a row adds up both threads and keeps each count");
  assert(p1.lastPreview === "draft is up" && p1.lastSender === "D-1001" && p1.lastChannel === "internal", "a row shows the newest message of either thread");
  assert(rows.find((r) => r.projectId === "p3")!.lastPreview === null, "a project with no messages still gets a row");
  assert(eq(filterChatRows(rows, "", "unread").map((r) => r.code), ["AX-1", "AX-3"]), "Unread keeps only rows with something unread");
  assert(eq(filterChatRows(rows, "bakery", "all").map((r) => r.code), ["AX-2"]), "search matches the title");
  assert(eq(filterChatRows(rows, " ax-1 ", "all").map((r) => r.code), ["AX-1"]) && filterChatRows(rows, "draft", "all").length === 1, "search matches the code (trimmed, any case) and the last message");
  assert(chatRows(undefined).length === 0, "no inbox yet, no rows");
  assert(eq(chatsBadge(inboxData), { count: 4, urgent: false }) && eq(chatsBadge(undefined), { count: 0, urgent: false }), "the Chats badge is the server's total unread, never red");
  const nested = mapInbox({ items: [{ projectId: "p1", projectCode: "AX-1", title: null, channel: "client", unreadCount: 0, last: { preview: "hi", createdAt: "2026-12-19T10:00:00Z", senderLabel: "Chat Client", isOwn: false } }, { projectId: "p2", projectCode: "AX-2", title: null, channel: "client", unreadCount: 0, last: { preview: "yo", createdAt: "2026-12-19T10:00:00Z", senderLabel: "Chat QQD", isOwn: true } }] });
  assert(nested.items[0]!.lastSender === "Chat Client" && nested.items[1]!.lastSender === "You", "the last sender shows as the server labels it, or You for your own message");
}

/** Later tickets append their suites here. */
const extraSuites: Array<() => Promise<void>> = [sends, moderation, inbox, chatsPage];

main().catch((err) => {
  console.error("Unhandled error during QA Chat:", err);
  process.exit(1);
});
