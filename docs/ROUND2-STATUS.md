# Supervisor Portal: round 2 status

Date: 2026-12-17. Brief: `docs/handoff/SUPERVISOR-ROUND2-PROMPT.md`. Nothing is committed; all changes are in the working tree.

Statuses: **Fixed** (done in the portal, tested), **Blocked by backend** (portal side done or fails closed; the named ticket or ask must land), **Needs a decision** (product or contract choice needed first).

Checks: `npm run verify` (now also type-checks `scripts/` and runs `test:contract`). The live smoke test (rule 5) was **not run**: Docker is not available on this machine.

## Gap table

| ID | Status | Where (file:line) | Note |
| --- | --- | --- | --- |
| SP-01 Categories | Fixed (portal half) | `src/lib/config.ts:89` configureCategories (SUB-001 `slug`/`name`/`expertLabel`, unknown slugs kept, config QC lists), `src/lib/config.ts:129` qcChecklistFor, `src/providers/SessionProvider.tsx:108`, `src/components/portal/pills.tsx:66`, `src/features/supervisor/QcReviewPage.tsx:44` (server QC template in live) | `GET /config/categories` itself is SUB-001 (backend). `CategorySlug` stays a closed union for routing and colours; new config categories show their own name through `category_raw`. |
| SP-02 Statuses | Fixed | unchanged; the SPN-01 illegal transition is gone (see SPN-01) | |
| SP-03 Chat posting | Blocked by backend (CH, chat-access.service) | portal side: SPN-02 rows below | Server still lets QQD post in both chats. |
| SP-04 Portal endpoints | Blocked by backend (PRT-001..016, QT, PO, RF, SUP, OPS, NT-006) | `src/api/contract.ts` (all builders and mappers), `src/api/live.ts`, `src/api/portal.ts:60` onwards, `scripts/qa-phase7-contract.ts` | Every planned call now sends the exact ticket shape (153 checks). Calls with no ticket fail closed and are listed in `docs/BACKEND-ASKS.md`. |
| SP-05 Stalled monitor | Blocked by backend (OPS-001) | `src/api/portal.ts:136` reads `GET /portal/sla-breaches?open=true` | Server cron is OPS-001. |
| SP-06 Token storage | Blocked by backend (AUTH-003) | unchanged | Needs httpOnly refresh cookie. |
| SP-07 Immutable log | Fixed (demo store); server log Blocked by backend (FND-005) | `src/demo/db.ts:1808` reopenQuote audit, `src/demo/db.ts:2209` change quote audit, `src/demo/db.ts:1671` ticket edit audit, `src/demo/db.ts:744` quote_version | |
| SP-08 Server permission suite | Fixed (suite), live run Blocked by backend (FND-002) | `scripts/qa-phase5-security-matrix.ts:145` | Fails when `PORTAL_API_URL` is set and any role credential is missing; `PORTAL_LIVE_MATRIX_REQUIRED=1` fails when the URL is missing. Uses ticket routes. |
| SP-09 Pre-doer refund | Fixed | unchanged; test no longer behind a silent guard | |
| SP-10 PAN on file | Blocked by backend (PRT-014 PAN hash) | unchanged | |
| SP-11 Categorise / decline | Fixed (decline, out-of-scope); recategorise Blocked by backend (ASK-QT-001-category) | `src/api/portal.ts:215` decline as QT-001 cancel, `src/features/qqd/QuoteComposerPage.tsx:107` | |
| SP-12 Deliverable visibility | Fixed | unchanged | |
| SP-13 Reserve and chargeback | Fixed | `src/features/qqd/DisbursementPage.tsx:81` parseMajorToMinor | Live chargeback entry is ASK-RF-003-manual. |
| SP-14 QQD assign / pay / deliver | Fixed | `src/routes/index.tsx:76` QC route open to QQD, `src/features/supervisor/QcReviewPage.tsx:111` | Same QC and file gates. |
| SP-15 In-app always on | Fixed | `src/api/portal.ts:448` NT-006 `{ email, whatsapp, push }` | Staff access to NT-006 is ASK-NT-006-staff. |
| SP-16 Unknown status | Fixed | unchanged | |
| SP-17 Held context (P0) | Fixed | `src/types/domain.ts:351`, `src/api/rest-adapter.ts:375` mapRestHeldItem, `src/api/rest-adapter.ts:402`, `src/features/moderation/ModerationPage.tsx`, test in `scripts/qa-phase7-contract.ts` section 1 | Status optional, each row mapped on its own, bad rows skipped. |
| SP-18 High priority default | Fixed | unchanged | |
| SP-19 Gateway fee | Fixed | unchanged; test now hard-asserts its fixture | |
| SP-20 Training content | Blocked by backend (PRT-016 attachments upload) | unchanged | |
| SP-21 Sourcing SLA fallback | Fixed | unchanged | |
| SP-22 Chat paging / offline | Fixed | `src/api/rest-adapter.ts:202` fetchRestMessagePage (`limit=50`, `before` = backend `nextCursor`), `src/api/hooks.ts:59` messagePagesOptions / `:66` useMessagePages (TanStack infinite query), `src/features/projects/ChatThread.tsx:153` loadEarlier, `:161` scroll anchor, `:206` load on upward scroll, `:231` live region for new incoming only, `src/lib/realtime.ts:41` applyChatEvent (socket upsert by id), `src/demo/db.ts:454` messagePage, test in `scripts/qa-phase7-contract.ts:352` section 11 | Newest 50 first; older pages come from the server and are prepended without a jump; the control hides when `hasMore` is false. Offline queue and the 200-row virtual list are unchanged. |
| SP-23 Deployment | Fixed | unchanged | |
| SP-24 IP allowlist | Needs a decision (infra) | none | Where to enforce (Vercel, WAF, backend). |
| SP-25 Complaint actions | Fixed (grant revision live); expedite and reissue Blocked by backend (ASK-SUP-003-expedite, ASK-PAY-003-reissue) | `src/api/portal.ts:408` `POST /portal/projects/:id/revisions/grant` | |
| SP-26 Credit note | Fixed | unchanged | |
| SP-27 Ban vs removal | Fixed | unchanged | |
| SP-28 Working link before assignment | Needs a decision (ASK-PRT-006-vs-SP-28) | demo `src/demo/db.ts:853`; live follows PRT-004/PRT-006 | |
| SPN-01 Paid change request | Fixed | `src/types/domain.ts:272` ChangeRequest, `src/demo/db.ts:2176`, `src/demo/db.ts:2209`, `src/demo/db.ts:761` payChangeRequest, `src/lib/margin.ts:36` projectSplit, `src/demo/db.ts:612`, `src/features/qqd/QuoteComposerPage.tsx` | Live endpoint is ASK-PRJ-006-change-quote. |
| SPN-02 QQD side writes | Fixed | `src/demo/db.ts:939` selfAssign, `:954` setWorkingLink (System post), `:998` postSnapshot (chat rules), `:1142` sendBack (System post), `:1181` submitOwnWork, `src/features/projects/ProjectWorkspace.tsx:201` | QQD keeps offer, payout amount, QC and deliver. |
| SPN-03 Payout step-up | Blocked by backend (ASK-PO-001-step-up) | `src/features/qqd/DisbursementPage.tsx:313`, `src/providers/SessionProvider.tsx:168`, `docs/BACKEND-ASKS.md` | Pay and Retry off in live mode; no call to a made-up route. |
| SPN-04 Screening unavailable | Fixed | `src/lib/config.ts:364` HELD_REASON_LABEL, `src/api/rest-adapter.ts` mapHeldReason | |
| SPN-05 Spec IDs in UI | Fixed | `src/features/settings/SettingsPage.tsx:129`, `src/features/projects/ProjectWorkspace.tsx:316`, `src/features/qqd/VerificationPage.tsx:98`, `src/features/supervisor/QcReviewPage.tsx:228`, `scripts/copy-guard.mjs:26` (JSX text) | |
| SPN-06 Trivial tests | Fixed | `scripts/qa-phase2-workflows.ts:45` expectRejected, fixture asserts before every guard, `tsconfig.scripts.json` (referenced from `tsconfig.json`) | The old SP-28 test passed on a ReferenceError; it now asserts the real message. |
| SPN-07 Store read roles | Fixed | `src/demo/db.ts:470` tickets, `:509` ledger and audit, disbursements, payoutAttention, refunds, verification | |
| SPN-08 Out-of-scope flag | Fixed | `src/api/contract.ts:129` categoryFromTicket, `src/features/qqd/QuoteComposerPage.tsx:107` | |
| SPN-09 requeued_at | Fixed | `src/demo/db.ts:1824`, `src/features/projects/queues.ts:67`, quote SLA clocks | |

## Counts (37 IDs)

- Fixed: 28. SP-01, 02, 07, 08, 09, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27 and SPN-01, 02, 04, 05, 06, 07, 08, 09. Where a row says the server half is blocked, the portal half is what is counted.
- Blocked by backend: 7. SP-03, 04, 05, 06, 10, 20 and SPN-03.
- Needs a decision: 2. SP-24, SP-28.
- Not done: 0.
