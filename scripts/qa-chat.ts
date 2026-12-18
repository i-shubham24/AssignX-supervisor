/**
 * QA: chat module (SP-CH-01..04). Pure checks of the realtime layer, sends, moderation and
 * inbox against the backend contract in assignX-backend docs/chat-api-contract.md. Runs in
 * live ("rest") mode against a fetch stub, like QA Phase 7.
 */
import { QueryClient } from "@tanstack/react-query";
import { applyChatEvent, joinWithRetry, keysForEvent, type JoinSocket } from "../src/lib/realtime";
import { createSendIds } from "../src/lib/send-ids";
import { chatPostBlockReason, serverBlockCopy } from "../src/lib/config";
import { sendRestMessage, fetchRestChatProject } from "../src/api/rest-adapter";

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

/** Later tickets append their suites here. */
const extraSuites: Array<() => Promise<void>> = [sends];

main().catch((err) => {
  console.error("Unhandled error during QA Chat:", err);
  process.exit(1);
});
