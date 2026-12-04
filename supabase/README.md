# Supabase Middleware Layer (`AssignX Supervisor`)

This folder contains the unified database migration and Edge Functions connecting **AssignX** (Client), **AssignX Supervisor** (`qqd`, `supervisor`, `support`), and **Dolancer** (`doer`) on top of the `assign-x` PostgreSQL schema.

## Included Components

- [0171_supervisor_portal_middleware.sql](file:///d:/AssignX%20Supervisor/supabase/migrations/0171_supervisor_portal_middleware.sql)
  - Extends `user_role` and `profiles` (`qqd`, `support`, categories, duty state, PAN hash, conduct flags) and stamps `assignx_role` + `segment` in `custom_access_token_hook`.
  - Adds `project_doers`, `workspace_logins` (`expert-01..50`), `doer_ratings`, `doer_conduct_log`, `refund_requests`, `portal_idempotency`, `portal_config`, and `portal_operator_preferences`.
  - Enforces `3`-project active cap and removes mandatory platform training blocker in `claim_project_as_doer` (`BR-021`, `BR-022`).
  - Locks `set_working_doc` to `aal2` Supervisors/QQD (`BR-018`) and updates `rating_level()` to `L1 / L2 / L3` (`>= 10 / 30` at `4.0`).
  - Adds message moderation (`state`, `held_reason`, `screen_note`), revokes direct client `INSERT` on `public.messages` (`BR-015`), and routes writes via `submit_screened_message`.
  - Delivers Dolancer's missing `payout_methods_doer`, `payouts_doer`, and `set_primary_payout_method` contracts + restores `security_barrier` on `projects_doer`.
- [portal-api](file:///d:/AssignX%20Supervisor/supabase/functions/portal-api/index.ts): Full REST router matching `/api/portal/*` with `aal2`, segment gating, BOLA scoping (`404`), idempotency keys, Section 194J TDS, and signed attachment URLs.
- [screen-message](file:///d:/AssignX%20Supervisor/supabase/functions/screen-message/index.ts): Fail-closed LLM chat screening gateway (`Claude Haiku < 800ms`) bypassing screening only for Supervisor/QQD/Support staff (`BR-014`, `BR-015`).
- [check-payout-account](file:///d:/AssignX%20Supervisor/supabase/functions/check-payout-account/index.ts) & [send-payout-code](file:///d:/AssignX%20Supervisor/supabase/functions/send-payout-code/index.ts): Closes Dolancer payout holder validation and verified-email OTP code security (`BACKEND-HANDOFF` §§6 & 7.1).
- [cron-middleware](file:///d:/AssignX%20Supervisor/supabase/functions/cron-middleware/index.ts): Handles `2h` offer expiry, `24h` quote auto-cancel, `14d` silent payout release markers, stalled queue broadcasts, and `30d` KYC raw PAN document purge (`BR-024`).
- [razorpay-refund-webhook](file:///d:/AssignX%20Supervisor/supabase/functions/razorpay-refund-webhook/index.ts): Verifies Razorpay HMAC-SHA256 refund webhooks (`RAZORPAY_WEBHOOK_SECRET`) and settles `refund_requests` idempotently via `portal_handle_refund_webhook`.

## Required Edge Function Secrets

Configure in Supabase Dashboard / CLI (never place secret keys inside frontend env files):

- `SUPABASE_URL` & privileged Supabase backend key (`SUPABASE_<BACKEND>_KEY`)
- `ANTHROPIC_API_KEY` (and optional `ANTHROPIC_SCREEN_MODEL`, default `claude-haiku-5-5`, and `SCREEN_TIMEOUT_MS`, default 800)
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAYX_ACCOUNT_NUMBER`
- `RESEND_API_KEY`, `RESEND_FROM_EMAIL`
- `CRON_WORKER_SECRET` (for `cron-middleware` `x-worker-secret` header)

## Frontend Live Mode Configuration

In `.env.live` or deployment environment variables:

```env
VITE_DEMO_MODE=false
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=<publishable-key>
```

When `VITE_API_BASE_URL` is left unset, [client.ts](file:///d:/AssignX%20Supervisor/src/api/client.ts) automatically routes `/api/portal/*` requests to `${VITE_SUPABASE_URL}/functions/v1/portal-api/api/portal/*`.

## Deploying (backend team)

The middleware is written here but deploys from the `assign-x` backend repo.

1. In a clean branch of `assign-x`, from this repo run:
   `npm run sync:backend -- ../path/to/assign-x` (dry run), then add `--write`.
   It copies migrations 0171+ and the nine middleware functions, puts shared helpers in
   `functions/_shared/portal/`, never deletes files and never copies secrets. It stops if a
   migration number is already taken.
2. Review the diff in `assign-x`, then `supabase db push` and deploy the nine functions.
3. Set the Edge Function secrets listed above, plus `CRON_WORKER_SECRET`,
   `RAZORPAY_WEBHOOK_SECRET` (for `razorpay-refund-webhook`), `PORTAL_APP_ORIGINS` (comma list of
   allowed Portal origins), `DOLANCER_APP_ORIGINS`, and `CLIENT_APP_ORIGINS` (for `client-checkout`).
4. Set three Vault secrets for the scheduler (0172):
   `portal_cron_url` (the cron-middleware function URL), `portal_cron_apikey` (publishable key),
   `cron_worker_secret` (same value as `CRON_WORKER_SECRET`).

Migration 0172 retires `auto-approve-stale-deliveries`, `expire-stale-quotes` and
`flag-unstaffed-projects` and schedules `portal-cron-middleware` every 5 minutes. Product
decision recorded: the 14-day silent payout release replaces the old 7-day auto-approve.

Migration 0173 is the quote write path. `portal_send_quote` and `portal_reopen_quote`
(service role only, called by `portal-api`) check the status, take INR only, split the
quote 33% doers / 33% supervisor / 34% AssignX (from `portal_config`),
write the `quotes` row the client checkout reads, set the project fields and post a system
message in the client thread (`messages.kind = 'system'`). `quotes_user` exposes `expires_at`.

Migration 0174 and the `client-checkout` function are the client API for the redesigned
client app: a `projects_client` view, client functions for submit, approve, changes (3 free),
flags (3, the third opens a ticket), rating and re-quote, and a `project_flags` table the
portal now reads. The contract is in [docs/CLIENT-API.md](../docs/CLIENT-API.md).

Migration 0175 is the payment handoff. `mark_project_paid` refuses a capture once the quote
has been expired for over 30 minutes, is idempotent on the payment id, alerts QQD on a
first payment and sends a paid extra revision straight back to work.
`portal_assign_supervisor` does the checked assign and reassign with alerts.

Migration 0176 adds the PRD categories `ai_automation` and `marketing` to `create_project`
(body otherwise unchanged from assign-x 0162) with default price sheets. portal-api maps
backend codes to the portal's short names in `functions/_shared/categories.ts`.

Migration 0177 is the offer loop: `portal_offer_doer`, Dolancer accept and decline
(`respond_to_doer_offer`, `claim_project_as_doer`), `portal_open_pool`, `portal_expire_offers`
(used by `cron-middleware`), automatic `expert-NN` workspace logins, and a `doer_pool` view
limited to the doer's own offers and opened pool projects.

Migration 0178 is the workspace link and start gate: `portal_config.workspace_hosts`,
`portal_set_working_link` (allow-list, client and doer messages), `set_working_doc` with the
same allow-list, and `start_work` requiring a link on the doer's own part.

Migration 0179 is chat through screening: thread access for every assigned doer and for QQD
before a supervisor, `chat_sender` (used by `screen-message`), the `messages_client` and
`messages_doer` views with PRD labels and the author's own held messages, realtime that never
broadcasts a held message, and alerts for everyone who should know.

Migration 0180 is files, quality check and delivery: the private `portal-files` bucket and
`project_files`, part-by-part submit (`submit_part`, `submit_for_review`), `portal_deliver`,
`portal_send_back`, `portal_submit_own_work`, and `project_files_client` with
`client_file_download` for the `client-files` function. Deploy it before the Dolancer build that
reads `projects_doer.part_submitted_at`.

Migration 0181 is approval to payout: TDS settings in `portal_config`, gross/TDS/net on
`razorpay_payouts`, `portal_release_project`, `portal_prepare_payout`, `portal_record_payout`,
`portal_disbursement_queue` and a ready-to-pay alert for QQD. portal-api needs
`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAYX_ACCOUNT_NUMBER` to send payouts.

Migration 0182 is notifications: the portal claims the templates it owns from
`notify-deliver` and queues them for `portal-notify`, scheduled every minute (Vault secret
`portal_notify_url`). `portal-notify` needs `RESEND_API_KEY` and `RESEND_FROM` (optional
`PORTAL_FROM`, `DOLANCER_FROM`), `PORTAL_APP_URL`, `DOLANCER_APP_URL` and `CLIENT_APP_URL` for
links, and for WhatsApp the same `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` and `WHATSAPP_TEMPLATE`
as assign-x. Without a setting, that channel is skipped and logged.

Migration 0183 is exceptions: ticket fields and internal notes on assign-x's tickets, ticket
reply/update/resolve, supervisor escalation, flag replies, third-flag routing, and refunds
(recommendation, fault decision, Razorpay refund with credits returned and a credit note).

Migration 0184 is ops safeguards: `portal_stalled_scan` (run by cron-middleware), supervisor
reminders instead of automatic silent release, the 10% chargeback reserve in
`portal_reserves`, payout-failure alerts, and `portal_money_attention` for the retry queue.

Migration 0185 closes remaining live parity gaps: verification / supervisor onboarding metadata
and decision RPCs (`portal_record_document_check`, `portal_assign_onboarding`,
`portal_decide_verification`, `portal_decide_supervisor_application`), `lessons` CMS columns,
`portal_rate_bands`, chat attachments (`project_files` `kind = 'chat'`), DB rate limiting
(`portal_check_rate_limit`), `portal_handle_refund_webhook`, and realtime broadcast triggers
for moderation, projects, notifications, and disbursements.

All of these migrations are safe to run more than once.
