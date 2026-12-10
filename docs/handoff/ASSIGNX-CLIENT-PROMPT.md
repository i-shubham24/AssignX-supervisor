# Prompt for the assign-X client app session

Copy everything below the line into a new Claude Code chat opened in the assign-X client repo.

---

You are working on **assign-X**, the client web app of the AssignX platform (clients submit work, see quotes, pay, chat and approve delivery). Your job is to connect it to the real backend, **`nitin612/assignX-backend`**, and its Swagger docs, so screens show real data instead of `src/data/mockData.ts`.

## The platform (so you know what sits around this app)

- **assign-X** (this repo, `github.com/nitin612/assign-X`): React 19 + Vite 8 + TypeScript client app. Work on the branch **`feature-backend-api-integration`**. `main` is 3 commits behind and has no backend code. If the repo is not cloned yet, clone it and check out that branch.
- **assignX-backend** (`github.com/nitin612/assignX-backend`): the backend of record. NestJS 11 + Prisma 6 + PostgreSQL + Socket.IO. **Another team owns it. Never edit or push to it.** Shallow-clone it into a scratch folder to read controllers, DTOs, serializers and `prisma/schema.prisma`. When something is missing there, write it down for them (see "Backend gaps" below), don't work around it with fake data.
- **AssignX Supervisor** (`github.com/i-shubham24/AssignX-supervisor`, local `D:\AssignX Supervisor`): the staff portal (QQD, Supervisor, Support). Already aligned to the same backend. Its `src/api/client.ts`, `src/api/rest-adapter.ts`, `src/lib/rest-auth.ts` and `src/lib/realtime.ts` are a working reference for auth refresh, camelCase to app-shape mapping and Socket.IO chat. Its `docs/BACKEND-ALIGNMENT.md` lists everything already found wrong in the backend.
- **Dolancer** (`github.com/i-shubham24/Dolancer`): the doer app. Out of scope here. `Dolancer-backend` is an empty repo.

## Ground rules

1. **Follow the backend, not the PRD**, wherever they differ. The backend's DTOs, enums and response shapes are the contract. (The PRD is at `D:\Downloads\AssignExperts-Platform-PRD-v1.docx` if you need background, but do not build features the backend does not have.)
2. **Money:** INR only for now. Integer minor units (paise) everywhere. The client never sees how money is split between supervisor, doers and AssignX.
3. **What clients see about people:** staff appear as **"Coordinator"**, never a name, email or phone. Doers appear as **"[Discipline] Expert"** (for example "Design Expert"), never a name or code. The backend's chat serializer already enforces this; the UI must not undo it. The current named supervisor card (`components/supervisor/SupervisorCard.tsx`, `mapBackendProjectToFrontend` in `services/workService.ts`) must go.
4. **Copy:** plain and short. No em dashes, no emojis, never the word "escrow".
5. **Secrets:** never open or quote any `.env` file or `D:/Giithub/assign-x/docs/ENVIRONMENT.md`. Only `.env.example` files.
6. **Git:** do not commit or push unless the user asks. Work on `feature-backend-api-integration`.

## Backend facts (checked 2026-12-10 at backend commit `828bb41`; re-check, it moves)

- Base URL `http://localhost:3000/api/v1` (`PORT=3000`, `API_PREFIX=api/v1`). The client `.env.example` already has `VITE_API_BASE_URL=http://localhost:3000/api/v1`.
- **Swagger:** `http://localhost:3000/api/v1/docs` when `SWAGGER_ENABLED=true`. Use it plus the DTO files as the source of truth for every body and response.
- Global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`: **any extra field in a request body is a 400.** Send exactly the DTO fields.
- CORS default is `http://localhost:3000,http://localhost:5173`. Run the client on 5173 or ask the backend team to add your origin.
- Enums (Prisma):
  - `WorkCategory`: `WEBSITE_DEVELOPMENT, MOBILE_APP_DEVELOPMENT, UI_UX_DESIGN, GRAPHIC_DESIGN, VIDEO_EDITING, AI_AUTOMATION, DIGITAL_MARKETING, CONTENT_WRITING, OTHER`. Labels come from `GET /work/categories`.
  - `ProjectStatus`: `DRAFT, UNDER_REVIEW, AWAITING_QUOTE, AWAITING_PAYMENT, IN_PROGRESS, IN_REVIEW, DELIVERED, REVISION_REQUESTED, COMPLETED, CANCELLED`. A submitted request starts as `UNDER_REVIEW`, which means "waiting for a quote".
  - `Role`: `CLIENT, DOER, SUPERVISOR, QQD, SUPPORT, ADMIN, FOUNDER`.

### Endpoints that exist today

| Area | Endpoints |
| --- | --- |
| Auth | `POST /auth/request-code` `{ email, purpose? }`, `POST /auth/verify-code` `{ email, code, purpose? }` returns `{ verified, userExists, user, accessToken, refreshToken }` or `{ verified, userExists: false }` (then register), `POST /auth/register`, `POST /auth/login` `{ email, password, rememberMe?, expectedRole? }` (may return `{ requires2FA, tempToken }`), `POST /auth/2fa/validate` `{ email, code, tempToken }`, `POST /auth/2fa/setup`, `POST /auth/2fa/enable`, `POST /auth/refresh` `{ refreshToken }` returns `{ accessToken }`, `POST /auth/logout` `{ refreshToken }`, `GET /auth/me`, `POST /auth/check-identity`, `POST /auth/forgot-password`, `POST /auth/reset-password`. `POST /auth/social` is disabled until provider tokens are verified server-side. |
| Users | `GET /users/me`, `PUT /users/me/personal-info`, `PUT /users/me/password`, `POST /users/me/avatar`, `GET/PUT /users/me/company`, `GET/PUT /users/me/notification-preferences`, `GET /users/me/sessions`, `DELETE /users/me/sessions/:id` |
| Work (legacy create flow) | `GET /work/categories`, `GET /work/templates`, `POST /work/attachments/upload`, `POST /work/requests`, `POST /work/requests/quick`, `GET /work/requests/:id`, `GET/PUT/DELETE /work/drafts(/:id)` |
| Chat | `GET /projects/:id/chat` (labels, `canSend`, `readOnly`), `GET /projects/:id/messages?limit=&before=` returns `{ channel, messages, hasMore, nextCursor, canSend }`, `POST /projects/:id/messages` `{ body, clientMessageId?, attachmentIds? }` (`clientMessageId` letters, digits, `_` and `-` only, 64 max), `POST /projects/:id/chat/attachments` (multipart field `file`, returns `{ id, ... }`), `GET /projects/:id/chat/attachments/:attachmentId` (authenticated download). Clients only get the client channel. A held message is invisible to everyone except its sender; message `status` is `sent`, `in_review`, `blocked`, `held` or `removed`. Rate limit 20 messages a minute. |
| Realtime | Socket.IO namespace `/chat` on the API origin, `io(origin + "/chat", { auth: { token } })`. Emit `chat:join` / `chat:leave` `{ projectId }`. Listen for `message:new`, `message:updated`, `message:removed`, `chat:error` (401 means refresh the token, then reconnect; the server drops the socket). |
| Notifications | `GET /notifications?category=` returns `{ notifications, total, unreadCount }`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all` |
| Tickets | `GET /tickets`, `POST /tickets` `{ subject, issueType, description, projectId?, projectTitle? }`, `GET /tickets/:id`. Status is a string: `Open`, `Under Investigation`, `Resolved`. |
| Health | `GET /health`, `GET /health/ready` |

### Not built yet in the backend (show a calm "not available yet" state, never mock data presented as real)

- **No endpoint lists a client's projects.** Only `GET /work/requests/:id` exists. The dashboard and My Work list cannot be live until the backend adds one (`PRJ-002`). Ask the user whether to show only projects the client created in this session, or an empty state.
- Quotes as the client sees them, approve delivery, request a revision, flags, ratings, project files and progress (`PRJ-003` to `PRJ-012`).
- **Payments:** the backend payment plan (`docs/payments/PAYMENT_FLOW_SPEC.md`, tasks PAY-05 onward) is not built. Planned client endpoints: `GET /projects/:id/payment-summary`, `POST /projects/:id/payment-intent` (header `Idempotency-Key`), `POST /projects/:id/payment-confirmation`, `GET /projects/:id/payment-status`, `GET /projects/:id/invoice`, `GET /credits`. Keep the payment screens off until they exist.
- **Removed:** `/users/me/payment-methods` (saved cards). Remove that UI and its service calls; Razorpay checkout handles cards.

## What is in the client app today (verify, this was a quick look)

- `src/services/`: `apiClient.ts` (fetch, refresh queue), `authService.ts`, `userService.ts`, `notificationService.ts`, `ticketService.ts`, `workService.ts`. Auth, profile, notifications, tickets and the create flow were wired on 2026-11-03 and 2026-11-10, before the backend's chat and payments work landed, so re-check every shape against the current DTOs.
- **Tokens are in `localStorage`** (`assignx_access_token`, `assignx_refresh_token`). Move them to `sessionStorage` at least (the backend plans HTTP-only cookies in `AUTH-003`). Refresh must be single-flight.
- `src/context/AppContext.tsx` still imports from `src/data/mockData.ts`. Dashboard, project detail (tabs: Overview, Progress, Milestones, Deliverables, Files, Messages, Payments, Activity), Central Messages and Central Payments still read mock data.
- The UI still has client budgets, phases and milestone payments (`types/index.ts`, `create-work/CreateWorkFlow.tsx`, `modals/PayMilestoneModal.tsx`). The backend is moving to one fixed quote paid in full and deprecating milestones (backend audit conflict C-1). Do not build more on milestones; hide milestone payment UI.
- Tickets, categories and statuses in `types/index.ts` differ from the backend enums. Align them to the backend.

## What to do, in order

1. **Audit first.** Clone the backend to a scratch folder. List every call the client makes and match it to a backend route and DTO. Produce a table: works / wrong shape / missing in backend / should be removed. Show it to the user before changing code.
2. **API layer.** One typed client: base URL from `VITE_API_BASE_URL`, Bearer token, single-flight refresh on 401, request timeout, NestJS error messages (`message` may be an array) turned into plain copy, and a "not connected yet" error for `404 Cannot GET ...` (a missing route, as opposed to a missing record). Mappers from the backend's camelCase to the app's types in one place.
3. **Auth:** email code sign-in (`request-code` then `verify-code`, register when `userExists` is false), password login with the 2FA challenge, refresh, logout, `GET /auth/me` on load. Tokens out of `localStorage`.
4. **Profile, settings, notifications, tickets:** fix shapes against the DTOs. Remove saved payment methods.
5. **Create work:** align the create flow to `POST /work/requests` and the drafts endpoints as they exist today, with backend categories. No budget or milestone fields the DTO does not accept.
6. **Chat:** the project Messages tab and Central Messages on `/projects/:id/messages` + Socket.IO `/chat`, with attachments, `clientMessageId` for safe retry, held-message display for the sender only, and the Coordinator / Expert labels from the serializer.
7. **Everything else** (dashboard list, quote, payment, delivery, files, progress): replace mock data with an honest empty or "not available yet" state, and list each one as a backend gap.
8. **Checks:** typecheck, lint and build must pass. Run the app against a local backend if the user can start one (`docker compose` in the backend repo); otherwise test the mappers with mocked responses copied from Swagger.

## Backend gaps to report (do not fix in the backend repo)

Keep a `docs/BACKEND-GAPS.md` in assign-X with each missing or wrong endpoint, the screen that needs it, and the backend ticket id from `assignX-backend/documentation/backend-audit/backend-tickets.md` where one exists. Already known:

- No client project list (`PRJ-002`) or full project detail (`PRJ-003`).
- `/auth/verify-code` issues tokens without checking 2FA (`AUTH-005`).
- The notifications and tickets services create fake sample rows for empty accounts (`FND-008`).
- Payments not built (PAY-05 onward).
- `CORS_ORIGINS` must include the client's dev and deployed origins.

Start with step 1 and show me the audit table before you change anything.
