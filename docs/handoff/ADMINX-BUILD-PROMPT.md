# Prompt: build AdminX (founder console)

Copy everything below the line into a new Antigravity chat. Attach the PRD PDF (`AssignExperts-Platform-PRD-v1.pdf`) to the same chat.

---

You are building **AdminX**, the founder-level control console of the Assign Experts platform. Read this whole brief before writing any code. Then read PRD sections 2, 4, 5, 12, 14, 15, 17, 18.6, 19, 20 and 24 in the attached PDF. The PRD is the spec. Where this brief and the PRD differ, this brief wins only on the points listed under "Decisions that override the PRD".

## 1. The platform in one page

Assign Experts Private Limited runs a managed service. A client describes a task, a coordinator sets one fixed price, the client pays in full, a supervisor picks a vetted expert (the "doer"), oversees and quality-checks the work, and delivers it. The client never sees who did the work. The doer never sees who the client is. It is not a marketplace, not a bidding site, and not an academic service.

There are four surfaces (four "pillars") and one shared backend:

| Pillar | Users | Repo | State today |
|---|---|---|---|
| **AssignX** (client app + marketing site) | Clients | `github.com/nitin612/assign-X` | React + Vite. Partly wired to the backend. |
| **Dolancer** (doer app, separate brand) | Doers (experts) | `github.com/i-shubham24/Dolancer` | React + Vite. Demo data plus some live calls. |
| **Supervisor Portal** (internal ops) | QQD, Supervisors, Support | `github.com/i-shubham24/AssignX-supervisor` | React 19 + Vite + Tailwind v4. Full demo mode, partial live mode. |
| **AdminX** (this build) | Founder and Admins | new repo (see section 6) | Not started. |
| **Backend** (shared) | All of the above | `github.com/nitin612/assignX-backend` | NestJS 11 + Prisma 6 + PostgreSQL + Socket.IO. Prefix `/api/v1`. Swagger at `/api/v1/docs`. Owned by another team: **do not edit it.** |

Roles (one `users` table with a role field): `CLIENT`, `DOER`, `SUPERVISOR`, `QQD`, `SUPPORT`, `ADMIN`, `FOUNDER`.

- **QQD** (Quoting, Quality and Disbursement) works in the Supervisor Portal. Sets quotes, assigns supervisors, verifies doers, executes payouts and refunds. Only the founder or an admin can appoint a QQD, and every money movement QQD makes must be logged.
- **Supervisor** runs assigned projects: picks doers, sets the working link, QC, delivery.
- **Support** handles complaints and tickets.
- **Admin** sees everything, edits configuration, bans users.
- **Founder** is root and is the only one who appoints QQD and Admin.

Project lifecycle, seven statuses (PRD 17.4): `awaiting_quote` → `awaiting_payment` → `in_progress` → `in_review` → `delivered` → `completed`, plus `cancelled` (with a reason: client_cancelled, quote_expired, support_cancelled, refunded). Each live project sits in exactly one queue with an SLA (PRD 5.2): quote queue 30 min, supervisor assignment 15 min, doer sourcing 2 h, active work until the deadline, QC 4 h, disbursement 24 h after approval. A stalled-project monitor runs every 15 minutes.

**AdminX does not run day-to-day work.** It observes the business, configures it, and intervenes (PRD 12 intro). If a screen you are about to build lets an admin quote, assign, QC, deliver or chat, stop: that belongs in the Supervisor Portal.

## 2. Decisions that override the PRD

The project manager made these decisions. Build to them, and show where the PRD differs in a small "Notes" line, never by silently mixing the two:

1. **Revenue split per project: 33% supervisor, 33% doer pool, 34% AssignX**, on the full quote. This replaces PRD 2.4 (doer cut 35/45/55% by level, company keeps 45 to 65%) and the PRD's salaried supervisors. The doer pool is shared by all doers on a project. So in P&L:
   - "Doer cost" = sum of gross doer payouts before TDS (as PRD 12.2).
   - Add a line **"Supervisor share"** = sum of supervisor 33% payouts. The PRD's "Salaries" line stays, but only for QQD, Support and other fixed staff, entered manually per period.
   - The PRD 12.2 NOTE about margin by doer level falling from 65% to 45% no longer applies. Keep the "by doer level" breakdown (level mix still matters for quality and speed), but label it "Margin by doer level".
2. **INR only for now.** Quotes, payouts and reports are in INR. Keep the data model currency-aware (amount in minor units + currency code + INR equivalent + FX rate), because the PRD's 7 currencies come back later. Show a currency breakdown only when more than one currency exists in the data.
3. **TDS (194J) threshold is ₹50,000** per doer per financial year (changed from ₹30,000 from FY 2025-26). TDS is 10% on cumulative FY payments once over the threshold.

Everything else in the PRD applies as written.

## 3. What AdminX must do (PRD 12)

Requirements you must meet:

| ID | Requirement | Priority |
|---|---|---|
| FR-AX-001 | Complete project ledger with full lifecycle and money history | P0 |
| FR-AX-002 | P&L with breakdowns by category, supervisor, currency, urgency, doer level (and acquisition source) | P1 |
| FR-AX-003 | Only the founder appoints or revokes QQD and Admin | P0 |
| FR-AX-004 | Append-only audit log of every privileged action | P0 |
| FR-AX-005 | All business configuration editable without a code release | P0 |
| FR-AX-006 | Removing a doer triggers payout of their outstanding cleared balance | P0 |
| FR-AX-007 | Financial exports for reconciliation, TDS and GST | P1 |
| FR-AX-008 | Overview surfaces queue SLA breaches | P1 |

### Screens

Build these as left-nav sections. Desktop only, minimum width 1280px (PRD 20.5).

1. **Overview** (FR-AX-008)
   - Projects by status (7 statuses), as counts with text labels.
   - Queue health: one row per queue (quote, assignment, sourcing, active, QC, disbursement, held messages, support) with count, number breached, oldest age, SLA target.
   - SLA breaches list: project code, queue, how long over, who it escalated to. Click through to the project in the ledger.
   - Revenue today and this month (captured, INR).
   - Live alerts from PRD 21.5 (identity exposure, webhook failures, held queue older than 30 min, disbursement older than 24 h, no progress for 48 h, file scan backlog).
   - Stalled projects: any project in no queue is an alert.

2. **Profit and loss** (FR-AX-002)
   - Period picker (month, quarter, financial year April to March, custom).
   - Lines (PRD 12.2 adjusted by decision 1): Gross revenue, Refunds, Net revenue, Doer cost, Supervisor share, Payment processing (Razorpay + RazorpayX fees), Chargebacks, Credits redeemed, Gross margin, Salaries (manual), Other operating costs (manual), Net margin.
   - A form to enter salaries and other costs per period (audited).
   - Breakdown tabs: Category, Supervisor, Currency, Urgency tier, Doer level, Acquisition source. Each row: projects, gross revenue, doer cost, margin, margin %.
   - Charts: margin trend by month, margin % by category.
   - QQD may see per-project margin only; company P&L is Admin and Founder only (PRD 4.2 "View P&L: QQD partial").

3. **Projects (ledger)** (FR-AX-001)
   - Searchable, filterable table of every project: code (AX-000123), category, status, client (internal view), supervisor, quote, paid, refunded, doer cost, supervisor share, margin, created, updated.
   - Project detail: full timeline of events and status changes, every quote version (quotes_history), every transaction (payment, refund, payout, reserve hold and release, credits), invoices and credit notes, doers on the project with their payout and TDS, flags, tickets, ratings, and the audit entries for this project.
   - AC-01: after each step of the golden path the margin shown must be correct.
   - Read-only. AdminX does not edit projects.

4. **People**
   - One directory of every client, doer and staff user: name, email, phone, role, status (active, suspended, removed), joined, last active, projects, money totals, flags, tickets.
   - Person detail with history. Opening PII (PAN, bank details) is logged as an audit event.
   - Search by email, phone, doer code or project code.

5. **Roles** (FR-AX-003)
   - List staff by role.
   - Appoint: email, full name, phone, role (QQD, ADMIN, SUPERVISOR, SUPPORT), reason.
   - Revoke: reason required; the account is suspended and sessions revoked, never deleted.
   - **Only the founder** sees the appoint and revoke controls for QQD and ADMIN. Admin can view the list. (QQD appoints Supervisors and Support from the Supervisor Portal.)
   - A client's or doer's email can never be promoted: the same email or phone cannot exist under two roles (cross-surface identity block). Show the backend's 409 as plain text.
   - Never allow revoking the last founder.

6. **Bans and blacklist** (PRD 12.3, FR-AX-006)
   - Actions per user: suspend, remove, reinstate. Reason required. Admin and Founder only.
   - Before confirming, show the effect in plain words:
     - Suspend client: can't submit new tasks; existing projects continue; can still sign in.
     - Remove client: access revoked; active projects go to Support to refund or complete.
     - Suspend doer: no new offers; active projects continue; balance still paid.
     - Remove doer: access revoked; PAN, phone and bank hashes go on the blacklist; **outstanding cleared balance is paid out**; active projects go back to their supervisors for reassignment.
   - For a doer removal, show the outstanding balance that will be paid, and after the action show the queued payout.
   - Blacklist screen: list entries (hash type, reason, date, who added), add a manual entry, remove an entry (audited). Never show raw PAN, only masked values.
   - Staff are not banned here; use Roles → Revoke.

7. **Configuration** (FR-AX-005)
   Every item editable without a deploy, validated, versioned, and audited with before/after:
   - Rate reference: category, scope band, currency, low, typical, high (used by QQD when quoting; never client-visible).
   - Doer levels: thresholds (projects completed, rating) for Level 1, 2, 3. Show the PRD's percentage fields as read-only "Not used: split is 33/33/34" until the PM says otherwise.
   - Revenue split: 33 / 33 / 34 (editable by Founder only, with a confirm).
   - Referral amounts: client credit amount, doer cash bonus (₹100 to ₹200).
   - Credit cap: 30% of a quote.
   - Urgency tiers and guidance: standard, express, urgent.
   - SLA targets and escalation times per queue (PRD 5.2).
   - Categories and question sets. The PRD 3.3 list is the source of truth: Writing & Content, Design, Creative & Media, IT & Software, AI Agents & Automations, Marketing, Research & Business, Something Else. Each has a slug, label, client-facing expert label (Writing Expert, Design Expert, Media Expert, Development Expert, Automation Expert, Marketing Expert, Research Expert, Expert), and its question set. Adding a category must not need a release.
   - TDS settings: rate 10%, threshold ₹50,000.
   - Reserve: 10% of margin held 90 days.
   - Each key shows its version history and who changed it. Saving uses optimistic concurrency (send the version you edited; on 409 show "Someone changed this. Reload to see their version.").

8. **Analytics**
   - Funnel from server data for each brand separately: drafts started, submitted, quoted, paid, delivered, approved, with drop-off and median time per step.
   - Acquisition, conversion and retention (repeat clients) by month.
   - AssignX and Dolancer stay separate: no combined user identifiers (PRD 21.1). No project descriptions, titles, messages or file names in any analytics view.
   - Link out to the third-party analytics dashboards; do not embed session recordings.

9. **Audit log** (FR-AX-004, PRD 12.4)
   - Table: time, actor (name and role), action, target, before → after diff, IP.
   - Filters: actor, role, action type, target type, target id, date range. Cursor paging.
   - Logged: every privileged action, every money movement (quote set, payment captured, refund, payout, reserve movement), every role change, every moderation decision, every config change.
   - **Read-only. There is no edit or delete anywhere, for anyone, including the founder.**

10. **Financial exports** (FR-AX-007)
    - Types: ledger, TDS (per doer per quarter, for 26Q), GST (invoice rows: B2B with GSTIN, B2C, exports), reconciliation (Razorpay settlements vs transactions), payouts, invoices, audit.
    - Date range, CSV or XLSX.
    - Large exports run as a job: show progress, then a download link.
    - Exports with PAN are logged as a PII export.
    - Totals must equal the P&L for the same period.

## 4. Backend contract

The backend team's own audit already proposes the AdminX endpoints (tickets AX-001 to AX-010 in `assignX-backend/documentation/backend-audit/backend-tickets.md`). **None of them exist yet.** Build against these shapes:

| Screen | Endpoint(s) |
|---|---|
| Overview | `GET /api/v1/admin/overview` → `{ projectsByStatus, queues: [{queue, count, breached, oldestAgeMinutes}], slaBreaches: [{projectCode, queue, breachedAt, escalatedTo}], revenue: {todayInrMinor, monthInrMinor}, alerts: [{severity, type, since}] }` |
| P&L | `GET /api/v1/admin/pnl?from=&to=&groupBy=category\|supervisor\|currency\|urgency\|doerLevel\|acquisitionSource` → `{ period, totals: {grossRevenue, refunds, netRevenue, doerCost, paymentProcessing, chargebacks, creditsRedeemed, grossMargin, salaries, otherOpex, netMargin}, breakdown: [{key, grossRevenue, doerCost, grossMargin, marginPct, projects}] }`; `PUT /api/v1/admin/pnl/manual-entries` `{ period, salariesInrMinor, otherOpexInrMinor }`. Ask the backend team to add `supervisorShare` to totals and breakdown (decision 1). |
| Ledger | `GET /api/v1/admin/ledger?q=&status=&category=&from=&to=&page=`; `GET /api/v1/admin/ledger/:projectId` → `{ project, events, quotes, transactions, payouts, refunds, reserve, invoices, audit }` |
| People | `GET /api/v1/admin/people?role=&status=&q=&page=`; `GET /api/v1/admin/people/:userId` |
| Roles | `POST /api/v1/admin/roles` `{ action: appoint\|revoke, email, fullName, phoneE164, role, reason }` → 403 / 409 (cross-surface) / 422 (last founder) |
| Bans | `POST /api/v1/admin/ban` `{ userId, action: suspend\|remove\|reinstate, reason }`; `GET/POST /api/v1/admin/blacklist`; `DELETE /api/v1/admin/blacklist/:id` |
| Config | `GET /api/v1/admin/config`; `GET /api/v1/admin/config/:key/history`; `PUT /api/v1/admin/config/:key` `{ value, expectedVersion }` → 400 / 409 |
| Audit | `GET /api/v1/admin/audit?actorId=&action=&targetType=&targetId=&from=&to=&cursor=&limit=100` → `{ items: [{id, at, actor: {id, name, role}, action, target: {type, id}, before, after, ip}], nextCursor }` |
| Exports | `GET /api/v1/admin/exports/:type?from=&to=&format=csv\|xlsx` → file, or `202 { exportId }` then poll the job |
| Analytics | `GET /api/v1/admin/analytics/funnel?from=&to=&brand=assignx\|dolancer` |

What exists in the backend today and you can use now:
- Auth: `POST /auth/request-code` `{email}`, `POST /auth/verify-code`, `POST /auth/login`, `POST /auth/2fa/validate` `{email, code, tempToken}`, `POST /auth/refresh` `{refreshToken}` → `{accessToken}`, `POST /auth/logout` `{refreshToken}`, `GET /auth/me`.
- Health: `GET /health`.
- The Prisma schema already has `AuditLog` (actorId, role, action, targetType, targetId, beforeJson, afterJson, ip, createdAt) and `Config` (key, value JSON, updatedById, updatedAt), plus payments, ledger, payouts, TDS, reserve and refund models. Read `prisma/schema.prisma` to match field names.
- Global `ValidationPipe` with `whitelist` and `forbidNonWhitelisted`: never send fields the DTO doesn't declare, or you get a 400.
- CORS allows only listed origins (`CORS_ORIGINS`). Ask the backend team to add the AdminX dev port and domain.

Known backend problems that affect AdminX (report, don't work around by weakening security):
- `POST /auth/register` accepts any role, so anyone can self-register as FOUNDER (their ticket FND/AUTH). AdminX must never offer sign-up; roles are only created through Roles → Appoint.
- `verify-code` currently skips 2FA. AdminX requires 2FA for every sign-in.
- PRD 4.2 says Admin can appoint QQD, but FR-AX-003 and 12.1 say founder only. Follow founder only and list it as an open question.

## 5. Rules you must follow

Security (PRD 20.2, these are requirements):
- Every permission is enforced by the server. Hiding a button is only a convenience. Still hide what the role can't do.
- Tokens: the PRD wants HTTP-only secure SameSite cookies (NFR-011). The backend issues bearer tokens today. Keep the access token in memory only, never in localStorage; keep the refresh token in sessionStorage at most, and list cookie auth as a backend ask.
- Email OTP + authenticator 2FA required. Short idle timeout (15 minutes) with a re-auth prompt before money or role actions.
- A resource you can't see is a 404, never a 403 (NFR-013). Show both the same way.
- No stack traces, internal ids or system detail in any error message.
- CSP, HSTS, X-Content-Type-Options, Referrer-Policy headers on the deployed app.
- AdminX should be reachable only from an IP allowlist or VPN where feasible (NFR-025). Put this in the deploy notes.
- Every destructive or money action needs a confirm dialog that states the effect, and a required reason.

Copy and UI:
- Plain, short, human copy. No em dashes, no emojis, no marketing tone, no spec jargon (no "FR-AX-003" in the UI).
- Never use the word "escrow". Client money is "held in the company account".
- Status is never shown by colour alone: every pill has a text label (NFR-032).
- Money is integer minor units (paise) end to end. Format at render only: `₹24,000`, Indian digit grouping. Never use floats for money.
- Dates in IST for display, UTC in data. Financial year is April to March.
- Skeleton loaders, designed empty states with a next action, designed error states with retry (PRD 20.6). Spring easing, respect `prefers-reduced-motion`.
- WCAG 2.1 AA: visible focus, full keyboard use, focus trapped in dialogs, form errors announced.

Privacy:
- Admins can see client and doer identities (they are internal), but PII screens (PAN, bank, documents) are masked by default and unmasking is audited.
- Never put PII in URLs or query strings. Search by email goes in a POST body or uses an opaque id.
- No analytics or session recording on any AdminX screen.

## 6. Tech and setup

Use the same stack and look as the Supervisor Portal so the four surfaces share one component library (PRD 20.6 "one component library across all four surfaces with role-scoped theming"):

- React 19, Vite, TypeScript strict, Tailwind CSS v4, TanStack Query v5, Zustand, Radix UI primitives, framer-motion, sonner toasts, react-router, lucide icons, a chart library (recharts is fine).
- Start by cloning `github.com/i-shubham24/AssignX-supervisor` read-only and studying: `src/components/ui/*`, `src/components/portal/kit.tsx` (Stat, Card, EmptyState, ErrorState, Skeleton), `pills.tsx`, `QueueTable.tsx`, `charts.tsx`, `src/styles/theme.css`, `src/lib/money.ts`, `src/lib/sla.ts`, `src/lib/datetime.ts`, `src/api/client.ts` (the `call()` pattern with demo vs REST mode), `src/lib/query-client.ts` (retry policy), `src/lib/rest-auth.ts`. Copy what fits into AdminX; do not import across repos. Give AdminX its own accent colour so staff can tell the consoles apart.
- New repo name suggestion: `assignx-adminx`. Ask the user where to create it before creating anything on GitHub.
- **Two modes**, switched by `VITE_BACKEND_MODE=demo|rest`:
  - `demo`: an in-memory store seeded with realistic data (about 200 projects across all 7 statuses and 8 categories, 40 doers at levels 1 to 3, 6 supervisors, 2 QQD, 2 support, 3 months of money), so every screen works before the backend has the endpoints. The demo store must apply the same rules as the real backend: founder-only appoint, append-only audit, the 33/33/34 split, TDS over ₹50,000, the doer-removal payout.
  - `rest`: real calls to `VITE_API_BASE_URL` (e.g. `http://localhost:3000/api/v1`). If an endpoint returns 404 "Cannot GET /api/v1/admin/...", show a neutral "Not connected yet" panel, not an error, and stop retrying.
- Env vars (names only): `VITE_BACKEND_MODE`, `VITE_API_BASE_URL`, `VITE_APP_ENV`.
- Scripts: `dev`, `build`, `lint`, `typecheck`, `test`, and `verify` (runs all of them). Add tests that assert: only FOUNDER can see appoint/revoke for QQD and ADMIN; no edit or delete exists in the audit UI or API layer; P&L lines add up; the doer-removal flow shows and queues the outstanding balance; money never goes through floats; no em dashes or "escrow" in built copy.

## 7. How to work

1. **First, read and report.** Read the PRD sections listed at the top, the backend's `prisma/schema.prisma`, `documentation/backend-audit/backend-tickets.md` (AX-001 to AX-010, FND-005 audit, FND-006 config, OPS-001 monitor), and the Supervisor Portal's component kit. Then give me a short plan: screens, routes, data types, the demo seed, and any PRD question you can't resolve. Wait for my OK.
2. Scaffold the app with sign-in (email + code + authenticator), the role-aware shell, left nav, and the demo store.
3. Build in this order: Audit log → Roles → Configuration → Projects ledger → Overview → Bans and blacklist → P&L → Exports → People → Analytics. (Audit first because every other screen writes to it.)
4. After each screen: typecheck, lint, tests, and check it in the browser at 1280px and 1440px, light and dark.
5. Keep a `docs/BACKEND-ASKS.md` listing every endpoint or field AdminX needs that the backend doesn't have, with the exact request and response shape. This is what I hand to the backend team.
6. Commit only when I ask. Never edit the backend, the client app, Dolancer or the Supervisor Portal.

Open questions to raise with me, not to decide yourself:
- Can Admin appoint QQD (PRD 4.2) or only the founder (FR-AX-003)? Default: founder only.
- Do doer levels still change anything now that the split is fixed at 33/33/34?
- Does AdminX analytics compute funnels from server data only, or also embed the third-party dashboards?
- Supervisor share: paid per project via RazorpayX like doers, or by manual bank transfer (PRD 3.2 says supervisor payroll is manual at launch)?
