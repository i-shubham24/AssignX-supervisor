# Middleware gaps: what's left between AssignX and Dolancer

The portal and its Supabase middleware (`supabase/migrations/0171_supervisor_portal_middleware.sql`, `supabase/functions/*`) sit between the client app and Dolancer. Clients and doers never talk directly; every handoff passes through here. This is what still blocks one real project going from client submission to doer payout. Audit of 2026-12-01.

**Short names:** W = `supabase/functions/portal-api/routes-write.ts`, R = `routes-read.ts`, M = the 0171 migration.

## Already working

- Offer expiry and quote auto-cancel (the `cron-middleware` function).
- Fail-closed message screening.
- Document purge.
- Offer accept and decline RPCs (M:564-597).
- Supervisor rating of doers.

Other routes exist but are only partly done; see the build list below.

## Step 1 status

Done: 0171 safe to re-run, 0172 retires the clashing jobs and schedules `cron-middleware`,
notifications use `recipient_id`, ownership checks added to doer brief, history, moderation
(single and bulk, which now reports what actually changed), rating and refunds, and
`npm run sync:backend` copies everything into `assign-x`. Still open: the Dolancer chat and
working-link breaks below need steps 6 and 7.

## Step 2 status

Done: migration 0173. QQD quotes now go through one database function that checks the
status, applies the 33 / 33 / 34 split, writes the `quotes` row the client checkout
reads, updates the project and posts "A quote has been sent" (or "updated") in the client
chat. Paid revision quotes use the same function. `reopen-quote` is live. Payment is refused
when the quote expired more than 30 minutes earlier. Still open: the client checkout should
also refuse to create an order for an expired quote (`quotes_user.expires_at` is now there for
it; step 3), and the decisions below.

Decided by the project manager (2026-12-01):
- **INR only for now.** Every quote is in INR whatever the client's country.
- **Money split:** 33% supervisor, 33% doers, 34% AssignX, of the full quote. All doers on a
  project share the 33%, and offers can't go over it. AssignX keeps the rounding remainder and
  pays for any credits the client uses. The PRD's level-based doer cut (35/45/55%) no longer
  applies. Stored in `portal_config` so it can change without a code change.
- **Quote limit:** the existing 3-quotes-per-project cap counts updates too, so a project can be
  quoted or updated 3 times in total.

## Step 3 status

Done: migration 0174 and the `client-checkout` function. The client app reads its projects
from `projects_client` (PRD statuses, quote, limits and which buttons to show) and calls
functions to submit, approve, ask for changes, flag, rate and ask for a new quote.
`client-checkout` creates the Razorpay order and refuses an expired quote; the existing
payment webhook marks the project paid. Client flags now show in the portal. Contract for the
client app team: [CLIENT-API.md](CLIENT-API.md).

Defaults used until the PO decides:
- **One full payment per quote**, as in the PRD. The redesign's milestones are not modelled.
- **"Coordinator"** for the supervisor and **"[Discipline] Expert"** for doers.
- **Categories:** the redesign's 9 categories map onto the backend's 7 codes (table in
  CLIENT-API.md).

Not in this step: credits at checkout, chat and files (steps 7 and 8), and the paid revision
going back to work once it is paid (step 4).

## Step 4 status

Done: migration 0175 and portal-api changes.
- **Payment:** the client is told "Payment received", the project gets its invoice number and
  payment ref, and every on-duty QQD gets an alert (everyone in QQD if nobody is on duty). A
  replayed payment is ignored even after the project has moved on.
- **Paid extra revision:** once paid, it goes straight back to the same supervisor and doers,
  the revision count goes up and the supervisor is alerted. This was the gap left from step 3.
- **Assigning a supervisor** now checks the project is paid and unassigned (or, for a
  reassign, live, with a reason), that the person is a supervisor and not suspended, then
  alerts them (and the previous supervisor on a reassign). It returns their live load and
  whether the category is one of theirs, so the portal can warn.
- **Chat access:** QQD and Support can read and post in any client chat. Support can read the
  doer chat but not post there. Chats are read-only once a project is completed or cancelled.
  Staff now see who sent each message (client, coordinator, Support, doer code, or System)
  instead of everyone else showing as "Participant".
- **Alerts in the portal** have plain titles ("Payment received", "New project assigned").

Not in this step: email and WhatsApp copy for these alerts (step 10) and the stalled monitor
for the 15-minute assignment target (step 12).

Category names fixed (2026-12-01): the portal's short names (`writing`, `it`, ...) and the
backend's codes (`writing_content`, `it_software`, ...) are now translated in one place,
`supabase/functions/_shared/categories.ts`, on every portal-api read and write. Migration 0176
adds the two PRD categories the backend lacked (`ai_automation`, `marketing`), and the portal
gained "Cyber Security" for the backend's `cyber_security`. Both sides now have the same nine.

## Step 5 status

Done: migration 0177, portal-api and Dolancer changes.
- **Sending an offer** runs every check in one transaction: the supervisor owns the paid
  project, the doer is verified (KYC approved) and not suspended, they're under the live
  project limit (counted properly across old and new assignments), one open offer per part,
  and the offer fits the 33% doer share. Expiry comes from `portal_config` (2 hours). The doer
  gets the existing Dolancer "new work" alert.
- **Dolancer offers page** now shows only the doer's own live offers, plus projects a
  supervisor has opened to the pool. Before, every paid project went to every matching doer,
  skipping offers. Offers show when they end and the supervisor's note on the doer's part, and
  the doer can **decline** with an optional reason. The supervisor is alerted on accept,
  decline and expiry.
- **Accepting** (from an offer or the open pool) hands the doer a free `expert-NN` workspace
  login, and the login is freed when the part ends. QQD is alerted if the 50 run out.
- **Open pool** opens only after the configured number of failed offers and while doer share
  is left. A pool claim now creates a proper assignment, paid from what's left of the share.
- **Offer expiry** in cron is one database statement, so two runs can't double count.

Not in this step: the workspace link itself and the start gate (step 6).

## Step 6 status

Done: migration 0178, portal-api and Dolancer changes.
- **Workspace links** must be https on an approved provider (Figma, Google Docs and Drive,
  Canva, GitHub, Notion and the rest of the list), with no login, port or raw IP in them. The
  list lives in `portal_config.workspace_hosts`, matches the portal's own check, and also
  applies to the older `set_working_doc` RPC. Links are never fetched server side.
- **When a supervisor sets the first link** for a part, the client sees "A Design Expert has
  been allotted to your project" ("has joined" for a second part). The doer gets the link and
  their `expert-NN` workspace login in the doer chat, with an alert.
- **Start gate:** `start_work` only works once the doer's own part has a link, and doers on a
  second part can now start too (before, only the original doer could, with or without a link).
- **Dolancer** no longer has any code that sets the link (the screen was already hidden; the
  leftover function and hook are removed). Starting without a link shows "Your supervisor may
  not have shared the workspace link yet", in the demo too.

This also closes the earlier "Dolancer can't set the workspace link" break: it isn't supposed to.

## Step 7 status

Done: migration 0179, `screen-message`, portal-api and Dolancer changes.
- **Decision taken from the PRD (13.1):** doers post in the client chat themselves, shown to the
  client as "[Discipline] Expert". No relaying through the supervisor.
- **Who can talk where:** the client in their client chat; every assigned doer (not just the
  first) in both chats; QQD in the client chat as Coordinator until a supervisor takes over;
  the supervisor in both; Support in the client chat only. Chats are read-only once a project
  is completed or cancelled.
- **Screening:** clients and doers can only post through `screen-message`. It checks every
  message with Claude Haiku (`claude-haiku-5-5`, structured output, the project category and
  last five messages as context), using the PRD's rules: contact details for everyone,
  identity reveals for doers too, task content allowed. A timeout (800 ms by default), refusal
  or bad answer holds the message. Staff tokens are refused there; staff post through the
  portal and are never screened.
- **Held messages:** only the author and moderators see them. The client sees "being
  reviewed" with no reason (`messages_client`); a doer sees the reason (`messages_doer`, and in
  Dolancer). The moderators get an alert.
- **Realtime leak fixed:** the old trigger broadcast every new message, held ones included,
  to the whole thread. Now only visible messages are broadcast, and a held message is
  broadcast when it's approved.
- **Alerts:** new-message alerts go to everyone who should know (all assigned doers, QQD
  before a supervisor) and never for held messages.
- **Dolancer** sends through screening (it was blocked before), shows sender labels, and shows
  the doer's own held or removed messages with the reason.

Not in this step: Dolancer still only shows the doer chat. The backend now lets doers read and
post in the client chat, but Dolancer needs a client chat screen for it. Attachments are step 8.

## Step 8 status

Done: migration 0180, portal-api routes, a `client-files` function and a Dolancer change.
- **Doers submit their own part.** Doers work in the company workspace, so submitting means
  marking their part done (`submit_for_review` keeps its name, so Dolancer works unchanged).
  The project moves to final checks when every part is in; until then Dolancer shows "Your
  part is in". The supervisor is alerted either way.
- **Uploads:** the supervisor uploads snapshots (images, shown in the client chat), deliverables
  and quality reports. The real bytes decide the file type (PDF, Office, images, video, audio,
  PSD, ZIP, plain text); SVG, HTML and anything else are refused; 100 MB limit, 15 MB for
  snapshots. Files sit in a private bucket and open only through 2-minute signed links.
  There is no virus scanner in the stack yet: "clean" means the type was verified.
- **Quality check** completeness is worked out on the server from the category checklist,
  not trusted from the browser.
- **Delivery gates:** a complete checklist, at least one deliverable, and the originality
  report for written work. Delivery shows the files to the client, posts "Your work has been
  delivered", and frees each doer's slot and workspace login.
- **Send back** needs a reason, tells the doers in their chat, resets everyone's part, and
  alerts QQD on the third send-back. A revision hides delivered files again until the next
  delivery.
- **Silent release** only works 14 days after delivery, once. Progress updates are validated.
  A supervisor who did the work themselves can send it to final checks.
- **Client app:** `project_files_client` lists what the client can see; `client-files` gives a
  download link for snapshots any time and for delivered files after approval (PRD 9.4).

Not in this step: attachments on staff chat messages, and a real virus scanner.

## Step 9 status

Done: migration 0181 and portal-api payout routes, built on assign-x's own payout records
(`ledger_entries`, `razorpay_payouts`, the RazorpayX webhook) so there is one record of money.
- **Trigger:** client approval, or the supervisor's silent release 14 days after delivery. QQD
  gets a "Ready to pay" alert either way (24-hour target).
- **Release:** the ledger gets one leg per doer part (after any fault decision: full, partial
  or nothing), the supervisor's 33% share, and the platform take. Written once.
- **Each payout:** PAN on file (doer KYC approved, supervisor PAN on profile), a verified bank
  account or UPI, no payout block, then Section 194J TDS worked out on the payee's running total
  for the financial year (1 April, India time): nothing under ₹30,000, then 10% of the whole
  running total when it's crossed, then 10% of each payment. Gross, TDS and net are stored on
  the payout record, and portal-api sends it through RazorpayX.
- **Failures** stay in the queue with RazorpayX's reason and retry with the same amounts. Every
  payout and failure is logged in the append-only audit log.
- **Supervisors** are paid their share with `POST /api/portal/projects/:id/pay-supervisor`.
- **Dolancer's** last "1% under 194C" line now matches the PRD.

Open decisions:
- **Tax rule:** assign-x's admin payout path takes 0.1% TDS under Section 194-O plus 18% GST
  from payouts; the PRD (and this portal path) says 194J at 10% over ₹30,000 a year. The portal
  refuses a project the admin path already released, so they can't double-pay, but the product
  owner should confirm one rule. Rates and the threshold are settings in `portal_config`.
- **Supervisor TDS:** supervisors are staff, so their tax may differ from doers'. It has its own
  rate setting (`supervisor_tds_rate_bps`), set to the same 10% until someone decides.

Not in this step: the portal screen has no button for supervisor payouts yet (the route and the
queue data are there); booking the 10% reserve and releasing it after 90 days is step 12.

## Step 10 status

Done: migration 0182, a new `portal-notify` function, cron and portal-api changes.
- **The gap:** assign-x's `notify-deliver` only knows its own templates, so every staff alert
  and the new doer and client events were logged as failed and never emailed. It also had no
  preferences or quiet hours.
- **The fix, without touching the backend team's code:** the portal claims the notifications it
  owns (all staff alerts, offers, and the new client events below) so `notify-deliver` skips
  them, and `portal-notify` sends them every minute:
  - staff follow their settings: email and WhatsApp on or off, quiet hours, urgent alerts
    (new task, payment, held message, logins run out) breaking quiet if they allow it;
  - clients and doers get the PRD's 10pm to 8am quiet period in their local time;
  - WhatsApp only with consent, through the same pre-approved template as assign-x, and
    silently falls back to email if it fails; doers get no WhatsApp (PRD matrix);
  - one message per channel per event, every send logged, and copy that never names a doer,
    a payout or a margin (doer copy never shows the client's title).
- **New events:** task submitted (client), new task to quote (QQD, 30-minute target), quote
  updated, expert assigned, quote expiring within 24 hours (client), offer ending within 30
  minutes (doer), and the second approval reminder moved from day 6 to day 7.
- **Security fix:** saving notification settings copied the request body into the table, so
  one staff member could overwrite another's settings. It now saves known fields for the
  caller only, checks quiet hours, and keeps in-app alerts always on.

WhatsApp provider: the PRD names the WhatsApp Business API, which is what assign-x uses. Still
needed: Meta approval of the message template(s), and the environment settings below.

Not in this step: emailing a chat message only if it's still unread after 30 minutes, and
batching chat alerts (both P1); refund, flag-acknowledged and credits alerts come with step 11.

## Step 11 status

Done: migration 0183 and portal-api ticket, flag, escalation and refund routes.
- **Tickets** now work end to end on assign-x's tickets: reference numbers (SUP-000400 on),
  priority, the portal's fuller status (kept in step with assign-x's own status both ways),
  source, owner, resolution, and an event trail. Support and QQD reply, change, resolve; a
  resolution is required before closing. **Internal notes are never readable by the person who
  opened the ticket** (the old read rule would have shown them).
- **Flags:** the supervisor gets an urgent alert on every flag and answers it in the client chat
  (the flag is marked handled and the client is told). The third flag's ticket becomes
  critical and goes to Support and QQD.
- **Escalation:** a supervisor can open a Support ticket on their project.
- **Refunds:** Support recommends (one per ticket, only before approval or payout release,
  full or partial within what was paid, the 2.5% gateway fee kept on a full refund before any
  doer worked on it). The project's supervisor decides doer fault, which sets each doer's
  payout (company process failure pays them in full; partial splits by share). QQD executes it
  through Razorpay's refund API: refund ledger entry, credits returned to the client, a credit
  note number, the project cancelled on a full refund, the client told. If Razorpay doesn't
  answer, the refund stays locked so it can't be sent twice.

Open: what doers are paid on a refunded project. The fault decision is recorded on each doer's
line, but the payout queue only lists approved or released projects; the product owner should
confirm how a not-at-fault doer on a cancelled project gets paid.

Not in this step: Razorpay's refund webhook (marking a pending refund completed) and a credit
note PDF.

## Step 12 status

Done: migration 0184, cron-middleware and portal-api changes.
- **Stalled monitor:** every 5 minutes, each queue is checked against the PRD 5.2 limits:
  quote 30 min, assignment 15 min, finding a doer 2 hours, final checks 4 hours, held messages
  15 min, payouts 24 hours, and progress updates 48 hours. The owner hears once when an item
  passes its target; QQD leads (or all of QQD) hear once when it passes the escalation limit.
- **Silent release fixed:** cron was releasing payouts by itself 14 days after delivery. The PRD
  has the supervisor do it, so the supervisor now gets a reminder and releases it themselves.
- **Chargeback reserve:** whenever a project's platform take is booked (either release path),
  10% of it is held in `portal_reserves` and released after 90 days.
- **Retry queue:** `GET /api/portal/payouts/attention` lists failed payouts (with RazorpayX's
  reason), payouts and refunds stuck mid-send for over 15 minutes, and reserve totals. QQD is
  alerted when any payout fails, including failures RazorpayX reports later. A refund stuck
  mid-send can be cleared once QQD has checked Razorpay (`POST /api/portal/refunds/:id/resolve-stuck`).

Still open after step 12: spending the reserve on an actual chargeback (handled manually in Razorpay dashboard today).

## Build list complete

All 12 steps plus migration 0185 parity fixes are built. What still has to happen before real money and messages flow:
- **Deploy:** run `npm run sync:backend -- <assign-x> --write` on a branch of assign-x, review,
  `supabase db push`, deploy the nine functions (`razorpay-refund-webhook` included), and set the
  secrets (`PORTAL_APP_ORIGINS`, `RAZORPAY_WEBHOOK_SECRET`, etc.) and Vault values in
  `supabase/README.md`. Nothing here has run against a real database yet; every migration
  was syntax-checked only, so test on a staging project first.
- **Product owner decisions:** the TDS rule (194J vs assign-x's 194-O + GST) and the supervisor
  rate; how doers are paid on a refunded project; milestones vs one payment; whether unspent
  doer share goes to the doers or AssignX.
- **Ops:** Meta approval of the WhatsApp template; a virus scanner for uploads.
- **External app wiring still to finish:** Dolancer's client chat and the redesigned client app's
  wiring to `docs/CLIENT-API.md` (portal screens for supervisor payouts and retry/attention queue
  are now wired on `DisbursementPage`).

## Broken today

- ~~**Dolancer can't post chat.**~~ Fixed in step 7: Dolancer sends through `screen-message`.
- ~~**Dolancer can't set the workspace link.**~~ Fixed in step 6: by design only the supervisor sets it, and Dolancer no longer tries.
- **Notifications fail silently.** Both read and write query `user_id`; the column is `recipient_id` (R:406, W:408).
- **Two schedules clash.** The old 7-day auto-approve still runs, so the 14-day silent release never fires. The old quote-expiry and unstaffed jobs also overlap the new ones.
- **The migration can't be deployed as it is.** M lives in the portal repo instead of the backend monorepo, and two statements (M:264, M:268) fail on a re-run.

## Build list (in order)

| # | What | Needs a decision |
|---|---|---|
| 1 | **Done (2026-12-01).** **Deployable foundation**: move M into the backend repo, make it re-runnable, remove the old 7-day and quote jobs, schedule `cron-middleware`, fix the notifications column and the missing ownership checks | Confirm 14-day release replaces 7-day auto-approve |
| 2 | **Done (2026-12-01).** **Real quote write path**: write the `quotes` row with the split, check status, post the system message, reject payment on expired quotes, add re-quote | Decided: INR only, 33 / 33 / 34 |
| 3 | **Done (2026-12-01).** **Client API** for the redesign: submit, quote, pay order, approve, revise (3 free), flag, rate, re-quote | One full payment or milestones; "Coordinator" or named supervisor |
| 4 | **Done (2026-12-01).** **Paid to supervisor handoff**: QQD alert on payment, checks on assign, supervisor notification, QQD and Support access to the client chat | |
| 5 | **Done (2026-12-01).** **Offer loop**: harden offers (verified doers only, cap, expiry from config), an offers inbox in Dolancer with accept and decline, open pool limited to unlocked projects, workspace login on accept | |
| 6 | **Done (2026-12-01).** **Working link and start gate**: link allow-list, "expert allotted" message, doer notified, `start_work` needs a link; remove link editing from Dolancer | |
| 7 | **Done (2026-12-01).** **Chat through screening** for Dolancer and the client app, held messages shown to their author, second doer access, realtime | Does the doer post in the client thread as "[Discipline] Expert", or does the supervisor relay? |
| 8 | **Done (2026-12-01).** **Files, quality check and delivery**: upload and scan, snapshots, delivery gates, freeing doer slots, per-part submit | |
| 9 | **Done (2026-12-01).** **Approval to payout**: `approved_at`, cumulative TDS, RazorpayX transfer, payout records and ledger | TDS rule (PRD 194J 10% vs Dolancer 194C 1%). Supervisors are paid their 33% per project, so supervisor payouts are needed too |
| 10 | **Done (2026-12-02).** **Notifications** for every PRD event, plus staff alerts with quiet hours | WhatsApp provider and templates |
| 11 | **Done (2026-12-02).** **Exceptions**: flags with third-flag ticket, tickets module, refund recommendation, Razorpay refund applying the fault decision, credit notes | |
| 12 | **Done (2026-12-02).** **Ops safeguards**: stalled monitor against the real time limits, 10% reserve and 90-day release, payout retry queue | |

## Portal endpoints (closed by migration 0185)

All previously missing portal-api routes are now implemented in `routes-read.ts` and `routes-write.ts`:
- **Read:** queue partitions, project `margin_inr` / `held_count` / thread IDs, chat `attachments`, `chargeback-evidence` deliverables, `workspace-logins` metadata, transformed `/ledger` entries, doer stats/detail/projects (`doers[/:id[/projects]]`), verification queue (`doers?view=verification`), training (`training[/:id]`), `rate-reference` (`portal_rate_bands`), and `supervisor-applications`.
- **Write:** verification document check / assign / decide (`0185`), training create / edit / state (`lessons` + `lesson_questions`), supervisor applications checks / decide, workspace logins minting, `doer-brief` attachment visibility, and DB-backed `20/min` chat rate limiting.
