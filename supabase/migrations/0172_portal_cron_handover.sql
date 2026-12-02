-- Migration 0172: hand scheduled lifecycle jobs over to the portal middleware.
--
-- Depends on 0171 (supervisor portal middleware). Safe to re-run.
--
-- 1. Retire the old jobs the portal's cron-middleware now replaces. Leaving them on causes
--    real conflicts:
--      auto-approve-stale-deliveries (0039)  approves delivered work after 7 days, so the
--                                             PRD 14-day silent payout release (BR-007) never
--                                             fires and the client side is marked approved
--                                             when the PRD says it must stay unapproved.
--      expire-stale-quotes (0076/0148)        sends expired quotes back to "claimed" after
--                                             30 minutes, racing the PRD 6.8 rule (marked
--                                             expired, cancelled 24 hours later).
--      flag-unstaffed-projects (0039)         72-hour admin alert, superseded by the portal's
--                                             stalled monitor against the PRD 5.2 queue SLAs.
--    Their SQL functions are left in place (unused) so nothing that references them breaks.
--
-- 2. Schedule cron-middleware every 5 minutes. Like notify-drain (0160), the URL, apikey
--    and worker secret come from Vault, so this file holds no project-specific values.
--    Set these Vault secrets per environment before or after applying:
--      portal_cron_url       https://<project>.supabase.co/functions/v1/cron-middleware
--      portal_cron_apikey    the project's publishable key
--      cron_worker_secret    must equal the CRON_WORKER_SECRET Edge Function secret
--    If a secret is missing, net.http_post receives null and does nothing.

do $$
declare
  job text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice '0172: pg_cron is not installed; skipping schedule changes.';
    return;
  end if;

  foreach job in array array['auto-approve-stale-deliveries', 'expire-stale-quotes', 'flag-unstaffed-projects', 'portal-cron-middleware'] loop
    if exists (select 1 from cron.job where jobname = job) then
      perform cron.unschedule(job);
    end if;
  end loop;

  perform cron.schedule(
    'portal-cron-middleware',
    '*/5 * * * *',
    $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'portal_cron_url'),
        headers := jsonb_build_object(
          'content-type', 'application/json',
          'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'portal_cron_apikey'),
          'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_worker_secret')
        ),
        body := '{}'::jsonb
      );
    $cron$
  );
end $$;
