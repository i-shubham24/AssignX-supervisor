# Supervisor Portal: asks for the backend

Short list of what the portal needs that no ticket in `documentation/backend-audit/backend-tickets.md` covers yet, or covers differently. Each ask names the ticket it belongs to. The portal sends exactly the ticket shapes today (`src/api/contract.ts`); every call below fails as "not connected yet" in live mode and sends no request until the ask is settled.

Last updated 2026-12-24 (checked against `assignX-backend` main at 78eb657).

## Money and security

| Ask | Ticket | What the portal needs |
| --- | --- | --- |
| ASK-PO-001-step-up | PO-001 | A payout step-up check. Proposed: `POST /api/v1/auth/step-up { purpose: "payout_execute", code }` returns `{ stepUpToken, expiresAt }` (5 minutes, single use, bound to the user and purpose). `POST /portal/payouts/:payoutId/execute` and `/retry` require header `X-Step-Up-Token`, and the refund execute (RF-001) the same. Until this exists the portal keeps Pay and Retry off in live mode and never calls a step-up route. |
| ASK-PO-001-supervisor | PO-001 | Supervisor pay per project (the 33% share). PO-001 lists doer payouts only. Need the supervisor line in the list item and an execute route, or a decision that supervisors are paid by another run. |
| ASK-PO-003-read | PO-003 | QQD read of reserve totals (held, released, next release). `GET /admin/reserve` is admin only, so the payout screen shows no reserve totals in live mode. |
| ASK-RF-001-stuck | RF-001 | Resolving a refund that is stuck at the gateway: `POST /portal/refunds/:id/resolve { wentThrough, razorpayRefundId }`. |
| ASK-RF-003-manual | RF-003 | Recording a chargeback by hand (when the webhook is missed) and reading the evidence pack for a project, not only by chargeback id. |
| ASK-AX-003-ledger-rows | AX-003 | The ledger as rows (type, project code, amount, currency, INR, FX rate, actor, provider ref, created at), not only totals, for the QQD ledger page. |
| ASK-PAY-003-reissue | PAY-003 | Reissuing an invoice from a complaint ticket. |

## Projects and quotes

| Ask | Ticket | What the portal needs |
| --- | --- | --- |
| ASK-PRT-001-detail | PRT-001 | A staff project detail: `GET /portal/projects/:id` with brief, answers, attachments, doers, quote, flags and QC. Live mode opens chats only until then. |
| ASK-QT-001-category | QT-001 | Recategorising a project in the quote queue: `PATCH /portal/projects/:id/category { category, reason }`. |
| ASK-QT-003-requeue | QT-003 | Sending an unpaid or expired quote back to the quote queue. Keep `created_at`, set `requeued_at`, run the quote SLA from `requeued_at`, and audit it. |
| ASK-PRJ-006-change-quote | PRJ-006 | Pricing a paid change request (PRD 9.4). The `change_requests` table exists; the portal needs `POST /portal/projects/:id/change-requests/:crId/quote { amountMinor, deliveryDurationHours, note }`. It must never touch the original quote, split or status, must not expire with the quote sweep, and must be audited. |
| ASK-PRT-004-own-work | PRT-004 | Sending self-assigned work to quality check: `POST /portal/projects/:id/submit-own-work`. |
| ASK-PRT-006-pool | PRT-006 | Adding workspace identities to the anonymous pool. |
| ASK-PRT-008-items | PRT-008 | The body of `POST /portal/projects/:id/qc/items` (custom checks for "Something else"). Proposed `{ label }` returning `{ key, label }`. |
| ASK-PRT-009-report-delete | PRT-008, PRT-009 | Deleting a quality report before delivery (deliverables have a delete route; reports do not). |
| ASK-PRT-005-answers | PRT-005 | Confirm `answers` may be an empty list: the portal does not edit redacted answers yet. |
| ASK-SUP-003-expedite | SUP-003 | Expediting a project from a complaint ticket. |
| ASK-CH-held-status | CH (chat) | Add `status` to the project in `GET /portal/messages/held`. The portal now copes without it (status shows as unknown). Main (78eb657) still selects `{ id, projectCode, title, category }` only. |

## People, training, audit

| Ask | Ticket | What the portal needs |
| --- | --- | --- |
| ASK-PRT-003-doer-projects | PRT-003 | A doer's projects for the doer profile: `GET /portal/doers/:id/projects`, scoped to the caller. |
| ASK-PRT-014-partial | PRT-014 | Saving per-document ticks before the decision. Today PRT-014 records the document check as one decision with the onboarding supervisor, so the portal hides its "Save check" button in live mode. |
| ASK-PRT-015-applications | PRT-015 | Supervisor applications: list, and saving "ID checked" and "interview done" before verify. |
| ASK-PRT-015-status | PRT-015 | Rejecting an application and revoking a staff account (status values for `PATCH /portal/staff/:id`). |
| ASK-PRT-015-phone | PRT-015 | Is `phoneE164` required? The appoint form does not collect it, so the portal leaves it out. |
| ASK-PRT-016-unpublish | PRT-016 | Moving a published module back to draft. |
| ASK-PRT-001-duty | PRT-001 | An on-duty toggle for staff. |
| ASK-AX-005-conduct | AX-005, DO-011 | Warnings and suspensions from QQD. DO-011 covers level changes only, which the portal now sends. |
| ASK-FND-005-portal-audit | FND-005 | Reading the audit log, the activity feed and a project's history from the portal. |
| ASK-NT-006-staff | NT-006 | `GET/PUT /users/me/notification-preferences` is client only today. Staff need it with `{ email, whatsapp, push }`. In-app stays on and is not sent. Main (78eb657): `@Roles(CLIENT)`, so staff get 403, and the body is `{ milestoneNotify, supervisorMessageNotify, paymentInvoiceNotify, weeklyDigestNotify, notifyEmail, notifyPush, whatsappOptIn }` on the client profile. The portal turns the 403 into "not connected yet" on the settings page. |

## Quality oversight (client requests, 2026-12-20)

These work fully in demo mode. In live mode each call fails as "not connected yet" and sends no request.

| Ask | Ticket | What the portal needs |
| --- | --- | --- |
| ASK-QA-000-allot-gate | PRT-002 | Confirm `POST /portal/projects/:id/assign-supervisor` rejects a project with no captured payment (`paid_at` null) and rejects a supervisor whose status is suspended or removed. The portal already blocks both on screen. Add `status` (`active`, `suspended`, `removed`), `strikeCount` and `phoneE164` to the PRT-002 supervisor list. |
| ASK-QA-001-quality | AX-005 | `GET /portal/quality/people` returning, per supervisor and per doer: rating, project count, projects the client sent back, rejection rate, strike count, status, conduct log, and reviews received. `POST /portal/staff/:id/conduct { action: "rule_break" \| "suspended" \| "removed" \| "restored", reason }` for supervisors and `POST /portal/doers/:id/conduct { action: "rule_break", reason }` for doers (QQD only, audited). |
| ASK-QA-002-recheck | PRJ (revisions) | Count client rejections per project (`clientRejectionCount`) and set `qualityRecheckAt` when it reaches 2. `GET /portal/quality/recheck` lists flagged projects with supervisor and doers; `POST /portal/projects/:id/quality-recheck/clear { note }` clears it (QQD, audited). |
| ASK-QA-003-escalation | SUP | A supervisor reports doer misconduct: `POST /portal/projects/:id/escalations { projectDoerId, reason, callRequested }`, notifying QQD at once (in-app plus WhatsApp or call when `callRequested`). `GET /portal/escalations` (QQD all, supervisor own) returns the supervisor's phone. `POST /portal/escalations/:id/resolve { note }`. |
| ASK-QA-004-language | CH (chat) | Abusive-word flagging on chat messages, without blocking. Store `{ messageId, projectId, channel, senderLabel, maskedWords, maskedBody, createdAt }` and serve `GET /portal/messages/language-flags` to QQD. The word list is in `src/lib/bad-words.ts`; the server should own the list and the masking. The chat already marks flagged messages on screen in live mode. |
| ASK-QA-005-supervisor-training | PRT-016 | Supervisor-audience training: `PUT /portal/training/:id/assignees { supervisorIds }` (QQD), `GET /portal/training/mine` (supervisor: published modules for supervisors or both, with `assignedToMe` and `doneByMe`), and `POST /portal/training/:id/complete` (supervisor). |
| ASK-QA-006-supervisor-reviews | PRT (ratings) | Doers' reviews of the supervisor after a project (`stars`, `note`) on the project detail and in ASK-QA-001. The doer side lives in Dolancer. |
| ASK-QA-007-resume-review | DOER (onboarding) | Doers send a resume (PDF, JPG or PNG, 5 MB max, type checked by content and virus scanned) and/or up to 3 https portfolio links after the ID step. `GET /portal/doers/resume-reviews?status=pending` returns `{ id, doerId, doerCode, fullName, submittedAt, file: { id, name, mimeType, sizeBytes } \| null, links, status }` (QQD only). `POST /portal/doers/:id/resume-review { decision: "approved" \| "changes", note }`, note required for `changes` and shown to the doer (QQD, audited). `GET /portal/doers/resume-reviews/:id/file-url` returns a short-lived signed https URL; the portal opens it in a new tab and never embeds it. |

## assignX-backend main check (2026-12-24, commit 78eb657)

What the portal uses on main today, all under `/api/v1` with `Authorization: Bearer`:

- Auth: `POST /auth/request-code { email, purpose: "LOGIN" }`, `POST /auth/verify-code { email, code, purpose }`, `POST /auth/2fa/validate { email, code, tempToken }`, `GET /auth/me`, `POST /auth/refresh { refreshToken }`, `POST /auth/logout { refreshToken }`. The portal no longer sends an empty refresh or logout body (main answers 400 to that).
- Chat: `GET /projects/:id/chat`, `GET /projects/:id/messages` and `/internal-messages` (`?limit=` 1 to 100, `&before=<nextCursor>`), `POST` to both with `{ body, clientMessageId, attachmentIds? }`, `POST /projects/:id/chat/attachments` (multipart `file`), attachment `downloadPath`, `GET /chat/inbox`, `POST /projects/:id/chat/read { channel, lastReadMessageId }`.
- Moderation: `GET /portal/messages/held?limit=100`, `POST /portal/messages/:id/moderate { action }`, and the bulk `POST /portal/messages/moderate { action, ids }` (50 ids per call; the portal splits larger selections).
- Notifications: `GET /notifications`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`.
- Socket.IO `/chat` with `auth: { token }`: `chat:join`, `chat:leave`; listens to `message:new`, `message:updated`, `message:removed`, `moderation:held`, `moderation:resolved`, `moderation:overdue`, `project:updated` (`{ projectId }`), `notification:new`, `chat:read`, `chat:error`.

Every `/portal/*` route in `src/api/contract.ts` other than the moderation routes above is missing on main and answers `404 Cannot <METHOD> /api/v1/portal/...`. The portal shows those screens as "not connected yet" and stops polling them. Until PRT-001 lands, the project lists are filled from `GET /chat/inbox` as chat-only projects (supervisor: assigned projects; QQD: pre-payment projects; Support: none), with real unread counts.

| Ask | Ticket | What the portal needs (and what main does now) |
| --- | --- | --- |
| ASK-AUTH-otp-2fa | AUTH | `POST /auth/verify-code` issues tokens even when the account has two-factor on, so the portal's authenticator step never runs for email-code sign-in. Staff accounts need the same `{ requires2FA, tempToken }` challenge that `/auth/login` returns. |
| ASK-AUTH-surface | AUTH | `verify-code` has no surface or expected-role check, so a client or doer email gets a full session from the staff sign-in page. The portal refuses it on screen, but the session exists. Proposed: optional `expectedRoles: ["QQD", "SUPERVISOR", "SUPPORT"]` on `request-code` and `verify-code`, refused before tokens are issued. |
| ASK-AUTH-cookie | AUTH, NFR-011 | Main is Bearer only: refresh and logout read the refresh token from the body, and no cookie is set. The portal keeps the access token in memory and the refresh token in sessionStorage until httpOnly cookies exist. |
| ASK-PRT-001-me | PRT-001 | `GET /portal/me` is missing (404); the portal falls back to `GET /auth/me`, which has no `categories`, `onDuty`, `isLead` or active project count. |
| ASK-PRT-001-queues | PRT-001 | `GET /portal/queues/:queue` is missing. The portal lists projects from the chat inbox meanwhile, so every row is chat-only (no quote, deadline, doers or actions). Support has no project list at all. |
| ASK-SUB-001-config | SUB-001 | `GET /config/categories` is missing (404); the portal uses its built-in category list. |
| ASK-CH-held-paging | CH (chat) | `GET /portal/messages/held` returns `total` but no cursor or offset; the portal reads the oldest 100 (the maximum). A queue longer than 100 needs `before` or `page`. |
| ASK-NT-seed-staff | NT | `notifications.service` creates sample client notifications (links such as `/work`) for any account that has none, staff included. The portal hides links that are not portal pages, but staff still see the sample text. Seed only in demo data, never for staff. |

## Contract differences to agree

| Ask | Ticket | Difference |
| --- | --- | --- |
| ASK-PRT-006-vs-SP-28 | PRT-004, PRT-006 | The PRD flow (and the demo store) needs a working link before an offer is sent. PRT-004 has no link field and PRT-006 sets the link after acceptance. Live mode follows the tickets. Needs a product decision. |
| ASK-PRT-008-scores | PRT-008 | Originality and AI-score percentages are not in the QC body. The portal keeps them in the uploaded report only. |
