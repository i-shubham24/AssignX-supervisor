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
5. **Category enum & live email OTP**: Align Prisma `WorkCategory` slugs with the 9 PRD categories and enable `CHAT_SCREENING_ENABLED=true` + Resend OTP email delivery before production launch.
