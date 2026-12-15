# Supervisor Portal: plan

## What this is

The internal web app for AssignX staff. One app, three roles, chosen at sign-in:

- **QQD**: quotes new work, assigns supervisors, checks doer documents, runs payouts and refunds.
- **Supervisor**: finds doers, sets up their workspace, reviews work and delivers it.
- **Support**: handles complaints and recommends refunds.

The spec is **AssignExperts Platform PRD v1.0** (`AssignExperts-Platform-PRD-v1.pdf`). The shared backend is `nitin612/assignX-backend` (NestJS 11 + Prisma + PostgreSQL + Socket.IO). Where the backend still differs from the PRD, the portal enforces PRD rules internally, translates at `src/api/rest-adapter.ts` / `src/lib/rest-auth.ts`, and records every backend ask in `BACKEND-ALIGNMENT.md` and `BACKEND-CONTRACT.md`.

### Approved deviations from PRD v1.0

- **Revenue split**: 33% supervisor, 33% doer pool, 34% AssignX on the full quote (`REVENUE_SPLIT` in `src/lib/config.ts`). Supervisors are paid per project via the disbursement queue with TDS, replacing salaried supervisors, the internal cost estimate field, and level-percentage doer cuts.
- **INR-only quotes**: Quotes use `INR` (`QUOTE_CURRENCY`), keeping FX columns in the ledger for later expansion.
- **TDS 194J threshold**: 10% cumulative financial-year TDS triggers above Rs 50,000 (`TDS_THRESHOLD_INR`).

## PRD Compliance Updates Completed (2026-12-15)

- **Vocabulary & chat boundaries (P0)**: Restored the 8 PRD 3.3 categories (including `research`, excluding out-of-scope cyber security), PRD 11.2 category QC checklists (including Research originality/AI report gate), 7 PRD 17.4 statuses (strict adapter errors on unknown status), and strict PRD 13.1/4.3 chat posting (QQD client-only before handover; Support client-only when linked to an open ticket).
- **Operational safeguards & money (P1/P2)**: Added server-feed stalled checks (24h disbursement, orphan queue, QQD lead SLA escalations), cookie session readiness (`credentials: "include"`, `X-Requested-With`), immutable ledger audit view + chargeback reserve drawdown (90d anchored to `approved_at`), pre-doer refund skip (no supervisor fault wait), PAN check before payout, category change + out-of-scope decline actions, deliverable `client_visible=false` until client approval, QQD offer/deliver authority, mandatory in-app notifications, High default priority for refund/conduct tickets, 2h sourcing fallback unlock, 50-message upward paging + virtualization >200 + ordered offline queue, QQD removal vs Admin-only blacklist copy, Support complaint actions, captured gateway fee support, per-doer training reports, and `"Pending link"` badges.
- **Build targets**: `npm run build:demo` (`vercel.json` preview) stays isolated from `npm run build:live` (production `VITE_BACKEND_MODE=rest`).

## Decisions

| Topic | Decision |
| --- | --- |
| Stack | React 19, Vite, TypeScript, Tailwind v4, TanStack Query, Zustand, Radix, Socket.IO client; aligned to NestJS `assignX-backend` |
| Look | AssignX client app colours and type (coral, Plus Jakarta Sans), light sidebar, live dashboards inspired by the shared Dribbble references |
| Data | Typed REST api layer + `rest-adapter.ts` over an in-memory demo store until all `assignX-backend` portal endpoints are live |
| Words | Plain and short. No spec jargon on screen |

## Built

| Area | Screens |
| --- | --- |
| Shell | Sign-in with OTP + optional TOTP step, sidebar per role, search (Ctrl K), notifications, on-duty switch, dark mode, mobile menu |
| QQD | Dashboard, quotes queue, quote screen with price guide, assign supervisor, payouts with TDS, refunds, doer checks, people, training, price guide, transactions |
| Supervisor | Dashboard, my projects, find a doer, project workspace with both chats, quality check and delivery, messages on hold, doers, new doer calls, my stats |
| Support | Dashboard, tickets, ticket detail with internal notes and refund recommendation, all projects, messages on hold |

## Next

1. **Backend wiring**: land the remaining `/api/portal/*` endpoints (`BACKEND-CONTRACT.md`) and align `assignX-backend` categories (`research`), 7 statuses, `ChatAccessService`, stalled cron, and httpOnly cookie auth (`BACKEND-ALIGNMENT.md`).
2. **Realtime**: Socket.IO `/chat` (`src/lib/realtime.ts`) is wired; add `queue:changed` / `project:updated` broadcasts on the backend gateway.
3. **Network & live QA**: enable IP allowlist / VPN in front of portal & API (`NFR-025`), then run the live role matrix (`PORTAL_API_URL=... npm run test:security`).

## Run it

```bash
npm install
npm run dev        # demo data, http://127.0.0.1:3200
npm run verify     # the release gate
```
