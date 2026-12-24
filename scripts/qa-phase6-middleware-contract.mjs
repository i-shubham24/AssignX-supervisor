import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const failures = [];

function readText(relPath) {
  const abs = resolve(root, relPath);
  if (!existsSync(abs)) {
    failures.push(`Missing required file: ${relPath}`);
    return "";
  }
  return readFileSync(abs, "utf8");
}

function expectIncludes(relPath, content, needle, { caseInsensitive = false } = {}) {
  if (!content) return;
  const hay = caseInsensitive ? content.toLowerCase() : content;
  const target = caseInsensitive ? needle.toLowerCase() : needle;
  if (!hay.includes(target)) {
    failures.push(`${relPath}: missing expected token "${needle}"`);
  }
}

const apiClient = readText("src/api/client.ts");
expectIncludes("src/api/client.ts", apiClient, "resolvePortalUrl");
expectIncludes("src/api/client.ts", apiClient, "refreshRestSession");
if (apiClient.includes("/functions/v1/portal-api") || apiClient.includes("@supabase")) {
  failures.push("src/api/client.ts must not reference Supabase endpoints or SDK");
}

if (existsSync(resolve(root, "src/lib/supabase.ts"))) {
  failures.push("src/lib/supabase.ts must be removed now that runtime uses NestJS REST + Socket.IO");
}

const pkg = JSON.parse(readText("package.json"));
if (pkg.dependencies?.["@supabase/supabase-js"]) {
  failures.push("package.json must not depend on @supabase/supabase-js");
}
if (!pkg.dependencies?.["socket.io-client"]) {
  failures.push("package.json must include socket.io-client for NestJS /chat gateway");
}

const appTsx = readText("src/App.tsx");
expectIncludes("src/App.tsx", appTsx, "env.configError");
expectIncludes("src/App.tsx", appTsx, "ConfigErrorScreen");
const configErrSrc = readText("src/components/portal/ConfigErrorScreen.tsx");
expectIncludes("src/components/portal/ConfigErrorScreen.tsx", configErrSrc, "VITE_API_BASE_URL");
if (configErrSrc.includes("VITE_SUPABASE")) {
  failures.push("ConfigErrorScreen.tsx must instruct NestJS VITE_API_BASE_URL setup, not Supabase vars");
}

async function loadRestModules(defineEnv) {
  const result = await build({
    stdin: {
      contents: `
        import { env } from "./src/lib/env.ts";
        import { buildPortalHeaders, call, GET, refreshRestSession, requestTimeoutSignal, resolvePortalUrl } from "./src/api/client.ts";
        import { createRateLimiter } from "./src/lib/input-safety.ts";
        import { isNotConnected, portalError } from "./src/lib/user-error.ts";
        import { queryRetryDelay, shouldRetryQuery } from "./src/lib/query-client.ts";
        import { parseMajorToMinor } from "./src/lib/money.ts";
        import { extractRestUser, normalizeCategorySlug, operatorFromRestUser, setRestTokens } from "./src/lib/rest-auth.ts";
        import * as restAdapter from "./src/api/rest-adapter.ts";
        export {
          env,
          buildPortalHeaders,
          call,
          GET,
          isNotConnected,
          createRateLimiter,
          refreshRestSession,
          requestTimeoutSignal,
          resolvePortalUrl,
          portalError,
          queryRetryDelay,
          shouldRetryQuery,
          parseMajorToMinor,
          extractRestUser,
          normalizeCategorySlug,
          operatorFromRestUser,
          setRestTokens,
          restAdapter,
        };
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    alias: { "@": resolve(root, "src") },
    define: { "import.meta.env": JSON.stringify(defineEnv) },
  });
  const mod = { exports: {} };
  const fakeFile = resolve(root, "src/lib/env.ts");
  const req = createRequire(pathToFileURL(fakeFile));
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", result.outputFiles[0].text);
  fn(mod.exports, req, mod, fakeFile, dirname(fakeFile));
  return mod.exports;
}

const unconfigured = await loadRestModules({ DEV: false, PROD: true, MODE: "production" });
if (unconfigured.env.demoMode !== false) {
  failures.push("Production boot without VITE_DEMO_MODE must not enable demoMode");
}
if (!unconfigured.env.configError || !unconfigured.env.missingVars.includes("VITE_API_BASE_URL")) {
  failures.push("Production boot without VITE_API_BASE_URL must fail closed with VITE_API_BASE_URL in missingVars");
}

const rawJwt = ["eyJhbGciOiJIUzI1NiJ9", "dummyPayload", "sig"].join(".");
const withPrivileged = await loadRestModules({
  DEV: false,
  PROD: true,
  MODE: "production",
  VITE_API_BASE_URL: rawJwt,
});
if (!withPrivileged.env.privilegedKeyError || !withPrivileged.env.configError) {
  failures.push("JWT or secret value passed in VITE_API_BASE_URL must trigger privilegedKeyError and fail closed");
}

const insecureRestProd = await loadRestModules({
  DEV: false,
  PROD: true,
  MODE: "production",
  VITE_API_BASE_URL: "http://localhost:3000/api/v1",
});
if (!insecureRestProd.env.configError) {
  failures.push("Production boot with non-HTTPS VITE_API_BASE_URL must populate env.configError");
}

const restWithVersionPrefix = await loadRestModules({
  DEV: false,
  PROD: true,
  MODE: "production",
  VITE_API_BASE_URL: "https://api.assignx.in/api/v1",
});
if (restWithVersionPrefix.env.backendMode !== "rest" || restWithVersionPrefix.env.configError) {
  failures.push("Production boot with HTTPS VITE_API_BASE_URL must enable rest backendMode without configError");
}
if (restWithVersionPrefix.env.socketOrigin !== "https://api.assignx.in") {
  failures.push(`env.socketOrigin must strip /api/v1 path (got ${restWithVersionPrefix.env.socketOrigin})`);
}
if (restWithVersionPrefix.resolvePortalUrl("/api/portal/me") !== "https://api.assignx.in/api/v1/portal/me") {
  failures.push(
    `REST resolvePortalUrl must strip duplicate /api prefix when base URL ends with /api/v1 (got ${restWithVersionPrefix.resolvePortalUrl("/api/portal/me")})`,
  );
}
if (restWithVersionPrefix.resolvePortalUrl("/api/projects/p1/messages") !== "https://api.assignx.in/api/v1/projects/p1/messages") {
  failures.push("REST resolvePortalUrl must route /api/projects/:id/messages under /api/v1/projects/:id/messages");
}
if (restWithVersionPrefix.resolvePortalUrl("/api/auth/refresh") !== "https://api.assignx.in/api/v1/auth/refresh") {
  failures.push("REST resolvePortalUrl must route /api/auth/refresh under /api/v1/auth/refresh");
}
if (
  restWithVersionPrefix.resolvePortalUrl("/api/v1/projects/p1/chat/attachments/a1") !==
  "https://api.assignx.in/api/v1/projects/p1/chat/attachments/a1"
) {
  failures.push(
    `REST resolvePortalUrl must not double /v1/v1 on NestJS attachment downloadPath (got ${restWithVersionPrefix.resolvePortalUrl("/api/v1/projects/p1/chat/attachments/a1")})`,
  );
}

const origWindow = globalThis.window;
const origFetch = globalThis.fetch;
try {
  const mem = new Map();
  globalThis.window = {
    sessionStorage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    },
  };
  restWithVersionPrefix.setRestTokens("tok_1", "ref_1");

  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: init.body });
    const path = String(url).split("?")[0];
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (path.endsWith("/portal/queues/all")) {
      return json({ message: "Cannot GET /api/v1/portal/queues/all", error: "Not Found", statusCode: 404 }, 404);
    }
    if (path.endsWith("/projects/p_9/chat")) {
      return json({
        projectId: "p_9",
        projectCode: "AX-9",
        title: "Brand kit",
        status: "UNDER_REVIEW",
        readOnly: false,
        canModerate: true,
        channels: { client: { canRead: true, canSend: true }, internal: { canRead: true, canSend: false } },
        participants: [
          { role: "client", label: "Client" },
          { role: "coordinator", label: "Coordinator" },
          { role: "expert", label: "Design Expert", doerCode: "R-1042", userId: "u_d" },
        ],
      });
    }
    if (path.endsWith("/projects/p_7/internal-messages")) {
      const msg = (id) => ({ id, projectId: "p_7", channel: "internal", sender: { role: "expert", label: "Writing Expert" }, body: id, status: "sent", attachments: [], createdAt: "2026-12-01T00:00:00Z" });
      return String(url).includes("before=m_b")
        ? json({ channel: "internal", messages: [msg("m_a")], hasMore: false, nextCursor: null })
        : json({ channel: "internal", messages: [msg("m_b"), msg("m_c")], hasMore: true, nextCursor: "m_b" });
    }
    if (String(url).endsWith("/auth/refresh")) {
      await new Promise((r) => setTimeout(r, 10));
      return new Response(JSON.stringify({ accessToken: "tok_2", refreshToken: "ref_2" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (path.endsWith("/portal/messages/held")) {
      return new Response(
        JSON.stringify({
          total: 1,
          items: [
            {
              project: { id: "p_1", projectCode: "AX-10", title: "Landing", category: "WEBSITE_DEVELOPMENT", status: "IN_PROGRESS" },
              message: {
                id: "m_1",
                projectId: "p_1",
                channel: "client",
                sender: { role: "client", label: "Client" },
                body: "Call me",
                status: "held",
                heldReason: "contact_details",
                attachments: [],
                createdAt: "2026-12-01T00:00:00Z",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (path.endsWith("/messages")) {
      if ((init.method ?? "GET") === "POST") {
        return new Response(
          JSON.stringify({
            id: "m_2",
            projectId: "p_1",
            channel: "client",
            sender: { role: "coordinator", label: "Coordinator", isOwn: true },
            body: "Hi",
            status: "sent",
            attachments: [],
            createdAt: "2026-12-01T00:00:00Z",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ channel: "client", messages: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (path.endsWith("/internal-messages")) {
      return new Response(JSON.stringify({ channel: "internal", messages: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (String(url).endsWith("/notifications")) {
      return new Response(
        JSON.stringify({
          notifications: [{ id: "n_1", category: "work", title: "Update", message: "Done", isRead: false, createdAt: "2026-12-01T00:00:00Z" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const [r1, r2] = await Promise.all([
    restWithVersionPrefix.refreshRestSession(),
    restWithVersionPrefix.refreshRestSession(),
  ]);
  const refreshCount = calls.filter((c) => c.url.endsWith("/auth/refresh")).length;
  if (!r1 || !r2 || refreshCount !== 1) {
    failures.push(`refreshRestSession must deduplicate concurrent refreshes (got ${refreshCount} network calls)`);
  }

  const held = await restWithVersionPrefix.restAdapter.fetchRestHeld();
  if (held.length !== 1 || held[0].project.category !== "it" || held[0].message.state !== "held") {
    failures.push("fetchRestHeld must translate NestJS /portal/messages/held response cleanly into PRD category slugs");
  }

  await restWithVersionPrefix.restAdapter.moderateRestMessage("m_1", "approve");
  const modCall = calls.find((c) => c.url.endsWith("/portal/messages/m_1/moderate"));
  if (!modCall || modCall.body !== JSON.stringify({ action: "approve" })) {
    failures.push("moderateRestMessage must POST { action } matching NestJS ModerateMessageDto");
  }

  await restWithVersionPrefix.restAdapter.fetchRestMessages("p_1", "internal");
  if (!calls.some((c) => c.url.startsWith("https://api.assignx.in/api/v1/projects/p_1/internal-messages?") && c.method === "GET")) {
    failures.push("fetchRestMessages internal must hit /projects/:id/internal-messages");
  }

  await restWithVersionPrefix.restAdapter.sendRestMessage("p_1", "client", "Hi", []);
  const sendCall = calls.find((c) => c.url === "https://api.assignx.in/api/v1/projects/p_1/messages" && c.method === "POST");
  const sendBody = sendCall?.body ? JSON.parse(sendCall.body) : null;
  if (!sendBody || sendBody.body !== "Hi" || !/^[A-Za-z0-9_-]+$/.test(sendBody.clientMessageId ?? "")) {
    failures.push("sendRestMessage must send { body, clientMessageId } matching SendMessageDto");
  }

  const newestPage = await restWithVersionPrefix.restAdapter.fetchRestMessages("p_7", "internal");
  const olderPage = await restWithVersionPrefix.restAdapter.fetchRestMessages("p_7", "internal", "m_b");
  const paged = [...olderPage, ...newestPage];
  if (paged.map((m) => m.id).join(",") !== "m_a,m_b,m_c" || paged[0].discipline !== "writing") {
    failures.push(`fetchRestMessages must page with ?before= and keep oldest first (got ${paged.map((m) => m.id).join(",")})`);
  }

  let missing = null;
  try {
    await restWithVersionPrefix.call(restWithVersionPrefix.GET("/api/portal/queues/all"), () => null);
  } catch (err) {
    missing = err;
  }
  if (!restWithVersionPrefix.isNotConnected(missing)) {
    failures.push("A NestJS 'Cannot GET' 404 must become a not-connected error, not a generic failure");
  }

  const chatProject = await restWithVersionPrefix.restAdapter.fetchRestChatProject("p_9");
  if (
    !chatProject.chat_only ||
    chatProject.status !== "awaiting_quote" ||
    chatProject.category !== "design" ||
    chatProject.doers[0]?.doer_code !== "R-1042" ||
    chatProject.chat_can_send.client !== true ||
    chatProject.chat_can_send.internal !== false
  ) {
    failures.push("fetchRestChatProject must map NestJS under_review/design into PRD awaiting_quote/design");
  }

  const notes = await restWithVersionPrefix.restAdapter.fetchRestNotifications();
  if (notes.length !== 1 || notes[0].read_at !== null) {
    failures.push("fetchRestNotifications must map NestJS notification items cleanly");
  }
  await restWithVersionPrefix.restAdapter.markRestNotificationRead("all");
  if (!calls.some((c) => c.url === "https://api.assignx.in/api/v1/notifications/read-all" && c.method === "PATCH")) {
    failures.push("markRestNotificationRead('all') must PATCH /notifications/read-all");
  }

  // assignX-backend main: RefreshTokenDto requires refreshToken in the body (no cookie), so
  // without a stored refresh token the portal must not send an empty refresh.
  restWithVersionPrefix.setRestTokens(null, null);
  const refreshesBefore = calls.filter((c) => c.url.endsWith("/auth/refresh")).length;
  const noTokenRefresh = await restWithVersionPrefix.refreshRestSession();
  if (noTokenRefresh || calls.filter((c) => c.url.endsWith("/auth/refresh")).length !== refreshesBefore) {
    failures.push("refreshRestSession must return false without calling /auth/refresh when no refresh token is stored");
  }
  restWithVersionPrefix.setRestTokens("tok_3", "ref_3");
  await restWithVersionPrefix.refreshRestSession();
  const lastRefresh = calls.filter((c) => c.url.endsWith("/auth/refresh")).at(-1);
  if (!lastRefresh || lastRefresh.body !== JSON.stringify({ refreshToken: "ref_3" })) {
    failures.push("refreshRestSession must send exactly { refreshToken } (RefreshTokenDto)");
  }
} finally {
  if (origWindow === undefined) delete globalThis.window;
  else globalThis.window = origWindow;
  globalThis.fetch = origFetch;
}
if (
  restWithVersionPrefix.normalizeCategorySlug("WEBSITE_DEVELOPMENT") !== "it" ||
  restWithVersionPrefix.normalizeCategorySlug("CONTENT_WRITING") !== "writing" ||
  restWithVersionPrefix.normalizeCategorySlug("UI_UX_DESIGN") !== "design" ||
  restWithVersionPrefix.normalizeCategorySlug("MOBILE_APP_DEVELOPMENT") !== "it" ||
  restWithVersionPrefix.normalizeCategorySlug("RESEARCH") !== "research"
) {
  failures.push("normalizeCategorySlug must map assignX-backend WorkCategory enums to the 8 PRD slugs");
}
const wrappedOp = restWithVersionPrefix.operatorFromRestUser(
  restWithVersionPrefix.extractRestUser({ user: { id: "u_1", role: "QQD", categories: ["WEBSITE_DEVELOPMENT"] } }),
);
if (!wrappedOp || wrappedOp.segment !== "qqd" || wrappedOp.categories[0] !== "it") {
  failures.push("extractRestUser/operatorFromRestUser must support wrapped portal/me payloads and PRD category translation");
}
if (restWithVersionPrefix.restAdapter.mapProjectStatus("REVISION_REQUESTED") !== "in_progress") {
  failures.push("mapProjectStatus must translate backend revision_requested to PRD in_progress");
}
let threwUnknownStatus = false;
try {
  restWithVersionPrefix.restAdapter.mapProjectStatus("UNKNOWN_WEIRD_STATUS");
} catch {
  threwUnknownStatus = true;
}
if (!threwUnknownStatus) {
  failures.push("mapProjectStatus must throw on unknown server statuses rather than guessing in_progress");
}

const restRelative = await loadRestModules({
  DEV: false,
  PROD: true,
  MODE: "production",
  VITE_API_BASE_URL: "/api/v1",
});
if (restRelative.env.socketOrigin !== "" || restRelative.resolvePortalUrl("/api/auth/me") !== "/api/v1/auth/me") {
  failures.push("Relative VITE_API_BASE_URL must resolve same-origin Socket.IO and /api/v1 routes");
}

const restAuthSrc = readText("src/lib/rest-auth.ts");
expectIncludes("src/lib/rest-auth.ts", restAuthSrc, "sessionStorage");
if (restAuthSrc.includes("localStorage")) {
  failures.push("src/lib/rest-auth.ts must use sessionStorage only and never touch localStorage");
}

const adapterSrc = readText("src/api/rest-adapter.ts");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/api/portal/messages/held");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "action: decision");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/internal-messages");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/chat/attachments");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/api/notifications");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/api/portal/messages/moderate");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/chat/read");
expectIncludes("src/api/rest-adapter.ts", adapterSrc, "/api/chat/inbox");

const sessionProviderSrc = readText("src/providers/SessionProvider.tsx");
expectIncludes("src/providers/SessionProvider.tsx", sessionProviderSrc, "/api/portal/me");
expectIncludes("src/providers/SessionProvider.tsx", sessionProviderSrc, "/api/auth/me");
expectIncludes("src/providers/SessionProvider.tsx", sessionProviderSrc, "refreshRestSession");
expectIncludes("src/providers/SessionProvider.tsx", sessionProviderSrc, "/api/auth/logout");
if (sessionProviderSrc.includes("@supabase")) {
  failures.push("SessionProvider.tsx must not depend on @supabase");
}

const signInSrc = readText("src/features/auth/SignInPage.tsx");
expectIncludes("src/features/auth/SignInPage.tsx", signInSrc, "/api/auth/request-code");
expectIncludes("src/features/auth/SignInPage.tsx", signInSrc, "/api/auth/verify-code");
expectIncludes("src/features/auth/SignInPage.tsx", signInSrc, "/api/auth/2fa/validate");
if (signInSrc.includes("@supabase")) {
  failures.push("SignInPage.tsx must not depend on @supabase");
}

const realtimeSrc = readText("src/lib/realtime.ts");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "socket.io-client");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "/chat");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "chat:join");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "chat:leave");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "message:new");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "moderation:held");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "moderation:overdue");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "notification:new");
expectIncludes("src/lib/realtime.ts", realtimeSrc, "chat:read");

const envExampleSrc = readText(".env.example");
expectIncludes(".env.example", envExampleSrc, "VITE_API_BASE_URL");
if (envExampleSrc.includes("VITE_SUPABASE")) {
  failures.push(".env.example must not list VITE_SUPABASE_* now that backend is standardized on NestJS");
}

const vercelJsonRaw = readText("vercel.json");
const vercelConfig = JSON.parse(vercelJsonRaw);
if (vercelConfig.buildCommand !== "npm run build") {
  failures.push("vercel.json must build REST mode (`npm run build`) for production deploys");
}
const rootHeaders = (vercelConfig.headers ?? []).find((entry) => entry.source === "/(.*)")?.headers ?? [];
const cspHeader = rootHeaders.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
if (!cspHeader.includes("connect-src 'self' https: wss:")) {
  failures.push("vercel.json CSP connect-src must permit 'self' https: wss: for REST and Socket.IO backends");
}
if (cspHeader.includes("supabase")) {
  failures.push("vercel.json CSP must not reference legacy supabase domains");
}

const mainTsxSrc = readText("src/main.tsx");
expectIncludes("src/main.tsx", mainTsxSrc, "RootErrorBoundary");
const rootBoundarySrc = readText("src/components/portal/RootErrorBoundary.tsx");
expectIncludes("src/components/portal/RootErrorBoundary.tsx", rootBoundarySrc, "getDerivedStateFromError");

expectIncludes("src/features/auth/SignInPage.tsx", signInSrc, "otpVerifyLimiter");
expectIncludes("src/features/auth/SignInPage.tsx", signInSrc, "totpVerifyLimiter");
expectIncludes("src/features/auth/SignInPage.tsx", signInSrc, "requestTimeoutSignal");

const ciWorkflowSrc = readText(".github/workflows/ci.yml");
expectIncludes(".github/workflows/ci.yml", ciWorkflowSrc, "npm run verify");
expectIncludes(".github/workflows/ci.yml", ciWorkflowSrc, "npm run audit");

// Runtime hardening checks (CSRF headers, timeouts, error status + retry backoff, money integer safety)
const postHeadersNoCookie = restWithVersionPrefix.buildPortalHeaders(undefined, false, "POST");
if (postHeadersNoCookie["X-Requested-With"] !== "XMLHttpRequest") {
  failures.push("buildPortalHeaders must attach X-Requested-With on state-changing HTTP methods");
}
globalThis.document = { cookie: "other=1; XSRF-TOKEN=csrf_test_token_123" };
try {
  const postHeadersWithCsrf = restWithVersionPrefix.buildPortalHeaders(undefined, false, "POST");
  if (postHeadersWithCsrf["X-CSRF-Token"] !== "csrf_test_token_123") {
    failures.push("buildPortalHeaders must forward XSRF-TOKEN cookie as X-CSRF-Token on POST requests");
  }
  const getHeaders = restWithVersionPrefix.buildPortalHeaders(undefined, false, "GET");
  if ("X-CSRF-Token" in getHeaders || "X-Requested-With" in getHeaders) {
    failures.push("GET headers must not attach mutation-only CSRF headers");
  }
} finally {
  delete globalThis.document;
}

if (!restWithVersionPrefix.requestTimeoutSignal(5000)) {
  failures.push("requestTimeoutSignal must return an AbortSignal in Node 22 / modern browsers");
}

const err403 = restWithVersionPrefix.portalError("Forbidden", 403);
const err429 = restWithVersionPrefix.portalError("Too many requests", 429);
const err503 = restWithVersionPrefix.portalError("Service unavailable", 503);
if (err403.name !== "PortalError" || err403.status !== 403) {
  failures.push("portalError must set name='PortalError' and preserve numeric HTTP status");
}
if (restWithVersionPrefix.shouldRetryQuery(0, err403) !== false) {
  failures.push("shouldRetryQuery must not retry permanent 4xx responses (403)");
}
if (restWithVersionPrefix.shouldRetryQuery(0, err429) !== true || restWithVersionPrefix.shouldRetryQuery(0, err503) !== true) {
  failures.push("shouldRetryQuery must retry transient 429/503 responses");
}
if (restWithVersionPrefix.shouldRetryQuery(2, err503) !== false || restWithVersionPrefix.queryRetryDelay(1) !== 2000) {
  failures.push("shouldRetryQuery must stop after 2 retries and use exponential backoff");
}
if (restWithVersionPrefix.parseMajorToMinor("-100") !== null || restWithVersionPrefix.parseMajorToMinor("999999999999999999") !== null) {
  failures.push("parseMajorToMinor must reject negative values and unsafe integer overflows");
}
const otpTestLimiter = restWithVersionPrefix.createRateLimiter(2, 60_000);
if (otpTestLimiter.take() !== 0 || otpTestLimiter.take() !== 0 || otpTestLimiter.take() <= 0) {
  failures.push("createRateLimiter must allow within limit and return positive cooldown after burst");
}

readText("docs/BACKEND-ALIGNMENT.md");

if (failures.length > 0) {
  console.error("Phase 6 middleware contract check FAILED:");
  for (const msg of failures) {
    console.error(`  - ${msg}`);
  }
  process.exit(1);
}

console.log("Phase 6 middleware contract check passed (NestJS REST + Socket.IO alignment verified).");
