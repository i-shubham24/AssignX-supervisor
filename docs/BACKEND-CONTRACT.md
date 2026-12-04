# Supervisor Portal: backend contract

This is the handoff for the backend team. Every screen talks to `src/api/portal.ts`, and each function there names the endpoint it stands for. In demo mode an in-memory store answers (`src/demo/db.ts`). With `VITE_DEMO_MODE=false`, requests route directly to the team's NestJS backend (`VITE_API_BASE_URL`, e.g. `http://localhost:3000/api/v1`) and Socket.IO `/chat` gateway, with `src/api/rest-adapter.ts` translating already-live `assignX-backend` modules (`chat`, `moderation`, `notifications`). See [BACKEND-ALIGNMENT.md](BACKEND-ALIGNMENT.md) for current integration status across `assignX-backend`, `assign-X`, `Dolancer`, and `Dolancer-backend`.

**How to use this file**
1. Implement an endpoint so it returns the shapes in `src/types/domain.ts` (snake_case, PRD section 17 names).
2. Replace the `call(...)` in `src/api/portal.ts` with the real request.
3. Use `src/demo/db.ts` as the reference behaviour. Each mutation there enforces the same gates, transitions and side effects the real endpoint must enforce, with the PRD rule cited.

Money is integer minor units. Fields ending `_inr` are INR paise. `quote_amount` is minor units in `quote_currency`. Timestamps are ISO 8601 UTC.

## Endpoints

| Function | Endpoint | Who | Notes |
| --- | --- | --- | --- |
| `fetchProjects` | `GET /api/portal/queues/:queue` | All | Queue partitions must match `src/features/projects/queues.ts` |
| `fetchProject` | `GET /api/portal/projects/:id` | Scoped | 404 for anything outside the caller's scope, never 403 |
| `fetchMessages` | `GET /api/portal/projects/:id/messages?channel=` | Scoped | Includes held and removed messages for staff (FR-CH-012) |
| `fetchHeld` | `GET /api/portal/queues/moderation` | All | Supervisor: own projects only |
| `fetchDoers`, `fetchDoer`, `fetchDoerProjects` | `GET /api/portal/doers[/:id[/projects]]` | Supervisor, QQD | |
| `fetchTickets`, `fetchTicket` | `GET /api/portal/tickets`, `/tickets/:id` | Support, QQD; supervisor own projects | Built (0183) |
| `fetchVerification` | `GET /api/portal/doers?view=verification` | QQD, Supervisor | |
| `fetchRefunds` | `GET /api/portal/refunds` | QQD | |
| `fetchTraining` | `GET /api/portal/training` | QQD | |
| `fetchRateBands` | `GET /api/portal/rate-reference` | QQD | Config table from AdminX |
| `fetchLedger` | `GET /api/portal/ledger` | QQD | Append-only |
| `fetchActivity`, `fetchNotifications`, `fetchOperators` | `GET /api/portal/activity`, `/notifications`, `/people?kind=operators` | All | |
| `sendQuote` | `POST /api/portal/projects/:id/quote` | QQD | Built (0173 `portal_send_quote`). Body: `amount` (INR paise), `currency` (`INR` only for now), `delivery_duration_hours`, `note`. The server splits it 33% doers, 33% supervisor, 34% AssignX and returns the three shares. 422 when deadline minus duration is past (FR-SV-005) or the currency isn't INR; 409 on the wrong status or the 3-quote limit. On an unpaid quote it updates it and posts "Your quote has been updated" |
| `reopenQuote` | `POST /api/portal/projects/:id/reopen-quote` | QQD | Built (0173 `portal_reopen_quote`). Unpaid quote, or one cancelled for expiry, back to the quote queue. `cron-middleware` cancels quotes 24h after expiry (PRD 6.8) |
| `fetchApplications`, `decideSupervisorApplication`, `updateApplicationChecks` | `/api/portal/supervisor-applications[/:id[/decide]]` | QQD only | ID check and interview required before approval (FR-SV-014) |
| `fetchTrainingModule`, `updateModule` | `GET /api/portal/training/:id`, `PATCH /training/:id/content` | QQD | Body is plain text; video links limited to YouTube, Vimeo, Loom |
| `fetchWorkspaceLogins`, `addWorkspaceLogins` | `GET/POST /api/portal/workspace-logins` | QQD | Pool of anonymous logins; one per doer per project |
| `assignSupervisor`, `reassignSupervisor` | `POST /api/portal/projects/:id/assign-supervisor`, `/reassign-supervisor` | QQD | Built (0175 `portal_assign_supervisor`). Body `supervisor_id`, plus `reason` on a reassign. Returns `{ active_projects, category_match }` for warnings. 409 on the wrong status or an already assigned project |
| `sendOffer` | `POST /api/portal/projects/:id/offer-doer` | Supervisor | Built (0177 `portal_offer_doer`). Body `doer_id`, `discipline` (portal slug), `payout_amount_inr` (paise), `scope_note`, `required_module_id`. Verified doers only, live project cap, one open offer per part, within the 33% doer share, expiry from `portal_config`. Returns `{ offer_id, doer_code, offer_expires_at, doer_share_left_paise }` |
| `withdrawOffer` | `POST /api/portal/offers/:id/withdraw` | Supervisor | |
| `openToPool`, `selfAssign` | `POST /api/portal/projects/:id/open-pool`, `/self-assign` | Supervisor | Only after 2 failed offers (FR-SV-008) |
| `setWorkingLink` | `POST /api/portal/assignments/:id/working-link` | Supervisor | Built (0178 `portal_set_working_link`). Body `working_link`. Approved workspace hosts only (`portal_config.workspace_hosts`), after the doer accepts. First link tells the client an expert is on the project; the doer gets the link and workspace login in the doer chat. Returns `{ first, workspace_login }` |
| `updateProgress` | `POST /api/portal/projects/:id/progress` | Supervisor | |
| `postSnapshot` | `POST /api/portal/projects/:id/snapshot` | Supervisor | Built (0180). Multipart `file` (PNG, JPEG, WebP or GIF, 15 MB) and `note`. While work is under way. Posted to the client chat |
| `sendMessage` | `POST /api/portal/projects/:id/messages` | Scoped | Never screened (PRD 13.4). Supervisor: both chats on own projects. QQD: client chat until a supervisor is assigned, never the doer chat. Support: client chat only. Read-only once completed or cancelled. Clients and doers post through `screen-message` instead |
| `recommendRefund` | `POST /api/portal/tickets/:id/recommend-refund` | Support | Built (0183). One per ticket, before approval |
| `updateTicket` | `PATCH /api/portal/tickets/:id` | Support, QQD | Built (0183). Status, priority, owner, category; closing needs a resolution |
| `resolveTicket` | `POST /api/portal/tickets/:id/resolve` | Support, QQD | Built (0183) |
| `escalateToSupport` | `POST /api/portal/projects/:id/escalate` | Supervisor | Built (0183) |
| `addDeliverable` | `POST /api/portal/projects/:id/attachments` | Supervisor | Built (0180). Multipart `file` and `kind` (`deliverable` or `quality_report`). Final checks only. Type checked from the bytes; 100 MB |
| `removeAttachment` | `POST /api/portal/projects/:id/attachments/:fileId/remove` | Supervisor | Built (0180). Deliverables and reports only, during final checks |
| `moderateMessage` | `POST /api/portal/messages/:id/moderate` | Supervisor (own), Support, QQD | |
| `saveQc` | `PATCH /api/portal/projects/:id/qc` | Supervisor | Built. Final checks only. The server decides `completed_at` from the category checklist |
| `addDeliverable`, `removeAttachment` | `POST /api/portal/projects/:id/attachments[/:aid/remove]` | Supervisor | Scan before available (NFR-016) |
| `deliver` | `POST /api/portal/projects/:id/deliver` | Supervisor | Built (0180 `portal_deliver`). Needs a complete QC, a deliverable and, for writing, the originality report. Frees doer slots |
| `sendBack` | `POST /api/portal/projects/:id/send-back` | Supervisor | Built (0180 `portal_send_back`). `reason` at least a sentence. QQD alerted at the third |
| `releasePayout` | `POST /api/portal/projects/:id/release-payout` | Supervisor | Only 14 days after delivery |
| `submitOwnWork` | `POST /api/portal/projects/:id/submit-own-work` | Supervisor | Built (0180). Self-assigned projects only |
| `respondToFlag` | `POST /api/portal/projects/:id/flags/:flagId/respond` | Supervisor | Built (0183). Posted in the client chat |
| `replaceDoer` | `POST /api/portal/assignments/:id/replace` | Supervisor | Silent to the client; frees the doer's slot; revoke workspace access |
| `fetchProjectHistory` | `GET /api/portal/projects/:id/history` | Scoped | Every action on the project |
| `decideLiability` | `POST /api/portal/refunds/:id/liability` | Supervisor | Built (0183). `liability_decision`, `reason`, `partial_payout_inr`. Applied to each doer's payout |
| `executePayout` | `POST /api/portal/payouts/:projectDoerId/execute` | QQD | Built (0181). After approval or silent release. PAN, payout method and block checks, cumulative financial-year 194J TDS, then a RazorpayX transfer. Returns gross, TDS, net and status; a failure (502) stays queued to retry with the same amounts |
| `paySupervisor` | `POST /api/portal/projects/:id/pay-supervisor` | QQD | Built (0181). The supervisor's 33% share, same checks and TDS (own rate setting); wired on DisbursementPage |
| `fetchDisbursements` | `GET /api/portal/queues/disbursement` | QQD | Built (0181 `portal_disbursement_queue`). Lines per doer with gross, year-to-date, TDS, net and status, plus `supervisor_line`, margin and reserve |
| `fetchPayoutAttention` | `GET /api/portal/payouts/attention` | QQD | Built (0184 `portal_money_attention`). Failed payouts, payouts/refunds stuck mid-send, and reserve totals |
| `executeRefund` | `POST /api/portal/refunds/:id/execute` | QQD | Built (0183). Needs the fault decision; refunds through Razorpay, returns credits, issues a credit note; 504 when Razorpay doesn't answer (check before retrying) |
| `resolveStuckRefund` | `POST /api/portal/refunds/:id/resolve-stuck` | QQD | Built (0184 `portal_resolve_stuck_refund`). Confirms whether a mid-send refund settled (`rfnd_...`) or returns it to the queue |
| `recordDocumentCheck`, `assignOnboarding`, `decideVerification` | `/api/portal/doers/verification/:id[...]` | QQD, Supervisor (assigned) | |
| `createModule`, `setModuleState` | `POST/PATCH /api/portal/training[/:id]` | QQD | |
| `replyTicket` | `POST /api/portal/tickets/:id/entries` | Support, QQD | Built (0183). `body`, `internal`. Internal notes never reach the requester |
| `setOnDuty`, `markNotificationRead` | `POST /api/portal/me/duty`, `/notifications/read` | All | |

Money endpoints (`executePayout`, `executeRefund`, `sendQuote`) must accept an `Idempotency-Key` header and return the original result on a repeat, so a retried request can never pay twice.

## Gaps between the PRD and the current Supabase schema

The current backend (`D:/Giithub/assign-x/supabase`, migrations 0001 to 0170) implements a different supervisor model than the PRD. The portal is built to the PRD. These need a decision or migration before the portal can go live.

| # | Area | Schema today | Portal and PRD need |
| --- | --- | --- | --- |
| 1 | Roles | `user, supervisor, doer, admin` | Add `qqd` and `support` segments, appointed from AdminX |
| 2 | Quoting | Supervisor claims from a pool, then `submit_quote` | QQD quotes. Supervisor is assigned by QQD after payment |
| 3 | Statuses | 10: submitted, claimed, quoted, paid, in_progress, in_review, delivered, approved, cancelled, draft | 7: awaiting_quote, awaiting_payment, in_progress, in_review, delivered, completed, cancelled. Map or migrate |
| 4 | Doer assignment | Doers self-claim paid work from `doer_pool` | Supervisor offers with a 2 hour expiry; open pool only after 2 failed offers. Dolancer needs an offer accept and decline screen |
| 5 | Multi-doer | One `projects.doer_id` | `project_doers` join table with per-doer payout, scope, working link, liability |
| 6 | Working link | Doer sets it (`set_working_doc`) | Supervisor sets it in a company workspace. Remove the doer RPC |
| 7 | Held messages | No message state, no screening | `messages.state`, `held_reason`, moderation RPC, AI screening that fails closed |
| 8 | Categories | Includes `cyber_security`, lacks AI and Marketing | 8 PRD categories, defined in config, no cyber security |
| 9 | QC | 5 generic checklist keys | Category checklists, deliverable file required, originality report for writing |
| 10 | Revisions | No cap | 3 free, then a paid re-quote |
| 11 | Flags | Generic `flags` table, admin resolves | 3 per project, escalation chain, third flag opens a Support ticket |
| 12 | Quote expiry | Fixed 72 hours | Deadline minus delivery duration; none without a deadline |
| 13 | Auto-approve | 7 days | 14 days of silence releases the payout; the client side stays unapproved |
| 14 | Payouts | Admin `release_payout`; supervisor commission per project | QQD executes per doer with cumulative FY TDS, 10% reserve, retry queue. Project manager decision (2026-12-01): supervisors get 33% of each quote, doers share 33%, AssignX keeps 34% |
| 15 | Refunds | Admin, full only | Support recommends, QQD executes, partial allowed, liability decision per project |
| 16 | Tickets | Subject and category only | `SUP-000123` reference, priority, SLA, owner, internal notes, resolution, refund recommendation |
| 17 | Client identity | Supervisor sees only a uuid | Staff need display name, segment, country and currency |
| 18 | Capacity | None | Supervisor load and on-duty state for assignment |
| 19 | Verification | Admin KYC | QQD document check, then a supervisor identity call |
| 20 | Training | Claim is blocked until lessons are done | Never a platform gate; optional per-project requirement only |
| 21 | Notifications | No event for paid, doer accepted, submitted | Add those three; fix the `late_delivery` link |

## Coordination with the other pillars

- **Dolancer** shows the supervisor as a role. The portal sends the supervisor's first name only to doers (PRD 10.5).
- **Client app** must show the supervisor and QQD as "Coordinator" and each doer as "[Discipline] Expert". The current client redesign shows a named supervisor with a photo and email; that conflicts with PRD 4.3 and needs a product decision.
- **Client app** models projects as multi-milestone with per-milestone payment. The PRD and this portal use one fixed quote paid in full. Decide before wiring payments.
