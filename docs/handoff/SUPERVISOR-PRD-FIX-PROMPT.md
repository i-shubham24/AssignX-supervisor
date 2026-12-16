# Prompt: make the Supervisor Portal PRD-compliant

Copy everything below the line into a new Antigravity chat opened on `D:\AssignX Supervisor` (repo `github.com/i-shubham24/AssignX-supervisor`, branch `main`). Attach the PRD PDF (`AssignExperts-Platform-PRD-v1.pdf`) to the same chat.

---

You are fixing the **AssignX Supervisor Portal** so it complies with the attached PRD. Read this whole brief, then the audit at the end, before changing code.

## Context

Assign Experts runs a managed service with four surfaces: **AssignX** (clients), **Dolancer** (doers, separate brand), **Supervisor Portal** (this repo: internal staff in three segments, QQD, Supervisor and Support), and **AdminX** (founder console, not built yet). One shared backend: `github.com/nitin612/assignX-backend` (NestJS 11 + Prisma + PostgreSQL + Socket.IO, prefix `/api/v1`, Swagger at `/api/v1/docs`). The backend belongs to another team: **never edit it**. Record what it needs in `docs/BACKEND-ALIGNMENT.md`.

The portal is React 19 + Vite + TypeScript + Tailwind v4 + TanStack Query + Zustand + Radix + framer-motion. It has two modes:
- **demo** (`VITE_BACKEND_MODE=demo`): an in-memory store, `src/demo/db.ts` + `src/demo/seed.ts`. This store is the reference implementation of every business rule. Fix rules here first.
- **rest**: `src/api/client.ts` (`call()`), `src/api/portal.ts`, `src/api/rest-adapter.ts` (maps backend shapes to portal types), `src/lib/rest-auth.ts`, Socket.IO in `src/lib/realtime.ts`. A route the backend doesn't have yet (404 "Cannot GET ...") becomes a neutral "Not connected yet" panel.

Key files: `src/types/domain.ts` (types), `src/lib/config.ts` (categories, statuses, QC checklists, split, TDS), `src/lib/margin.ts`, `src/lib/sla.ts`, `src/features/*` (screens), `scripts/qa-phase*.{ts,mjs}` (tests). `npm run verify` runs typecheck, lint, all QA phases, copy guard, build and dist scan; it must pass at the end of every step.

## The main change: PRD first again

On 2026-12-10 the portal was switched to the **backend's** vocabulary. That decision is reversed: the PRD is the spec. Where the backend differs, the portal uses PRD values internally and translates at the API boundary (`src/api/rest-adapter.ts`, `src/lib/rest-auth.ts`), and each difference goes into `docs/BACKEND-ALIGNMENT.md` as a backend ask.

1. **Categories (PRD 3.3 and 4.4): eight, not nine.**

   | Slug | Label | Client-facing expert label |
   |---|---|---|
   | `writing` | Writing & Content | Writing Expert |
   | `design` | Design | Design Expert |
   | `creative` | Creative & Media | Media Expert |
   | `it` | IT & Software | Development Expert |
   | `ai` | AI Agents & Automations | Automation Expert |
   | `marketing` | Marketing | Marketing Expert |
   | `research` | Research & Business | Research Expert |
   | `other` | Something Else | Expert |

   Commit `cade293` has the earlier version of these slugs, labels and QC checklists; use it as a reference with `git show cade293:src/lib/config.ts`. Do **not** bring back `security`: cyber security is out of scope (PRD 3.2). QC checklists must match PRD 11.2, including Research. Backend → PRD mapping in the adapter: website_development and mobile_app_development → `it`; ui_ux_design and graphic_design → `design`; video_editing → `creative`; ai_automation → `ai`; digital_marketing → `marketing`; content_writing → `writing`; other → `other`. The backend has no research value; ask for one. Update the seed, pills, filters, tests, `rest-auth.ts` CATEGORY_MAP and every `content_writing` check (the in-app viewer applies to writing and research, PRD 3.1).

2. **Statuses (PRD 17.4): seven, not ten.** `awaiting_quote`, `awaiting_payment`, `in_progress`, `in_review`, `delivered`, `completed`, `cancelled` (+ `cancellation_reason`). Remove `draft`, `under_review`, `revision_requested` and the helpers `isAwaitingQuoteStatus` / `isWorkingStatus` in `src/lib/config.ts`. Adapter mapping: under_review → awaiting_quote; revision_requested → in_progress (keep the revision count); draft is never shown to staff. An unknown status must surface as an error in the adapter, not silently become in_progress. Client-facing labels per PRD 9.2.

3. **Chat posting (PRD 13.1, 4.3).** The internal chat is Supervisor and doers only. QQD posts in the client chat only while the project is awaiting quote or awaiting payment (as "Coordinator"), then hands over to the supervisor at payment. Support posts only inside an escalation or complaint thread. The demo store already does this (`src/demo/db.ts` around line 196); make `src/features/projects/ChatThread.tsx` match the store, and stop using the server's `canSend` to loosen the rule (it may only tighten it). Record the backend difference (`chat-access.service.ts` lets QQD post in both chats and Support in any client chat).

## Decisions that override the PRD (keep these)

- Revenue split per project: **33% supervisor, 33% doer pool, 34% AssignX** on the full quote. Supervisors are paid per project via the disbursement queue with TDS. This replaces the PRD's level-based doer cut, the internal cost estimate field and salaried supervisors.
- **INR only** for quotes for now (keep currency fields in the data).
- TDS 194J: 10% on cumulative financial-year payments over **₹50,000**.

## Copy and UI rules

Plain, short, human copy. No em dashes, no emojis, no spec IDs in the UI. Never the word "escrow". Clients see staff only as "Coordinator" or "Support", doers only as "[Discipline] Expert". Status pills always carry text. Money is integer paise. Keep the existing look and component kit (`src/components/portal/kit.tsx`, `pills.tsx`, `src/components/ui/*`).

## How to work

1. Read the audit below and PRD sections 3, 4, 5, 11, 13, 14, 16, 17, 19, 20, 24. Then send me a plan ordered by severity, and wait for my OK.
2. Fix in this order: SP-01, SP-02, SP-03 (vocabulary), then SP-09 to SP-15 (P1 rules in the demo store and UI), then the P2 items that need no backend (SP-16, SP-17 partial, SP-18, SP-21, SP-22, SP-27), then everything else.
3. Items marked "backend needed": implement the portal side against the endpoint shape in `docs/BACKEND-CONTRACT.md`, keep the demo store behaviour correct, and list the backend ask. SP-04 to SP-08 are mostly backend work; for them, update `docs/BACKEND-CONTRACT.md` and `docs/BACKEND-ALIGNMENT.md` and do the portal-side parts (for SP-06, keep the CSRF path ready for cookie sessions; for SP-08, write the live role-matrix test so it runs when `PORTAL_API_URL` is set and skips otherwise).
4. After each group: `npm run verify`, then check the changed screens in the browser in demo mode at 1280px and 1440px, light and dark, signed in as each segment.
5. Update `docs/PLAN.md` to say the PRD is the spec, and list what changed.
6. Commit only when I ask. Never touch the backend, assign-X, Dolancer or other repos.

## The audit (2026-12-15)

Audited 2026-12-15 against `AssignExperts-Platform-PRD-v1.pdf` (numbers in brackets like "(2290-2315)" are line numbers in a text extract of the PDF; go by the section numbers), repo `D:/AssignX Supervisor` @ `91c7fdd` (main), backend nitin612/assignX-backend. Read-only audit. Paths are relative to this repo, except `be/...`, which means the assignX-backend repo.

## 1. Verdict

The demo store (`src/demo/db.ts`) is close to the PRD for section 11. It enforces nearly every FR-SV rule: quote expiry block, QC plus deliverable gate, open pool after two failed offers, QQD-only money, Support read-only on money, and cumulative TDS. The live build does not. Only chat, moderation and notifications reach a real backend, so most rules are not enforced on the server. Three deliberate 2026-12-10 changes now contradict the PRD: the backend's 9 categories, its 10 statuses, and its chat posting rules. **Not launch-ready: 8 P0, 7 P1, 13 P2 gaps.**

## 2. Compliance by PRD section

Legend: Done / Partial / Missing / Contradicts. "Demo" means the rule is enforced in `src/demo/db.ts`, which is the reference behaviour. Nearly all of these rules have no server endpoint in live mode (see SP-04).

### 11. Supervisor Portal

**Shared shell (PRD 2077-2093, FR-SV-001 2402-2403)**
- One app with a role-scoped shell: **Done**. `src/routes/nav.ts:55-89` gives each segment its own nav, `src/routes/index.tsx:51-95` applies `RequireSegment` guards, and `src/routes/guards.tsx:22-39` holds the guard. Theming follows the segment (`src/providers/SessionProvider.tsx:97-100`).
- One segment per user: **Done**. `Operator.segment` (`src/types/domain.ts:21-25`); live mode reads the role claim (`src/lib/rest-auth.ts:86,124-146`).
- Server-side enforcement: **Partial**. Demo checks: `assertSegment`/`visibleTo`, `src/demo/db.ts:152-163`. Live mode has no portal endpoints (SP-04).

**11.1 QQD segment**
- Nav (quote queue, assignment, disbursement, refunds, verification, training, people, rate reference, ledger): **Done** (`src/routes/nav.ts:56-72`). Extras beyond the PRD: Stalled, Supervisor checks, Workspace logins.
- Quote queue sort, oldest first with Urgent/Express pinned: **Done** (`src/features/qqd/QuoteQueuePage.tsx:16`).
- Quote SLA of 30 min, escalating at 45: **Partial**. The clock is shown (`src/lib/config.ts:90`, `QuoteQueuePage.tsx:37`), but nothing notifies the QQD lead (SP-05).
- Brief view (submission, answers, attachments, urgency, deadline): **Done** (`src/features/qqd/QuoteComposerPage.tsx:88-126`).
- Rate reference is advisory and never auto-fills (FR-SV-006): **Done**. The amount starts empty (`QuoteComposerPage.tsx:36`) and the guide panel is read-only (`QuoteComposerPage.tsx:137-160`, `src/features/qqd/RatesPage.tsx:9-18`).
- Internal cost estimate field: replaced by the automatic 33% doer pool (`src/demo/db.ts:533-535`). This is an approved deviation.
- Client quote currency from client locale: INR only (`src/demo/db.ts:514`). Approved deviation.
- Delivery duration drives expiry; send is blocked if expiry is already past (FR-SV-005): **Done** (`src/demo/db.ts:503-506,519-523`; `QuoteComposerPage.tsx:60-61,237`).
- Coordinator note capped at 500 chars: **Done** (`src/demo/db.ts:518`, `QuoteComposerPage.tsx:211`).
- Clarification chat before quoting: **Done** (`QuoteComposerPage.tsx:127-133`).
- Expired quote auto-cancels 24h after expiry (5.2): **Done** in demo (`src/demo/db.ts:231-242`). The backend needs a scheduled job.
- Client and doer payout kept in separate fields; doer payout never client-facing: **Done** in portal types (`src/types/domain.ts:185-188`). Serialisers are a backend concern.
- Supervisor assignment only after verified payment: **Done** (`src/demo/db.ts:585-600`).
- Assignment shows load, categories and rating, and flags anyone above 4 active projects: **Done** (`src/features/qqd/AssignmentPage.tsx:50-92`, `src/lib/config.ts:103`).
- Assignment notifies the supervisor: **Partial**. The demo notifies only the demo identity (`src/demo/db.ts:597-599`).
- Assignment SLA of 15/30 min: **Partial**. Clock only (`src/features/projects/ProjectWorkspace.tsx:227`); no lead alert (SP-05).
- Verification (document check, bank-name check, supervisor onboarding call, rejection reason): **Done** (`src/demo/db.ts:1242-1277`).
- QQD verifies supervisors directly (FR-SV-014): **Done** (`src/demo/db.ts:1412-1431`, `src/features/qqd/SupervisorChecksPage.tsx`).
- Training (FR-SV-013):
  - Create, publish and archive: **Done** (`src/demo/db.ts:1371-1385`).
  - Content types: **Partial**. The body is plain text only and files are names, not uploads (`src/types/domain.ts:558-562`).
  - Per-project required module: **Done** (`src/features/projects/OfferDialog.tsx:90`).
  - Reporting: **Partial**. Per module and per category exist, but there is no per-doer view (SP-20).
- Disbursement:
  - Queue holds approved and silent-release projects: **Done** (`src/demo/db.ts:341-362`).
  - Per-project breakdown (payment, each doer's payout, TDS, net, margin, reserve): **Done** (`src/features/qqd/DisbursementPage.tsx:174-205`).
  - Cumulative TDS: **Done** (`src/demo/db.ts:459-466`).
  - Multi-doer lines: **Done**.
  - Retry queue with the gateway reason: **Done** (`DisbursementPage.tsx:87-120`, `src/demo/db.ts:363-432`).
  - Immutable log with full attribution: **Partial** (SP-07).
  - 90-day reserve release: **Partial** (SP-13).

**11.2 Supervisor segment**
- Nav (active, sourcing, QC, moderation, doer directory, onboarding, performance): **Done** (`src/routes/nav.ts:73-82`).
- Doer search filters (category, sub-category, level, rating, availability, load, worked-with): **Done** (`src/features/supervisor/DoersPage.tsx:31-37`, `src/features/projects/OfferDialog.tsx:49-56`).
- Doer card: **Done** (`DoersPage.tsx:73-98`).
- Offer with supervisor-set payout: **Done**, capped by the 33% doer pool (`src/demo/db.ts:616-647`). That cap replaces the PRD's "level percentage" and is an approved deviation.
- Offer expiry of 2h: **Done** (`src/lib/config.ts:96`, `src/demo/db.ts:245-256`).
- Raise-and-retry and open pool only after two failed offers (FR-SV-008): **Done** (`src/demo/db.ts:687-697`; `src/features/supervisor/SourcingPage.tsx:88-90`).
- Self-assignment as a last resort, recorded: **Done** (`src/demo/db.ts:699-710`).
- Offers only to verified doers, max 3 active projects each (BR-021/023): **Done** (`src/demo/db.ts:624-627`).
- Workspace setup:
  - Anonymous `expert-NN` identity pool: **Done** (`src/demo/db.ts:166-178`, `src/features/qqd/LoginsPage.tsx`).
  - Working link must be https on an approved host: **Done** (`src/demo/db.ts:720-721`).
  - Doer blocked until the link is set: **Done** (`src/demo/db.ts:919`).
  - FR-SV-007 ("unable to assign without recording a working link"): **Partial**. An offer or acceptance can happen before the link exists; the gate is only on starting work (SP-28).
- Progress percent and stage label: **Done** (`src/demo/db.ts:742-754`).
- 48h staleness alert: **Partial**. Visible on the Stalled page only (`src/features/projects/queues.ts:56`); there is no server alert.
- Snapshots: **Done** (`src/demo/db.ts:756-770`).
- Client chat as Coordinator, private doer chat: **Done**, but see SP-03 on who may post.
- Moderation with Approve/Remove and a 15-min SLA (FR-SV-009): **Done** (`src/demo/db.ts:185-190,796-820`, `src/features/projects/ChatThread.tsx:278-296`).
- QC checklist by category: **Contradicts**. The checklists are keyed to the backend's 9 categories (`src/lib/config.ts:135-185`), so Research & Business has no checklist (SP-01).
- Quality report for written work: **Partial**. Required for `content_writing` only (`src/demo/db.ts:878`). The PRD also wants an originality report for Research prose (PRD 2312).
- Delivery needs a complete QC checklist and at least one deliverable (FR-SV-010): **Done** (`src/demo/db.ts:872-891`).
- Silent release after 14 days: **Done** (`src/demo/db.ts:954-964`, `ProjectWorkspace.tsx:406-416`).
- Liability determination (4 outcomes, written reason, decided by the supervisor): **Done** (`src/demo/db.ts:1079-1106`, `src/features/projects/ProjectWorkspace.tsx:892-930`). It also blocks pre-supervisor refunds (SP-09).

**11.3 Support segment**
- Read access to all projects and chat, no money (FR-SV-011): **Done**.
  - Scope: `src/demo/db.ts:152-156`; routes: `src/routes/index.tsx:89-94`.
  - Money panel hidden: `ProjectWorkspace.tsx:124,506`.
  - Money actions refused: `src/demo/db.ts:972,1048`.
- Ticket model (SUP reference, category, priority, status, owner, project, requester, internal notes, resolution required) (FR-SV-012): **Done** (`src/types/domain.ts:500-541`, `src/demo/db.ts:1293-1329`).
- Refund and conduct tickets default to High priority: **Missing** (SP-18).
- Ticket SLA table: **Done** (`src/lib/config.ts:211-216`; `src/features/support/TicketsPage.tsx:77-79`).
- Ticket sources:
  - Third flag and supervisor escalation: **Done** (`src/demo/db.ts:1170-1180,1493-1514`).
  - Contact form, in-app, project link and doer report: these arrive from other surfaces. The backend `be/src/modules/tickets/tickets.controller.ts` serves clients only and has no portal list (SP-04).
- Support recommends a refund, only QQD executes it: **Done** (`src/demo/db.ts:1332-1365`, `src/demo/db.ts:1046-1048`).
- Refund window closes at approval: **Done** (`src/demo/db.ts:1343`).
- Complaint paths (free or extra revision, expedite, re-scope, invoice reissue): **Partial**. There is a playbook text (`src/features/support/TicketDetailPage.tsx:23-25`) but no action buttons (SP-25).
- Conduct complaints go to QQD: **Done** (`TicketDetailPage.tsx:94-101`).
- Support joins client threads "only within an escalation" (PRD 415, 2626): **Contradicts** (SP-03).

**11.4 FR-SV list (2399-2436)**
- **Done in demo:** 001, 002, 003, 005, 006, 008, 009, 010, 011, 012, 013, 014.
- **Partial:** 004 (SP-07) and 007 (SP-28).
- **All unenforced in live** (SP-04).

### 4. Roles and permissions (PRD 322-450)
- Matrix cells the portal implements as Supervisor/Support/QQD (demo):
  - Set a quote: QQD only. **Done**.
  - Assign a supervisor: QQD. **Done**.
  - Execute payout or refund: QQD. **Done**.
  - Clear held messages: Supervisor, Support, QQD. **Done**.
  - Verify doer: Supervisor and QQD. **Done**.
  - Verify supervisor and create training: QQD. **Done**.
  - Handle complaints: Support and QQD, not Supervisor. **Done** (`src/demo/db.ts:1298`).
  - View doer cut: not Support. **Done**.
  - Edit rate reference: no portal role. **Done** (read-only).
- **Partial:** the matrix also gives QQD "Assign a doer", "Set doer payout" and "Mark delivered". The demo restricts all three to the assigned supervisor (`src/demo/db.ts:619-620,874`). See SP-14.
- **Partial:** "Ban a user" is Admin-only (PRD 389), yet QQD can set a doer to `removed` (`src/demo/db.ts:1663-1672`). See SP-27.
- 4.3 and 4.4 client labels: the Coordinator label is **Done** (`src/lib/config.ts:228-231`, `ChatThread.tsx:229-230`). Discipline labels **Contradict** because they come from the backend categories (SP-01).
- Permission test suite against the server (PRD 397-398): **Missing**. `scripts/qa-phase5-security-matrix.ts` imports `../src/demo/db` only (SP-08).

### 5.2 Queues and SLAs (PRD 499-532)
- Queue predicates: **Done** (`src/features/projects/queues.ts:12-29`).
- SLA constants: **Done** (`src/lib/config.ts:89-100`).
- Gaps in the Stalled page and monitor (all **Missing**):
  - The Stalled page checks are computed in the browser (`queues.ts:45-62`). The disbursement (Completed, 24h) breach is missing, as is the "in no queue" alert.
  - Nothing escalates to the QQD lead or to QQD after 8h of QC.
  - The PRD's 15-minute server monitor does not exist (SP-05).
  - The sourcing escalation ("open listing after 4h") is not tied to the SLA; the pool unlocks only on failed offers (SP-21).
- Status vocabulary: **Contradicts**. There are 10 backend statuses instead of the PRD's 7 (SP-02).

### 13. Chat and moderation (PRD 2582-2813)
- Two channels per project, client thread persists across the handover: **Done** in portal display. The backend owns channel creation.
- Posting rules: **Contradicts** (SP-03).
  - The UI follows the backend (`src/features/projects/ChatThread.tsx:39-52`; `be/src/modules/chat/chat-access.service.ts:139-159`). QQD may post in both chats at any time, and Support in any client chat.
  - The demo store is still PRD-strict (`src/demo/db.ts:196-197`): no QQD posts in internal, none after a supervisor is assigned. The demo UI therefore shows a composer that the store rejects.
- Coordinator and Support never screened (FR-CH-003): **Done** (demo `src/demo/db.ts:772-789`; backend `be/src/modules/chat/chat-screening.service.ts:51`).
- LLM screening, fail-closed (FR-CH-009/010): **Done** in the backend (`chat-screening.service.ts:89-154`). Outside the portal.
- Held message shows reason and Approve/Remove to staff: **Done** (`ChatThread.tsx:278-296`, `src/features/moderation/ModerationPage.tsx`).
- Held queue context: **Partial**. In live mode the context is always empty (`src/api/rest-adapter.ts:375`, SP-17).
- Held and removed messages kept for audit (FR-CH-012): **Done**, shown struck through (`ChatThread.tsx:297-300`).
- Held messages actionable within 15 min, with QQD covering (FR-CH-011): **Done** (QQD sees every held item).
- Composer: 4000 chars, Enter sends, 20 messages/min, read-only after completion: **Done** (`ChatThread.tsx:23,131-198`).
- History pages of 50, virtualisation above 200, offline queue: **Missing** (SP-22).

### 14. Money (PRD 2814-3010)
- Integer minor units: **Done** (`src/lib/money.ts`, `Minor`).
- Quote currency and FX: INR only. Approved deviation.
- Payout only after approval or silent release, QQD only (FR-PO-001): **Done** (`src/demo/db.ts:970-977`).
- Cumulative FY TDS at 10%: **Done** (`src/demo/db.ts:459-466`).
- Gross, TDS and net shown: **Done** (`DisbursementPage.tsx:185,224-242`).
- PAN on file before payout (FR-PO-003): **Partial**. `verification_status` stands in for it (`src/demo/db.ts:982`, SP-10).
- 10% reserve for 90 days (FR-PO-004): **Partial**.
  - The reserve is held once all lines are paid (`src/demo/db.ts:988-993`).
  - Release is not automatic, and the 90 days run from payout rather than approval (`src/demo/db.ts:429`). See SP-13.
- Immutable payout log (FR-PO-005): **Partial** (SP-07).
- Refunds:
  - Support investigates and QQD executes: **Done**.
  - Partial refunds: **Done**.
  - Refund window closes at approval: **Done**.
  - Pre-doer refund minus gateway fee: **Partial**. The fee is hard-coded at 2.5% (`src/demo/db.ts:1349`, SP-19), and the refund is blocked when no supervisor exists (SP-09).
- Credit note on refund: **Missing** in the portal (SP-26).
- Chargebacks:
  - Evidence pack: **Done** (`src/demo/db.ts:1738-1760`).
  - Recording a chargeback received and drawing down the reserve: **Missing** (SP-13).
- Revenue split and supervisor pay: approved deviation (section 4).

### 16. Notifications (staff-relevant, PRD 3087-3204)
- In-app staff notifications: **Done**.
  - Demo: `src/demo/db.ts:211-213`.
  - Live: `GET /notifications` (`src/api/rest-adapter.ts:401-420`).
- In-app cannot be disabled (FR-NT-003): **Contradicts**. There is a checkbox (`src/features/settings/SettingsPage.tsx:128`), and the store accepts `notify_in_app:false` (`src/demo/db.ts:1546`). See SP-15.
- Quiet hours: **Done** (`SettingsPage.tsx:137-140`).
- Preferences endpoint: the portal calls `/api/portal/me/preferences` (`src/api/portal.ts:325-327`), but the backend serves `users/me/notification-preferences`. Folded into SP-04.

### 17.4 Data model (statuses)
- **Contradicts** (SP-02). The full 17.4 field list is otherwise mirrored in `src/types/domain.ts:163-249`.

### 19. Business rules (PRD 3689-3807)
- **Done (demo):**
  - BR-004: internal fields tagged INTERNAL in the types.
  - BR-008: QQD-only quotes, payouts and refunds.
  - BR-010: refunds never self-serve.
  - BR-012: 3 free revisions (`src/demo/db.ts:1113-1116,1686-1735`).
  - BR-013: max 3 flags (`src/demo/db.ts:1158-1181`).
  - BR-014: no screening of Coordinator or Support.
  - BR-018: company workspace only.
  - BR-021: 3-project cap.
  - BR-023: offers only after verification.
  - BR-025: cumulative TDS.
  - BR-029: integer money.
  - BR-032: UTC storage with local display.
  - BR-037: removed doer still paid. Open offers are withdrawn and payouts stay queued.
- **Partial:**
  - BR-031: immutable logging (SP-07).
  - Academic work out of scope (PRD 3802): the composer tells QQD to decline it (`QuoteComposerPage.tsx:125`), but there is no decline action. `src/lib/rest-auth.ts:12-13,22-23` silently maps `academic_technical_writing` to `content_writing` and `cyber_security` to `website_development` (SP-11).

### 20. NFR (internal-app relevant)
- **Done:**
  - NFR-019 headers: `vercel.json:5-25`.
  - Visible focus: `src/styles/base.css:31`.
  - Reduced motion: `src/styles/base.css:128`.
  - Skeleton, empty and error states throughout (`src/components/portal/kit.tsx`).
  - NFR-012 out-of-scope returns not-found (`src/demo/db.ts:281-282`).
- **Contradicts:** NFR-011, session tokens in script-readable storage (`src/lib/rest-auth.ts:39-70`, `src/api/client.ts:95`). See SP-06.
- **Partial:**
  - NFR-022/AC-31: permission suite runs against the demo only (SP-08).
  - NFR-008: the queue listing loads every project into the browser (`src/api/portal.ts:30-31`); this needs server queues (SP-04).
- **Missing:**
  - NFR-025: IP allowlist (SP-24).
  - NFR-053: chat offline queue (SP-22).
  - NFR-056: stalled monitor (SP-05).

### 24. Acceptance criteria touching the portal (PRD 4340-4467)
- **Done (demo):**
  - AC-05: Coordinator never screened.
  - AC-16: payout gating.
  - AC-17: payout authority. The demo throws; live needs a server 403.
  - AC-18: working-link gate.
  - AC-21: revision limit.
  - AC-22: flag limit.
  - AC-27: quote expiry.
  - AC-30: reduced motion.
- **Partial:**
  - AC-19: TDS correctness. The math is in the demo; live needs the server.
  - AC-28: deliverables marked `client_visible` at delivery (SP-12).
  - AC-32: audit completeness (SP-07).
- **Missing:** AC-31, permission matrix asserted against the server (SP-08).

## 3. Gap table

| ID | PRD ref | PRD requirement | Current state (file:line) | Sev | Fix | Backend needed? |
|---|---|---|---|---|---|---|
| SP-01 | 3.3 (286-317), 4.4 (425-446), 11.2 QC (2290-2315) | 8 categories, each with a label and expert name:<br>Writing & Content / Writing Expert<br>Design / Design Expert<br>Creative & Media / Media Expert<br>IT & Software / Development Expert<br>AI Agents & Automations / Automation Expert<br>Marketing / Marketing Expert<br>Research & Business / Research Expert<br>Something Else / Expert<br>Category is a config slug, not hard-coded. One QC checklist per category. | Backend's 9 `WorkCategory` values: `src/types/domain.ts:41-51`, `src/lib/config.ts:23-34`. QC lists keyed to them, no Research: `src/lib/config.ts:135-185`. Quality report only for `content_writing`: `src/demo/db.ts:878`. Discipline map: `src/api/rest-adapter.ts:210-222`. Legacy map: `src/lib/rest-auth.ts:8-29`. | P0 | Replace `CategorySlug` with the 8 PRD slugs, labels and expert names, and QC lists copied from PRD 2294-2315. Require the originality report for Research prose too. Load the catalogue from config instead of a constant. | Yes. The Prisma `WorkCategory` enum, `GET /work/categories` and `chat.constants` `CATEGORY_DISCIPLINE` must change to the PRD list. |
| SP-02 | 17.4 (3313), 9.2 (1449-1463), 5.2 | Seven statuses: awaiting_quote, awaiting_payment, in_progress, in_review, delivered, completed, cancelled. Server-enforced transitions. Client labels per 1449-1463, e.g. delivered = "Ready for your approval". | 10 statuses incl. draft, under_review, revision_requested: `src/types/domain.ts:59-70`. Labels: `src/lib/config.ts:62-79` (delivered client label "Ready for approval"). Helpers `isAwaitingQuoteStatus`/`isWorkingStatus`: `src/lib/config.ts:77-79`. Wire map: `src/api/rest-adapter.ts:126-143`. | P0 | Back to the 7 statuses. under_review becomes awaiting_quote, and draft lives only in the drafts table. A revision returns to in_progress with `revision_count`, as `src/demo/db.ts:1119` already does. Remove the two helpers and fix the client labels. | Yes. The Prisma `ProjectStatus` enum and its transition table. |
| SP-03 | 13.1 (2589-2612), 4.3 (408-421), 13.2 (2626) | Internal channel is Supervisor and doers only. QQD is Coordinator only in Awaiting quote/payment and hands over at payment. Support posts only within an escalation or complaint thread. | UI lets QQD post in both chats at any time and Support in any client chat: `src/features/projects/ChatThread.tsx:39-52`. Backend: `be/src/modules/chat/chat-access.service.ts:139-159`. Demo store is still PRD-strict for QQD (`src/demo/db.ts:196-197`) but lets Support post anywhere (`src/demo/db.ts:780-783`). UI and store disagree. | P0 | Composer rules:<br>QQD: client chat only while no supervisor is assigned; never internal.<br>Support: client chat only when an open ticket links the project.<br>Supervisor: both chats, own projects. QQD keeps moderation everywhere. Align the demo store and add tests. | Yes. `ChatAccessService` writable rules for QQD and SUPPORT, plus a ticket-linked check. |
| SP-04 | 11.4 all FR-SV, 4.2 DEV (397) | Every portal action enforced server-side. | Only chat, held queue, moderate and notifications exist in `be/`. All other `/api/portal/*` calls in `src/api/portal.ts:28-333` have no backend route. Live project page falls back to chat-only: `src/api/portal.ts:32-40`, `src/api/rest-adapter.ts:229-312`. | P0 | Build the portal module per `docs/BACKEND-CONTRACT.md`. Until then, live mode cannot quote, assign, source, deliver, pay or refund. | Yes, about 71 endpoints: `/api/portal/queues/:queue`, `projects/:id`, `projects/:id/quote`, `assign-supervisor`, `offer-doer`, `assignments/:id/working-link`, `qc`, `deliver`, `payouts/:id/execute`, `refunds/:id/execute`, `tickets*`, `doers/verification*`, `training*`, `ledger`, `rate-reference`, `me/preferences`. |
| SP-05 | 5.2 DEV (531-532), NFR-056, 11.1 SLA (2114) | Stalled monitor every 15 min, with an alert for any project past its queue SLA or in no queue. Escalate to the QQD lead (quote 45 min, assignment 30 min), to QQD (QC 8h), and to the QQD lead for disbursement over 24h. | Browser-only calculation: `src/features/projects/queues.ts:45-62`. No disbursement check, no "no queue" check, no notification to the lead (`Operator.is_lead` unused for alerts: `src/types/domain.ts:32-33`). | P0 | Run a server cron that writes stalled alerts and notifies the lead and QQD. Have the Stalled page read that feed, and add the disbursement and orphan checks. | Yes. Cron plus `GET /api/portal/queues/stalled` and notification events. |
| SP-06 | NFR-011 (3837-3838) | Session tokens only in HTTP-only, Secure, SameSite cookies, never in script storage. | Access and refresh tokens in `sessionStorage`: `src/lib/rest-auth.ts:4-5,39-70`; sent as Bearer: `src/api/client.ts:95`. | P0 | Switch to cookie sessions (the CSRF header path already exists, `src/api/client.ts:58,86-88`) and delete the token storage. | Yes. `auth/login` and `auth/refresh` must set httpOnly cookies, and guards must read them. |
| SP-07 | FR-SV-004 (2208-2209), FR-PO-005, BR-031, AC-32 | Every disbursement logged immutably with actor, amount, currency, recipient, TDS, project and timestamp; reversal entries only. Every quote, refund, role change and moderation in the audit log. | `LedgerEntry` lacks recipient, gross and TDS, and has no reversal or chargeback types: `src/types/domain.ts:473-484`. A payout stores net only: `src/demo/db.ts:986,1007`. Activity feed is a mutable demo list, not an audit log: `src/demo/db.ts:200-202`. | P0 | Add `recipient`, `gross_inr`, `tds_inr` and `reversal_of` to ledger rows, and a QQD audit view (actor, action, target, before/after). | Yes. `payouts`, `transactions` and append-only `audit_log` tables, plus `GET /api/portal/ledger` and `GET /api/portal/audit`. |
| SP-08 | 4.2 DEV (397-398), NFR-022, AC-31 | Automated test asserts every cell of the role matrix against the server. | `scripts/qa-phase5-security-matrix.ts:8` imports `../src/demo/db` only. | P0 | Port the matrix suite to call the live API with one account per role and expect 403/404 per cell. | Yes. Test accounts and the endpoints from SP-04. |
| SP-09 | 14.6 (2940-2943) | Refund for a project cancelled after payment but before any doer is assigned: full refund minus gateway fee, no fault decision needed. | `executeRefund` always waits for a fault decision (`src/demo/db.ts:1053`), which only the assigned supervisor can record (`src/demo/db.ts:1084`). A paid project with no supervisor can never be refunded. UI: `src/features/qqd/RefundsPage.tsx:107-108`. | P1 | Skip the liability gate when no doer ever accepted, and record "company/no doer" automatically. | Yes. `POST /api/portal/refunds/:id/execute` rule. |
| SP-10 | FR-PO-003, 14.5 (2933-2934) | PAN on file before any payout. | Proxied by `verification_status === "verified"`: `src/demo/db.ts:982`. | P1 | Check an explicit `pan_on_file` (hash present) flag. | Yes. Doer profile `pan_hash` check in the payout service. |
| SP-11 | 3.3 (313-314), 3.2 (253-256), BR (3802-3803) | Coordinator categorises "Something Else" internally. Academic and cyber-security work is declined. | Composer says "Set a real category… Decline academic" with no action behind it: `src/features/qqd/QuoteComposerPage.tsx:125`. No set-category or decline call in `src/api/portal.ts`. Out-of-scope slugs silently remapped: `src/lib/rest-auth.ts:12-13,22-23`. | P1 | Add a "Change category" and a "Decline task" action (`cancellation_reason` `support_cancelled` or a new `declined`). Map academic and cyber to "decline", not to an in-scope category. | Yes. `PATCH /api/portal/projects/:id/category` and `POST /api/portal/projects/:id/decline`. |
| SP-12 | 17.7 (3452), AC-28 | Deliverables become client-visible only on approval. | `deliver()` sets `client_visible = true` on deliverables and quality reports: `src/demo/db.ts:884-885`. | P1 | Keep `client_visible=false` until approval and expose "viewable in viewer" separately, as on the client surface. | Yes. The attachment serializer and approval handler. |
| SP-13 | 14.6 (2952-2970), FR-PO-004 | Reserve is held 90 days from approval, released automatically if there is no chargeback. A received chargeback is recorded with evidence. | Reserve booked at last payout (`src/demo/db.ts:988-993`). Next release counted from that row (`src/demo/db.ts:429`). No `reserve_released` writer and no chargeback entry type (`src/types/domain.ts:475`). | P1 | Date the reserve from `approved_at`. Add a release job and a "Chargeback received" action that draws down the reserve and links the evidence pack. | Yes. A `reserve_entries` release cron and `POST /api/portal/projects/:id/chargeback`. |
| SP-14 | 4.2 (360-372) | QQD may also assign a doer, set the doer payout and mark delivered. | `sendOffer` requires `supervisor_id === actor`: `src/demo/db.ts:620`. `deliver` likewise: `src/demo/db.ts:874`. No QQD UI path. | P1 | Allow the QQD segment in those guards, keeping the same QC and file gates, and show the actions to QQD on the project page. | Yes, the same endpoints with a role rule. |
| SP-15 | FR-NT-003 (3187), 16.1 (3093) | In-app notifications cannot be disabled. | Checkbox: `src/features/settings/SettingsPage.tsx:128`. Store accepts `notify_in_app:false`: `src/demo/db.ts:1546`. | P1 | Remove the toggle, force `notify_in_app=true`, and reject false on the server. | Yes. `users/me/notification-preferences` validation. |
| SP-16 | 17.4 (3313) | Only valid statuses accepted. | An unknown status silently becomes `in_progress`: `src/api/rest-adapter.ts:140-143`. | P2 | Throw or flag an unknown status instead of guessing. | No |
| SP-17 | 13.4 (2713-2714), 13.5 | Moderator sees the held message in context. | Live held items have `context: []`: `src/api/rest-adapter.ts:375`. | P2 | Fetch the previous 5 messages for each held item, or ask the backend to include them. | Yes (optional). `context` in `GET /portal/messages/held`. |
| SP-18 | 11.3 (2341) | Refund and conduct tickets default to High. | Escalation priority is whatever the user picks: `src/demo/db.ts:1505`, `src/features/projects/extras.tsx:233-236`. | P2 | Default to High when the category is `refund_request` or `conduct`, on both client and server. | Yes. Ticket create default. |
| SP-19 | 14.6 (2942) | Refund minus the actual payment gateway fee. | Fee hard-coded at 2.5%: `src/demo/db.ts:1349`. | P2 | Use the Razorpay fee recorded at capture. | Yes. Store `gateway_fee` at capture. |
| SP-20 | 11.1 Training (2179-2186) | Rich text, embedded video, file attachments, assessment. Completion reports per module, per doer and per category. | Plain-text body, files as name strings: `src/types/domain.ts:558-564`. No per-doer report in `src/features/qqd/TrainingPage.tsx:55-61`. | P2 | Add a safe rich-text body, real file uploads and a per-doer completion table. | Yes. Training content and completions endpoints. |
| SP-21 | 5.2 (509-514) | No doer accepted after the 2h/4h SLA leads to open listing, then the supervisor executes. | Open pool unlocks only after 2 failed offers: `src/demo/db.ts:692`; self-assign same: `src/demo/db.ts:705`. | P2 | Also unlock the pool and self-assign when the sourcing SLA escalates. | Yes. Same endpoints, plus a time rule. |
| SP-22 | 13.6 (2763-2767), NFR-053 | History in pages of 50 on upward scroll, virtualised above 200, offline queue sends in order on reconnect. | Loads up to 5×100 messages at once: `src/api/rest-adapter.ts:195-207`. No virtualisation and no offline queue in `src/features/projects/ChatThread.tsx`. | P2 | Add infinite upward paging, a virtual list and a send queue. | No |
| SP-23 | NFR (deployment) | Live portal runs against the backend. | `vercel.json:3` builds `build:demo`, so the deployed site is the in-memory demo. | P2 | Confirm this is a preview only, and add a live build target for production. | No |
| SP-24 | NFR-025 (3854-3855) | Portal access restricted by IP allowlist or VPN. | Nothing in the app or `vercel.json`. | P2 | Add an edge allowlist or VPN in front of the portal and API. | Yes (infra). |
| SP-25 | 11.3 Complaint handling (2359-2377) | Support or QQD can grant an extra free revision, expedite, offer paid re-scoping, and reissue an invoice. | Text guidance only: `src/features/support/TicketDetailPage.tsx:23-25`. Only refund recommendation exists: `src/demo/db.ts:1332`. | P2 | Add ticket actions for "grant free revision" and "reissue invoice", and link to the paid-revision quote. | Yes. Ticket action endpoints. |
| SP-26 | 14.4 (2900), 14.6 (2950) | Credit note issued on every refund, referencing the invoice. | Refund rows have no credit note field (`src/types/domain.ts:449-471`); nothing shown in `src/features/qqd/RefundsPage.tsx`. | P2 | Show the credit note number and link once the backend issues it. | Yes. Invoicing service. |
| SP-27 | 4.2 (389), 11.3 (2373-2374) | Ban is Admin-only. QQD decides warning, suspension or removal. | QQD "removed" action: `src/demo/db.ts:1663-1672`. No distinction from a ban or blacklist. | P2 | Keep QQD removal, but do not write to the blacklist; route bans to AdminX. Document the difference. | Yes. Blacklist write restricted to Admin. |
| SP-28 | FR-SV-007 (2413-2414), 11.2 Workspace (2246-2255) | Supervisor cannot complete a doer assignment without recording the working link. | Offer and accept happen before the link; only doer start is gated: `src/demo/db.ts:718,919`. | P2 | Treat an assignment as "pending link" until the link is set, and confirm the reading with the PM. | Yes. Assignment state. |

**Severity counts:** P0 = 8 (SP-01 to SP-08), P1 = 7 (SP-09 to SP-15), P2 = 13 (SP-16 to SP-28).

## 4. Approved deviations (not gaps)

- **Revenue split.** 33% supervisor, 33% doer pool and 34% AssignX on the full quote (`src/lib/config.ts:121-122`, `src/lib/margin.ts:26-30`).
  - This replaces the PRD's "Internal cost estimate" field (2118-2119), the "level percentage" offer guidance (2232-2233) and the doer level cut (2.4/10.6).
  - It also replaces salaried supervisors and manual payroll (PRD 279). Supervisors are now paid per project through the disbursement queue with 194J TDS (`src/demo/db.ts:435-456,996-1009`).
- **INR-only quotes** (`src/lib/config.ts:124`, `src/demo/db.ts:514`). This replaces 7-currency quoting from the client's locale (PRD 2121, 2831-2847). FX columns remain in the ledger for later.
- **TDS threshold of ₹50,000 under 194J** (`src/lib/config.ts:130`). The PRD (2922, 3000) states 10% on cumulative FY payments with no threshold value. The cumulative method is unchanged (`src/demo/db.ts:459-466`).
