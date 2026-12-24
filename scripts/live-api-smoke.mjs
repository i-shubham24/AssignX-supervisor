/**
 * Live API smoke matrix: every route the portal uses on assignX-backend `main`, called for real
 * with a QQD, a Supervisor and a Support account, with the exact bodies the portal sends.
 *
 * Not part of `npm run verify` (it needs a running backend). Run it with:
 *
 *   PORTAL_API_URL=http://localhost:3000/api/v1 PORTAL_LIVE_MATRIX_REQUIRED=1 \
 *   PORTAL_FIXTURES=../assignX-backend/prisma/seed-chat.out.json npm run test:live
 *
 * Accounts and projects come from the backend's chat fixtures file (`npm run seed:chat` in the
 * backend writes prisma/seed-chat.out.json, git-ignored) or from environment variables:
 *   PORTAL_QQD_EMAIL / PORTAL_QQD_PASSWORD (or PORTAL_QQD_TOKEN), same for SUPERVISOR and SUPPORT,
 *   PORTAL_ACTIVE_PROJECT_ID (a project assigned to the supervisor), PORTAL_PREPAY_PROJECT_ID.
 * Test sign-in uses `POST /auth/login` with a password, because the portal's email code cannot
 * be read by a script. The portal's own `request-code` and `verify-code` bodies are checked too.
 *
 * Read-only by default. `PORTAL_LIVE_WRITE=1` also sends one message and uploads one attachment
 * on the supervisor's project (they stay in the dev database).
 *
 * Without PORTAL_API_URL the script skips (exit 0) unless PORTAL_LIVE_MATRIX_REQUIRED=1.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";

const BASE = (process.env.PORTAL_API_URL ?? "").trim().replace(/\/+$/, "");
const REQUIRED = process.env.PORTAL_LIVE_MATRIX_REQUIRED === "1";
const WRITE = process.env.PORTAL_LIVE_WRITE === "1";

if (!BASE) {
  const msg = "Live API smoke: PORTAL_API_URL is not set (e.g. http://localhost:3000/api/v1).";
  if (REQUIRED) {
    console.error(`${msg} PORTAL_LIVE_MATRIX_REQUIRED=1, so this is a failure.`);
    process.exit(1);
  }
  console.log(`${msg} Skipped.`);
  process.exit(0);
}

let fixtures = null;
if (process.env.PORTAL_FIXTURES) {
  try {
    fixtures = JSON.parse(readFileSync(process.env.PORTAL_FIXTURES, "utf8"));
  } catch (err) {
    console.error(`Could not read PORTAL_FIXTURES (${process.env.PORTAL_FIXTURES}): ${err.message}`);
    process.exit(1);
  }
}

const account = (key, envKey) => ({
  key,
  role: envKey,
  email: process.env[`PORTAL_${envKey}_EMAIL`] ?? fixtures?.users?.[key]?.email ?? null,
  password: process.env[`PORTAL_${envKey}_PASSWORD`] ?? fixtures?.users?.[key]?.password ?? null,
  token: process.env[`PORTAL_${envKey}_TOKEN`] ?? null,
});
const ACCOUNTS = [account("qqd", "QQD"), account("supervisor", "SUPERVISOR"), account("support", "SUPPORT")];
const ACTIVE = process.env.PORTAL_ACTIVE_PROJECT_ID ?? fixtures?.projects?.active?.id ?? null;
const PREPAY = process.env.PORTAL_PREPAY_PROJECT_ID ?? fixtures?.projects?.prePayment?.id ?? null;

let passed = 0;
let failed = 0;
const rows = [];
function check(role, route, ok, detail = "") {
  rows.push({ role, route, ok, detail });
  if (ok) passed++;
  else failed++;
  console[ok ? "log" : "error"](`  ${ok ? "✓" : "✗ FAIL:"} [${role}] ${route}${detail ? ` (${detail})` : ""}`);
}

async function http(method, path, { token, body, form } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (method !== "GET") headers["X-Requested-With"] = "XMLHttpRequest";
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const isMissingRoute = (r) => r.status === 404 && typeof r.json?.message === "string" && /^Cannot (GET|POST|PUT|PATCH|DELETE) \//.test(r.json.message);
const notWhitelistError = (r) => !(r.status === 400 && /should not exist/i.test(String(r.json?.message ?? "")));
const short = (r) => `${r.status}${r.json?.message ? ` ${String(r.json.message).slice(0, 80)}` : ""}`;

async function signIn(acc) {
  if (acc.token) return { accessToken: acc.token, refreshToken: null };
  if (!acc.email || !acc.password) return null;
  const r = await http("POST", "/auth/login", { body: { email: acc.email, password: acc.password, expectedRole: acc.role } });
  check(acc.role, "POST /auth/login (test sign-in)", r.status === 200 && typeof r.json?.accessToken === "string", short(r));
  return r.status === 200 ? { accessToken: r.json.accessToken, refreshToken: r.json.refreshToken ?? null } : null;
}

function socketCheck(acc, token, projectId) {
  const origin = new URL(BASE).origin;
  return new Promise((resolve) => {
    const socket = io(`${origin}/chat`, { auth: { token }, transports: ["websocket", "polling"], reconnection: false, timeout: 10_000 });
    const done = (ok, route, detail) => {
      check(acc.role, route, ok, detail);
    };
    const finish = () => {
      socket.disconnect();
      resolve();
    };
    const timer = setTimeout(() => {
      done(false, "socket /chat connect", "timed out");
      finish();
    }, 12_000);
    socket.on("chat:error", (e) => {
      clearTimeout(timer);
      done(false, "socket /chat handshake", `chat:error ${e?.status} ${e?.message}`);
      finish();
    });
    socket.on("connect_error", (e) => {
      clearTimeout(timer);
      done(false, "socket /chat connect", e?.message ?? "connect_error");
      finish();
    });
    socket.on("connect", () => {
      done(true, "socket /chat connect with auth { token }");
      if (!projectId) {
        clearTimeout(timer);
        finish();
        return;
      }
      socket.timeout(8_000).emit("chat:join", { projectId }, (err, ack) => {
        done(!err && ack?.ok === true && ack.data?.projectId === projectId, "socket chat:join { projectId } ack", err ? "no ack" : ack?.ok ? "" : JSON.stringify(ack?.error));
        socket.timeout(8_000).emit("chat:leave", { projectId }, (err2, ack2) => {
          clearTimeout(timer);
          done(!err2 && ack2?.ok === true, "socket chat:leave { projectId } ack", err2 ? "no ack" : "");
          finish();
        });
      });
    });
  });
}

function badTokenSocketCheck() {
  const origin = new URL(BASE).origin;
  return new Promise((resolve) => {
    const socket = io(`${origin}/chat`, { auth: { token: "not-a-token" }, transports: ["websocket", "polling"], reconnection: false, timeout: 10_000 });
    const timer = setTimeout(() => {
      check("anon", "socket bad token gets chat:error 401", false, "timed out");
      socket.disconnect();
      resolve();
    }, 10_000);
    socket.on("chat:error", (e) => {
      clearTimeout(timer);
      check("anon", "socket bad token gets chat:error 401", e?.status === 401);
      socket.disconnect();
      resolve();
    });
  });
}

async function projectChecks(acc, token, projectId, { expectInternalSend, label }) {
  const enc = encodeURIComponent(projectId);
  const meta = await http("GET", `/projects/${enc}/chat`, { token });
  const metaOk = meta.status === 200 && meta.json?.projectId === projectId && typeof meta.json?.channels?.client?.canSend === "boolean" && Array.isArray(meta.json?.participants);
  check(acc.role, `GET /projects/:id/chat (${label})`, metaOk, short(meta));
  if (!metaOk) return;
  if (typeof expectInternalSend === "boolean") {
    check(acc.role, `chat meta internal.canSend is ${expectInternalSend} (${label})`, meta.json.channels.internal.canSend === expectInternalSend);
  }
  for (const [channel, path] of [["client", "messages"], ["internal", "internal-messages"]]) {
    if (!meta.json.channels[channel]?.canRead) continue;
    const page = await http("GET", `/projects/${enc}/${path}?limit=50`, { token });
    const ok = page.status === 200 && page.json?.channel === channel && Array.isArray(page.json?.messages) && typeof page.json?.hasMore === "boolean";
    check(acc.role, `GET /projects/:id/${path}?limit=50 (${label})`, ok, short(page));
    const newest = ok ? page.json.messages.at(-1) : null;
    if (newest) {
      const shapeOk = typeof newest.id === "string" && typeof newest.createdAt === "string" && typeof newest.sender?.role === "string" && "moderation" in newest;
      check(acc.role, `staff message shape (id, createdAt, sender.role, moderation) on ${channel}`, shapeOk);
      const read = await http("POST", `/projects/${enc}/chat/read`, { token, body: { channel, lastReadMessageId: newest.id } });
      check(acc.role, `POST /projects/:id/chat/read { channel, lastReadMessageId } on ${channel}`, read.status === 204, short(read));
      if (page.json.hasMore && page.json.nextCursor) {
        const older = await http("GET", `/projects/${enc}/${path}?limit=50&before=${encodeURIComponent(page.json.nextCursor)}`, { token });
        check(acc.role, `GET /projects/:id/${path}?before=<nextCursor>`, older.status === 200 && Array.isArray(older.json?.messages), short(older));
      }
    }
  }
  if (WRITE && meta.json.channels.client.canSend) {
    const form = new FormData();
    form.append("file", new Blob(["portal live smoke"], { type: "text/plain" }), "smoke.txt");
    const up = await http("POST", `/projects/${enc}/chat/attachments`, { token, form });
    check(acc.role, "POST /projects/:id/chat/attachments (multipart file)", up.status === 201 && typeof up.json?.id === "string", short(up));
    const sent = await http("POST", `/projects/${enc}/messages`, {
      token,
      body: { body: "Portal live smoke test", clientMessageId: `msg_${randomUUID()}`, ...(up.json?.id ? { attachmentIds: [up.json.id] } : {}) },
    });
    check(acc.role, "POST /projects/:id/messages { body, clientMessageId, attachmentIds }", sent.status === 201 && typeof sent.json?.id === "string", short(sent));
    const att = sent.json?.attachments?.[0];
    if (att?.downloadPath) {
      const path = att.downloadPath.replace(/^\/api\/v\d+/, "");
      const dl = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      check(acc.role, "GET attachment downloadPath (Bearer)", dl.ok, String(dl.status));
    }
  }
}

async function roleMatrix(acc) {
  console.log(`\n${acc.role}:`);
  if (!acc.token && (!acc.email || !acc.password)) {
    check(acc.role, "credentials", false, `set PORTAL_${acc.role}_EMAIL/PASSWORD, PORTAL_${acc.role}_TOKEN or PORTAL_FIXTURES`);
    return;
  }
  const session = await signIn(acc);
  if (!session) return;
  const token = session.accessToken;

  const me = await http("GET", "/auth/me", { token });
  check(acc.role, "GET /auth/me (role claim the portal reads)", me.status === 200 && me.json?.role === acc.role && typeof me.json?.id === "string", short(me));
  const portalMe = await http("GET", "/portal/me", { token });
  check(acc.role, "GET /portal/me is not on main (portal falls back to /auth/me)", isMissingRoute(portalMe) || portalMe.status === 200, short(portalMe));

  if (session.refreshToken) {
    const ref = await http("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } });
    check(acc.role, "POST /auth/refresh { refreshToken }", ref.status === 200 && typeof ref.json?.accessToken === "string", short(ref));
  }

  const notes = await http("GET", "/notifications", { token });
  check(acc.role, "GET /notifications", notes.status === 200 && Array.isArray(notes.json?.notifications), short(notes));
  const first = notes.json?.notifications?.[0];
  if (first?.id) {
    const one = await http("PATCH", `/notifications/${encodeURIComponent(first.id)}/read`, { token });
    check(acc.role, "PATCH /notifications/:id/read", one.status === 200, short(one));
  }
  const all = await http("PATCH", "/notifications/read-all", { token });
  check(acc.role, "PATCH /notifications/read-all", all.status === 200, short(all));

  const inbox = await http("GET", "/chat/inbox", { token });
  check(acc.role, "GET /chat/inbox", inbox.status === 200 && Array.isArray(inbox.json?.items) && typeof inbox.json?.totalUnread === "number", short(inbox));
  if (acc.role === "SUPPORT") check(acc.role, "Support inbox is empty on main (support uses queues)", (inbox.json?.items ?? []).length === 0);

  const held = await http("GET", "/portal/messages/held?limit=100", { token });
  check(acc.role, "GET /portal/messages/held?limit=100", held.status === 200 && Array.isArray(held.json?.items) && typeof held.json?.total === "number", short(held));
  const row = held.json?.items?.[0];
  if (row) check(acc.role, "held row shape { project: { id, projectCode, title, category }, waitingMinutes, message }", Boolean(row.project?.id && row.project?.projectCode && row.message?.id && row.message?.status === "held"));
  const stats = await http("GET", "/portal/messages/held/stats", { token });
  check(acc.role, "GET /portal/messages/held/stats", stats.status === 200 && typeof stats.json?.count === "number", short(stats));

  // Moderation bodies are checked with an id that cannot exist, so nothing changes.
  const ghost = randomUUID();
  const bulk = await http("POST", "/portal/messages/moderate", { token, body: { action: "approve", ids: [ghost] } });
  check(acc.role, "POST /portal/messages/moderate { action, ids } (bulk)", bulk.status === 200 && bulk.json?.results?.[0]?.id === ghost && bulk.json.results[0].ok === false, short(bulk));
  const single = await http("POST", `/portal/messages/${ghost}/moderate`, { token, body: { action: "approve" } });
  check(acc.role, "POST /portal/messages/:id/moderate { action } (body accepted; unknown id is 404)", single.status === 404 && notWhitelistError(single), short(single));

  // Portal calls that main does not have must come back as a NestJS missing route, which the
  // portal shows as "not connected yet".
  for (const path of ["/portal/queues/quote?page=1&pageSize=50", "/portal/supervisors", "/portal/tickets?owner=any&page=1", "/portal/sla-breaches?open=true"]) {
    const r = await http("GET", path, { token });
    check(acc.role, `GET ${path.split("?")[0]} is a missing route on main (degraded)`, isMissingRoute(r), short(r));
  }
  const prefs = await http("GET", "/users/me/notification-preferences", { token });
  check(acc.role, "GET /users/me/notification-preferences is CLIENT-only (403, degraded)", prefs.status === 403, short(prefs));

  if (acc.role === "SUPERVISOR" && ACTIVE) await projectChecks(acc, token, ACTIVE, { expectInternalSend: true, label: "assigned project" });
  if (acc.role === "QQD" && PREPAY) await projectChecks(acc, token, PREPAY, { expectInternalSend: false, label: "pre-payment project" });
  if (acc.role === "SUPPORT" && ACTIVE) await projectChecks(acc, token, ACTIVE, { expectInternalSend: false, label: "any project, read" });
  if (acc.role === "SUPERVISOR" && PREPAY) {
    const other = await http("GET", `/projects/${encodeURIComponent(PREPAY)}/chat`, { token });
    check(acc.role, "GET /projects/:id/chat on a project not assigned to the supervisor is refused", other.status === 403 || other.status === 404, short(other));
  }

  await socketCheck(acc, token, acc.role === "QQD" ? PREPAY : ACTIVE);

  if (session.refreshToken) {
    const out = await http("POST", "/auth/logout", { body: { refreshToken: session.refreshToken } });
    check(acc.role, "POST /auth/logout { refreshToken }", out.status === 200, short(out));
    const after = await http("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } });
    check(acc.role, "refresh after logout is refused (401)", after.status === 401, short(after));
  }
}

async function main() {
  console.log("=================================================");
  console.log(`LIVE API SMOKE against ${BASE}${WRITE ? " (with writes)" : ""}`);
  console.log("=================================================");

  const health = await http("GET", "/health").catch((err) => ({ status: 0, json: { message: err.message } }));
  check("anon", "GET /health", health.status === 200, short(health));
  if (health.status === 0) {
    console.error("\nBackend is not reachable.");
    process.exit(1);
  }

  console.log("\nSign-in bodies the portal sends:");
  const reqCode = await http("POST", "/auth/request-code", { body: { email: "nobody.portal-smoke@assignx.test", purpose: "LOGIN" } });
  check("anon", "POST /auth/request-code { email, purpose: LOGIN }", reqCode.status === 200, short(reqCode));
  const verify = await http("POST", "/auth/verify-code", { body: { email: "nobody.portal-smoke@assignx.test", code: "000000", purpose: "LOGIN" } });
  check("anon", "POST /auth/verify-code { email, code, purpose } (body accepted; wrong code is 400)", verify.status === 400 && notWhitelistError(verify), short(verify));
  const noAuth = await http("GET", "/portal/messages/held");
  check("anon", "GET /portal/messages/held without a token is 401", noAuth.status === 401, short(noAuth));
  await badTokenSocketCheck();

  for (const acc of ACCOUNTS) await roleMatrix(acc);

  console.log(`\n=================================================`);
  console.log(`Live API smoke: ${passed} passed, ${failed} failed`);
  console.log(`=================================================`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Live API smoke crashed:", err);
  process.exit(1);
});
