# Supervisor Portal: backend contract

> **Live mode now follows backend-tickets.md.** The request and response shapes the portal sends in live mode are in `src/api/contract.ts` (one builder and one mapper per ticket call, camelCase, exactly the ticket body). `scripts/qa-phase7-contract.ts` checks every call against the ticket JSON. Calls no ticket covers fail as "not connected yet" and are listed in [BACKEND-ASKS.md](BACKEND-ASKS.md). The endpoint table below is the older demo description and is kept for the reference behaviour only; where it differs from `contract.ts`, `contract.ts` wins.

This is the handoff for the backend team. Every screen talks to `src/api/portal.ts`, and each function there names the endpoint it stands for. In demo mode an in-memory store answers (`src/demo/db.ts`). With `VITE_DEMO_MODE=false`, requests route directly to the team's NestJS backend (`VITE_API_BASE_URL`, e.g. `http://localhost:3000/api/v1`) and Socket.IO `/chat` gateway, with `src/api/rest-adapter.ts` translating already-live `assignX-backend` modules (`chat`, `moderation`, `notifications`). See [BACKEND-ALIGNMENT.md](BACKEND-ALIGNMENT.md) for current integration status across `assignX-backend`, `assign-X`, `Dolancer`, and `Dolancer-backend`.

**How to use this file**
1. Implement an endpoint so it returns the shapes in `src/types/domain.ts` (snake_case, PRD section 17 names).
2. Replace the `call(...)` in `src/api/portal.ts` with the real request.
3. Use `src/demo/db.ts` as the reference behaviour. Each mutation there enforces the same gates, transitions and side effects the real endpoint must enforce, with the PRD rule cited.

Money is integer minor units. Fields ending `_inr` are INR paise. `quote_amount` is minor units in `quote_currency`. Timestamps are ISO 8601 UTC.

## Endpoints

| Function | Endpoint | Who | Notes |
| --- | --- | --- | --- |
| `fetchProjects`, `fetchStalled` | `GET /api/portal/queues/:queue`, `/queues/stalled` | All | Queue partitions must match `src/features/projects/queues.ts`; `stalled` backed by 15m server cron (`SP-05`) |
| `fetchAuditLog` | `GET /api/portal/audit` | QQD | Append-only audit stream covering quotes, payouts, refunds, chargebacks, declines, moderation, and role changes (`SP-07`) |
| `fetchProject` | `GET /api/portal/projects/:id` | Scoped | 404 for anything outside the caller's scope, never 403 |
| `fetchMessagePage` | `GET /api/projects/:id/messages` or `/internal-messages` `?limit=50&before=<nextCursor>` | Scoped | Pages of 50, newest first (SP-22); includes held and removed messages for staff (FR-CH-012) |
| `fetchHeld` | `GET /api/portal/queues/moderation` | All | Supervisor: own projects only |
| `fetchDoers`, `fetchDoer`, `fetchDoerProjects` | `GET /api/portal/doers[/:id[/projects]]` | Supervisor, QQD | |
| `fetchTickets`, `fetchTicket` | `GET /api/portal/tickets`, `/tickets/:id` | Support, QQD; supervisor own projects | Pending backend route |
| `fetchVerification` | `GET /api/portal/doers?view=verification` | QQD, Supervisor | |
| `fetchRefunds` | `GET /api/portal/refunds` | QQD | |
| `fetchTraining` | `GET /api/portal/training` | QQD | |
| `fetchRateBands` | `GET /api/portal/rate-reference` | QQD | Config table from AdminX |
| `fetchLedger` | `GET /api/portal/ledger` | QQD | Append-only |
| `fetchActivity`, `fetchNotifications`, `fetchOperators` | `GET /api/portal/activity`, `/notifications`, `/people?kind=operators` | All | |
| `sendQuote` | `POST /api/portal/projects/:id/quote` | QQD | Body: `amount` (INR paise), `currency` (`INR` only for now), `delivery_duration_hours`, `note`. The server splits it 33% doers, 33% supervisor, 34% AssignX and returns the three shares. 422 when deadline minus duration is past (FR-SV-005) or the currency isn't INR; 409 on the wrong status or the 3-quote limit. On an unpaid quote it updates it and posts "Your quote has been updated" |
| `reopenQuote` | `POST /api/portal/projects/:id/reopen-quote` | QQD | Unpaid quote, or one cancelled for expiry, back to the quote queue. `cron-middleware` cancels quotes 24h after expiry (PRD 6.8) |
| `fetchApplications`, `decideSupervisorApplication`, `updateApplicationChecks` | `/api/portal/supervisor-applications[/:id[/decide]]` | QQD only | ID check and interview required before approval (FR-SV-014) |
| `fetchTrainingModule`, `updateModule` | `GET /api/portal/training/:id`, `PATCH /training/:id/content` | QQD | Body is plain text; video links limited to YouTube, Vimeo, Loom |
| `fetchWorkspaceLogins`, `addWorkspaceLogins` | `GET/POST /api/portal/workspace-logins` | QQD | Pool of anonymous logins; one per doer per project |
| `changeProjectCategory`, `declineProject` | `PATCH /api/portal/projects/:id/category`, `POST .../decline` | QQD | Internal re-categorization from "Something Else" and rejecting out-of-scope academic/cyber-security tasks (`SP-11`) |
| `recordChargeback` | `POST /api/portal/projects/:id/chargeback` | QQD | Records gateway dispute (`amount_inr`, `provider_ref`, `reason`), draws down 90d reserve anchored to `approved_at`, links evidence (`SP-13`) |
| `assignSupervisor`, `reassignSupervisor` | `POST /api/portal/projects/:id/assign-supervisor`, `/reassign-supervisor` | QQD | Body `supervisor_id`, plus `reason` on a reassign. Returns `{ active_projects, category_match }` for warnings. 409 on the wrong status or an already assigned project |
| `sendOffer` | `POST /api/portal/projects/:id/offer-doer` | Supervisor, QQD | Body `doer_id`, `discipline` (8 PRD slugs), `payout_amount_inr` (paise), `scope_note`, `required_module_id`. Verified doers only, live project cap, one open offer per part, within the 33% doer share, expiry from `portal_config` (`SP-14`) |
| `withdrawOffer` | `POST /api/portal/offers/:id/withdraw` | Supervisor, QQD | |
| `openToPool`, `selfAssign` | `POST /api/portal/projects/:id/open-pool`, `/self-assign` | Supervisor, QQD | Unlocks after 2 failed offers or when sourcing hits the 2h SLA target (`SP-21`) |
| `setWorkingLink` | `POST /api/portal/assignments/:id/working-link` | Supervisor, QQD | Body `working_link`. Assignment remains in `"Pending link"` state until saved (`SP-28`) |
| `updateProgress` | `POST /api/portal/projects/:id/progress` | Supervisor, QQD | |
| `postSnapshot` | `POST /api/portal/projects/:id/snapshot` | Supervisor, QQD | Multipart `file` (PNG, JPEG, WebP or GIF, 15 MB) and `note`. While work is under way. Posted to the client chat |
| `sendMessage` | `POST /api/portal/projects/:id/messages` | Scoped | Never screened (PRD 13.4). Supervisor: both chats on own projects. QQD: client chat until supervisor handover (`supervisor_id == null`), never internal doer chat. Support: client chat only when an open ticket links the project (`SP-03`) |
| `recommendRefund` | `POST /api/portal/tickets/:id/recommend-refund` | Support | One per ticket, before approval; uses actual captured Razorpay `gateway_fee_inr` (`SP-19`) |
| `grantFreeRevision`, `expediteTicketProject`, `reissueInvoice` | `POST /api/portal/tickets/:id/grant-free-revision`, `/expedite`, `/reissue-invoice` | Support, QQD | Complaint resolution actions from Support ticket workbench (`SP-25`) |
| `updateTicket` | `PATCH /api/portal/tickets/:id` | Support, QQD | Status, priority (refund_request & conduct default High, `SP-18`), owner, category; closing needs a resolution |
| `resolveTicket` | `POST /api/portal/tickets/:id/resolve` | Support, QQD | |
| `escalateToSupport` | `POST /api/portal/projects/:id/escalate` | Supervisor | `refund_request` and `conduct` default priority to `high` (`SP-18`) |
| `addDeliverable` | `POST /api/portal/projects/:id/attachments` | Supervisor, QQD | Keep `client_visible = false` on upload/delivery until client approval or silent release (`SP-12`) |
| `removeAttachment` | `POST /api/portal/projects/:id/attachments/:fileId/remove` | Supervisor, QQD | Deliverables and reports only, during final checks |
| `moderateMessage` | `POST /api/portal/messages/:id/moderate` | Supervisor (own), Support, QQD | Held queue includes `context` (5 preceding messages, `SP-17`) |
| `saveQc` | `PATCH /api/portal/projects/:id/qc` | Supervisor, QQD | Final checks only. Checklists match PRD 11.2 (8 categories including Research) |
| `deliver` | `POST /api/portal/projects/:id/deliver` | Supervisor, QQD | Complete QC, deliverable, and originality report for `writing` and prose `research` (`SP-01`, `SP-12`, `SP-14`) |
| `sendBack` | `POST /api/portal/projects/:id/send-back` | Supervisor, QQD | `reason` at least a sentence. QQD alerted at the third |
| `releasePayout` | `POST /api/portal/projects/:id/release-payout` | Supervisor, QQD | Only 14 days after delivery |
| `submitOwnWork` | `POST /api/portal/projects/:id/submit-own-work` | Supervisor, QQD | Self-assigned projects only |
| `respondToFlag` | `POST /api/portal/projects/:id/flags/:flagId/respond` | Supervisor | Posted in the client chat |
| `replaceDoer` | `POST /api/portal/assignments/:id/replace` | Supervisor | Silent to the client; frees the doer's slot; revoke workspace access |
| `fetchProjectHistory` | `GET /api/portal/projects/:id/history` | Scoped | Every action on the project |
| `decideLiability` | `POST /api/portal/refunds/:id/liability` | Supervisor | `liability_decision`, `reason`, `partial_payout_inr`. Skipped when no doer ever accepted (`SP-09`) |
| `executePayout` | `POST /api/portal/payouts/:projectDoerId/execute` | QQD | After approval or silent release. Explicit `pan_on_file` (`pan_hash`) check (`SP-10`), payout method and block checks, cumulative financial-year 194J TDS, RazorpayX transfer. Writes `recipient`, `gross_inr`, `tds_inr` (`SP-07`) |
| `paySupervisor` | `POST /api/portal/projects/:id/pay-supervisor` | QQD | Supervisor's 33% share, explicit `pan_on_file` check and 194J TDS (`SP-10`) |
| `fetchDisbursements` | `GET /api/portal/queues/disbursement` | QQD | Lines per doer with gross, year-to-date, TDS, net and status, plus `supervisor_line`, margin and reserve (`SP-07`) |
| `fetchPayoutAttention` | `GET /api/portal/payouts/attention` | QQD | Failed payouts, stuck payouts/refunds, and 90-day reserves anchored to `approved_at` (`SP-13`) |
| `executeRefund` | `POST /api/portal/refunds/:id/execute` | QQD | Skips fault wait if no doer ever accepted (`SP-09`); issues credit note (`credit_note_number`, `credit_note_url`, `SP-26`) |
| `resolveStuckRefund` | `POST /api/portal/refunds/:id/resolve-stuck` | QQD | Confirms whether a mid-send refund settled (`rfnd_...`) or returns it to the queue |
| `recordDocumentCheck`, `assignOnboarding`, `decideVerification` | `/api/portal/doers/verification/:id[...]` | QQD, Supervisor (assigned) | |
| `conductDoerAction` | `POST /api/portal/doers/:id/conduct` | QQD | QQD `removed` ends access without touching Admin-only blacklist (`SP-27`) |
| `createModule`, `setModuleState`, `savePreferences` | `POST/PATCH /api/portal/training[/:id]`, `PATCH /api/portal/me/preferences` | QQD / All | Training includes per-doer completions (`SP-20`); staff `savePreferences` enforces `notify_in_app: true` (`SP-15`) |
| `replyTicket` | `POST /api/portal/tickets/:id/entries` | Support, QQD | Built (0183). `body`, `internal`. Internal notes never reach the requester |
| `setOnDuty`, `markNotificationRead` | `POST /api/portal/me/duty`, `/notifications/read` | All | |

Money endpoints (`executePayout`, `executeRefund`, `sendQuote`) must accept an `Idempotency-Key` header and return the original result on a repeat, so a retried request can never pay twice.

## Auth & Session Security Note (SP-06)

`src/api/client.ts` sends `credentials: "include"` and `X-Requested-With: XMLHttpRequest` on all `/api/*` requests so `assignX-backend` can migrate login, 2FA, and refresh tokens from JSON response bodies (`sessionStorage`) into `HttpOnly; Secure; SameSite=Strict` cookies (PRD NFR-011) without breaking the frontend. See `BACKEND-ALIGNMENT.md` Section 5 for all active `assignX-backend` PRD asks (`SP-01` to `SP-28`).

## Coordination with the other pillars

- **Dolancer** shows the supervisor as a role. The portal sends the supervisor's first name only to doers (PRD 10.5).
- **Client app** must show the supervisor and QQD as "Coordinator" and each doer as "[Discipline] Expert". The current client redesign shows a named supervisor with a photo and email; that conflicts with PRD 4.3 and needs a product decision.
- **Client app** models projects as multi-milestone with per-milestone payment. The PRD and this portal use one fixed quote paid in full. Decide before wiring payments.
