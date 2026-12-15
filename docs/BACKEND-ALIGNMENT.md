# Multi-Repo Backend Alignment Status

Cross-repo audit & alignment across all active platform repositories:
- `AssignX Supervisor` (this repo: QQD, Supervisor, Support portal)
- `nitin612/assignX-backend` (NestJS 11 + Prisma 6 + PostgreSQL + Socket.IO backend)
- `nitin612/assign-X` (`feature-backend-api-integration` client web app)
- `i-shubham24/Dolancer` (doer web app) & `i-shubham24/Dolancer-backend` (empty repo provisioned for the backend team in the same NestJS + Prisma stack)

## 1. Unified Architecture Standard

All surfaces standardize on the **NestJS 11 + TypeScript + Prisma 6 + PostgreSQL + Socket.IO** stack used in `nitin612/assignX-backend`:
- HTTP REST API under `API_PREFIX=api/v1` with DTO validation (`class-validator` / `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`), `@nestjs/throttler`, `helmet`, Swagger, and JWT Bearer/Refresh/2FA auth.
- Realtime via Socket.IO `/chat` namespace (`@WebSocketGateway({ namespace: '/chat' })`) using JWT handshake `auth: { token }` and events `chat:join`, `chat:leave`, `chat:send`, `message:new`, `message:updated`, `message:removed`, `moderation:held`, `moderation:resolved`.
- Legacy Supabase migrations, Deno Edge Functions, and `@supabase/supabase-js` have been removed from this repository so the frontend aligns solely with the NestJS + Socket.IO backend.

## 2. Current State Across Repositories

| Repo | Backend / Transport Today | Auth & Session | Readiness |
|---|---|---|---|
| `AssignX Supervisor` | Demo (`vite --mode demo`) + NestJS REST (`VITE_API_BASE_URL`) + `socket.io-client` (`/chat`) | NestJS OTP/JWT/2FA (`/auth/request-code`, `/auth/verify-code`, `/auth/2fa/validate`, `/auth/me`, `/auth/refresh`, `/auth/logout`), `sessionStorage` + `credentials: "include"` | Frontend aligned; `rest-adapter.ts` wired to live `chat`, `moderation`, `attachments`, and `notifications`; waiting on remaining `PRT-*`, `QT-*`, `PO-*`, `RF-*` backend controllers |
| `nitin612/assignX-backend` | NestJS 11 + Prisma 6 + PostgreSQL + Socket.IO (`/chat`), `API_PREFIX=api/v1` | JWT + Refresh + Email OTP (logged in dev, Resend pending) + TOTP | Auth, Health, Users, Notifications, Tickets, legacy `/work/*`, Chat (`/portal/messages/held`, `/portal/messages/:id/moderate`), and Payments Prisma models + Razorpay clients exist. Quote/Assign/Sourcing/Verification/Payouts/Refunds controllers (`PRT-*`, `QT-*`, `PO-*`, `RF-*`, `DO-*`) are pending. |
| `nitin612/assign-X` (`feature-backend-api-integration`) | `VITE_API_BASE_URL=http://localhost:3000/api/v1` | Password, OTP, 2FA (`localStorage` today; `AUTH-003` moves to cookies) | Auth/profile/notifications/tickets/legacy create wired; dashboard/project detail/payments/chat still read `src/data/mockData.ts`. |
| `i-shubham24/Dolancer` | Currently wired to `@supabase/supabase-js` + Demo mode | Supabase OTP / OAuth / MFA | Must remove `@supabase/supabase-js`, require `VITE_API_BASE_URL`, add `socket.io-client` (`/chat`), and switch views/RPCs/edge functions to `/api/v1/doer/*`, `/api/v1/projects/:id/internal-messages`, `/api/v1/notifications`, `/api/v1/tickets`. |
| `i-shubham24/Dolancer-backend` | Empty repository (0 commits) | Target: NestJS 11 + Prisma 6 + PostgreSQL + Socket.IO (matching `assignX-backend` and shared PostgreSQL DB/contracts) | Waiting on backend team upload. |

## 3. Changes Completed in `AssignX Supervisor`

- Uninstalled `@supabase/supabase-js` and installed `socket.io-client@^4.8.4` (with `ws@^8.23.1` override so `npm run audit` stays at `0` vulnerabilities).
- Updated [env.ts](file:///d:/AssignX%20Supervisor/src/lib/env.ts), [ConfigErrorScreen.tsx](file:///d:/AssignX%20Supervisor/src/components/portal/ConfigErrorScreen.tsx), [vite.config.ts](file:///d:/AssignX%20Supervisor/vite.config.ts), and [.env.example](file:///d:/AssignX%20Supervisor/.env.example) so live mode requires `VITE_API_BASE_URL` and fails closed cleanly if omitted or non-HTTPS in production.
- Updated [client.ts](file:///d:/AssignX%20Supervisor/src/api/client.ts), [rest-auth.ts](file:///d:/AssignX%20Supervisor/src/lib/rest-auth.ts), [SessionProvider.tsx](file:///d:/AssignX%20Supervisor/src/providers/SessionProvider.tsx), and [SignInPage.tsx](file:///d:/AssignX%20Supervisor/src/features/auth/SignInPage.tsx) to authenticate exclusively against NestJS `/api/v1/auth/*` and `/api/v1/portal/me`, with a single-flight `/auth/refresh` mutex and Prisma `WorkCategory` normalization.
- Added [rest-adapter.ts](file:///d:/AssignX%20Supervisor/src/api/rest-adapter.ts) + authenticated binary stream resolution in [attachment-files.ts](file:///d:/AssignX%20Supervisor/src/lib/attachment-files.ts) so live NestJS modules work without DTO mismatches (`GET /portal/messages/held`, `POST /portal/messages/:id/moderate` sending `{ action }`, `GET/POST /projects/:id/messages` & `/internal-messages`, single-file upload `/projects/:id/chat/attachments`, `GET /notifications` & `PATCH /notifications/:id/read`).
- Rebuilt [realtime.ts](file:///d:/AssignX%20Supervisor/src/lib/realtime.ts) on `socket.io-client` connecting to `${env.socketOrigin}/chat`, emitting `chat:join`/`chat:leave`, and invalidating React Query caches on `message:*` and `moderation:*` events.

## 4. Remaining Gaps for the Backend Team (`assignX-backend` & `Dolancer-backend`)

1. **Missing Portal & Doer endpoints**: All remaining endpoints in [BACKEND-CONTRACT.md](BACKEND-CONTRACT.md) and `backend-tickets.md` (`PRT-001..017`, `QT-001..003`, `PO-001..004`, `RF-001..003`, `DO-001..013`) must land in NestJS before switching `vercel.json` from `npm run build:demo` to `npm run build`.
2. **CORS origins**: Add `http://localhost:3200`, `http://127.0.0.1:3200`, and `https://assign-x-supervisor.vercel.app` (plus the Dolancer frontend origin) to `CORS_ORIGINS`.
3. **Wire shape alignment**: Portal DTOs in `assignX-backend/documentation/backend-audit/backend-tickets.md` were drafted assuming no portal frontend existed (`camelCase`), whereas `AssignX Supervisor` screens expect `snake_case` `src/types/domain.ts` (or extend `rest-adapter.ts` as controllers land).
4. **Database sharing between AssignX & Dolancer**: Ensure `Dolancer-backend` connects to the **same PostgreSQL schema** (or shares project/chat/ledger tables and Socket.IO Redis adapter) as `assignX-backend` so client projects, chat screening/moderation, and payouts remain single-source-of-truth.
5. **Category enum & live email OTP**: Align Prisma `WorkCategory` slugs with the 8 PRD categories (`writing`, `design`, `creative`, `it`, `ai`, `marketing`, `research`, `other`; no cyber security) and enable `CHAT_SCREENING_ENABLED=true` + Resend OTP email delivery before production launch.

## 5. PRD-First Reversal & Backend Asks (2026-12-15)

The 2026-12-10 direction ("portal follows backend vocabulary") is reversed: **the PRD (`AssignExperts-Platform-PRD-v1.pdf`) is the spec**, keeping the three PM overrides (`33/33/34` split, `INR`-only quotes, Rs 50,000 194J TDS threshold). The portal translates backend payloads at `src/api/rest-adapter.ts` and `src/lib/rest-auth.ts`.

| Item | PRD requirement vs Current backend state | Backend team ask (`assignX-backend`) |
|---|---|---|
| **SP-01** Categories | Backend has 9 `WorkCategory` values (`website_development`, `mobile_app_development`, `ui_ux_design`, `graphic_design`, `video_editing`, `ai_automation`, `digital_marketing`, `content_writing`, `other`) and lacks `research`. | Migrate `WorkCategory`, `GET /work/categories`, and `CATEGORY_DISCIPLINE` to the 8 PRD slugs (`writing`, `design`, `creative`, `it`, `ai`, `marketing`, `research`, `other`) and load checklists/catalogue from config. Reject out-of-scope academic/cyber-security tasks. |
| **SP-02** Statuses | Backend has 10 statuses (`draft`, `under_review`, `revision_requested`). | Standardize `ProjectStatus` on the 7 PRD statuses (`awaiting_quote`, `awaiting_payment`, `in_progress`, `in_review`, `delivered`, `completed`, `cancelled`). Keep `draft` out of staff queues and return client revisions to `in_progress` with incremented `revision_count`. |
| **SP-03** Chat access | `be/src/modules/chat/chat-access.service.ts` lets QQD post in internal chat and after handover, and lets Support post in any client chat. | Restrict QQD to client chat while `supervisor_id` is null (never internal). Restrict Support posting in client chat to projects linked to an open escalation/complaint ticket. |
| **SP-04** Portal endpoints | Only chat, held messages, moderation, and notifications exist; `/api/portal/*` operational endpoints & `/portal/me` return 404. | Implement the `/api/portal/*` module per `BACKEND-CONTRACT.md` (quotes, assign, offers, working link, QC, delivery, payouts, refunds, tickets, verification, training, ledger, audit, stalled feed, rate reference, staff preferences). |
| **SP-05** Stalled monitor | No 15-minute server cron or SLA lead alert notifications. | Add 15m stalled monitor cron checking orphan queues + SLA breaches and notifying QQD lead (`quote` 45m, `assign` 30m, `disbursement` 24h) and QQD (`qc` 8h); serve `GET /api/portal/queues/stalled`. |
| **SP-06** Cookie auth | `auth/verify-code` & `auth/refresh` return bearer/refresh tokens in JSON (portal still stores them in `sessionStorage` until cookies land) and `/auth/verify-code` skips 2FA check. | Set `HttpOnly; Secure; SameSite=Strict` auth/refresh cookies on login/2FA/refresh, require TOTP verification before issuing full staff session when 2FA is enabled, and validate `X-Requested-With` / CSRF token (`src/api/client.ts` already sends `credentials: "include"`). |
| **SP-07** Audit & Ledger | Ledger lacks `recipient`, `gross_inr`, `tds_inr`, `reversal_of`/`chargeback`; activity feed is not an append-only audit log. | Add append-only `audit_log` (`GET /api/portal/audit`) and include full payout attribution (`actor`, `recipient`, `gross_inr`, `tds_inr`, reversal/chargeback links) in `payouts` / `transactions`. |
| **SP-08** Live RBAC matrix | `qa-phase5-security-matrix.ts` runs against `db.ts` locally and skips live API assertions when `PORTAL_API_URL` is unset. | Provision test role accounts (`qqd`, `supervisor`, `support`) and run `PORTAL_API_URL=... npm run test:security` in CI against live endpoints. |
| **SP-09..SP-28** Business rules | Pre-doer refunds, `pan_hash` payout gate, category change/decline (`PATCH /category`, `POST /decline`), `client_visible` unlock only at approval, 90d reserve release cron from `approved_at` + `/chargeback`, QQD offer/deliver access, `notify_in_app=true` lock on `/me/preferences`, held message `context` (5 prior messages), `high` default priority on `refund_request`/`conduct` tickets, actual captured Razorpay `gateway_fee`, rich training attachments & per-doer completion report, 2h sourcing SLA fallback unlock, complaint actions (`grant-free-revision`, `expedite`, `reissue-invoice`), credit note fields (`credit_note_number`, `credit_note_url`), Admin-only blacklist vs QQD removal, `"Pending link"` assignment status, IP allowlist / VPN (`NFR-025`). | Mirror the reference validation in `src/demo/db.ts` and the endpoint contracts in `docs/BACKEND-CONTRACT.md`. |

## 6. Cross-Repo Notes from 2026-12-10 Audit

Checked against `assignX-backend` `828bb41`, `Dolancer` `6d939ff`, `assign-X` `feature-backend-api-integration` `74aa19d`.

**Matches:** auth request-code, verify-code, 2fa/validate, refresh, logout and me (bodies and responses); chat history, send, attachment upload and download; held queue and moderate (`{ action }`); notifications list, read and read-all; Socket.IO `/chat` handshake, rooms and all 7 events; chat labels (Coordinator to clients, Supervisor to doers, "[Discipline] Expert").

**Remaining live backend notes:**
1. Sample notifications are seeded for accounts with none ("Milestone 2 Deliverables Ready"); suppress sample client copy for staff accounts.
2. `/users/me/notification-preferences` is client-scoped; add staff `/portal/me/preferences` enforcing `notify_in_app: true`.
3. `CORS_ORIGINS` must include `http://localhost:3200` and the deployed portal origin.
4. `GET /tickets` returns requester-owned tickets only; add staff ticket listing for Support/QQD.
5. `queue:changed` and `project:updated` Socket.IO events are not emitted yet.

**Dolancer & assign-X alignment notes:**
1. Chat reads flat `senderId`, `senderLabel`, `senderRole`, but the backend sends a nested `sender { role, label, isOwn }`. In live mode every message shows as someone else's and without a label. Use `sender.isOwn` and `sender.label`.
2. Tax copy says "10% over Rs 30,000" in StatCards, PayoutsPage and ClaimDrawer. The portal and backend now use Rs 50,000.
3. About 40 `/doer/*` endpoints it calls do not exist on the backend yet (expected, `DO-*` tickets).

**assign-X client app:** calls `/users/me/payment-methods`, which the backend has removed (PAY-00, Q21). Its integration branch has not been updated since 2026-11-10, so project, chat and payment screens are still on mock data.
