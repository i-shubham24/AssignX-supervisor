-- Migration 0182: notifications for the PRD events, and staff alerts with quiet hours
-- (build list step 10).
--
-- Depends on 0171, 0172, 0175 and 0177. Safe to re-run.
--
-- assign-x already queues content-free rows in public.notifications and its notify-deliver
-- worker sends them by email (Resend), WhatsApp (Business API, pre-approved template) and push.
-- It only knows its own templates, though: every portal_* staff alert and the new events below
-- were being recorded as failed renders, and it has no preferences or quiet hours.
--
-- So the portal sends the templates it owns itself, with the backend team's worker untouched:
--   * a trigger marks portal-owned rows with a 'portal' delivery record, which notify-deliver
--     treats as done, and queues them in portal_notification_queue;
--   * the portal-notify Edge Function drains that queue every minute, honouring staff
--     preferences (portal_operator_preferences: channels, quiet hours, urgent alerts breaking
--     them), WhatsApp consent, the PRD's 10pm to 8am quiet period for clients and doers, and
--     WhatsApp falling back to email. Every send is logged in notification_deliveries.
--
-- New events (PRD 16.2, 16.3, 5.2): task submitted (client), new task to quote (QQD),
-- quote updated and expert assigned (client, added to 0173 and 0178), quote expiring in 24 hours
-- (client), offer expiring in 30 minutes (doer), and the approval reminder moved from day 6 to the
-- PRD's day 7.

-- 1. Which templates the portal sends ---------------------------------------------------------
create or replace function public.portal_owned_template(p_template text) returns boolean
language sql immutable as $$
  select p_template like 'portal\_%' escape '\'
      or p_template in ('work_invite', 'offer_expiring', 'task_submitted', 'quote_updated', 'quote_expiring', 'expert_assigned')
$$;

-- 2. The queue ------------------------------------------------------------------------------------
create table if not exists public.portal_notification_queue (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null unique references public.notifications (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  attempts integer not null default 0,
  due_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists portal_notification_queue_due_idx on public.portal_notification_queue (status, due_at);
alter table public.portal_notification_queue enable row level security;
alter table public.portal_notification_queue force row level security;
revoke all on public.portal_notification_queue from anon, authenticated;

create or replace function public.portal_claim_notification() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.portal_owned_template(new.template_type) then
    -- A 'skipped' delivery is terminal for assign-x's notify-deliver, so it never renders these.
    insert into public.notification_deliveries (notification_id, channel, status)
      values (new.id, 'portal', 'skipped');
    insert into public.portal_notification_queue (notification_id) values (new.id)
      on conflict (notification_id) do nothing;
  end if;
  return null;
end;
$$;
revoke all on function public.portal_claim_notification() from public, anon, authenticated;

drop trigger if exists notifications_portal_claim on public.notifications;
create trigger notifications_portal_claim
  after insert on public.notifications
  for each row execute function public.portal_claim_notification();

-- 3. Worker helpers (service role) -------------------------------------------------------------
-- Claim up to p_limit due rows, with everything the worker needs to decide and render.
create or replace function public.portal_claim_notifications(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'worker only' using errcode = '42501';
  end if;
  with picked as (
    select q.id from public.portal_notification_queue q
     where q.status = 'pending' and q.due_at <= now()
     order by q.due_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update skip locked
  ), claimed as (
    update public.portal_notification_queue q
       set status = 'sending', attempts = q.attempts + 1, updated_at = now()
      from picked where q.id = picked.id
    returning q.id, q.notification_id, q.attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'queue_id', c.id,
    'attempts', c.attempts,
    'notification_id', n.id,
    'recipient_id', n.recipient_id,
    'template', n.template_type,
    'deep_link', n.deep_link,
    'created_at', n.created_at,
    'project_code', p.code,
    'project_title', p.title,
    'project_category', p.category,
    'role', pr.role,
    'segment', pr.portal_segment,
    'country', pr.country,
    'whatsapp', case when pr.whatsapp_consent then pr.whatsapp end,
    'prefs', case when pref.operator_id is null then null else jsonb_build_object(
      'email', pref.notify_email, 'whatsapp', pref.notify_whatsapp,
      'quiet_from', pref.quiet_from, 'quiet_to', pref.quiet_to, 'urgent_breaks_quiet', pref.urgent_breaks_quiet) end
  )), '[]'::jsonb) into v_rows
  from claimed c
  join public.notifications n on n.id = c.notification_id
  left join public.projects p on p.id = n.entity_id and n.entity_type = 'project'
  left join public.profiles pr on pr.id = n.recipient_id
  left join public.portal_operator_preferences pref on pref.operator_id = n.recipient_id;
  return v_rows;
end;
$$;
revoke all on function public.portal_claim_notifications(integer) from public, anon, authenticated;
grant execute on function public.portal_claim_notifications(integer) to service_role;

-- Finish one row: sent, skipped or failed, or back to pending at p_due (quiet hours, retry).
create or replace function public.portal_finish_notification(p_queue uuid, p_status text, p_error text default null, p_due timestamptz default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'worker only' using errcode = '42501';
  end if;
  update public.portal_notification_queue set
    status = case when p_status in ('sent', 'skipped', 'failed', 'pending') then p_status else 'failed' end,
    due_at = coalesce(p_due, due_at),
    last_error = left(p_error, 300),
    updated_at = now()
  where id = p_queue;
end;
$$;
revoke all on function public.portal_finish_notification(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.portal_finish_notification(uuid, text, text, timestamptz) to service_role;

-- 4. New task: the client is told, QQD is alerted (30-minute quote target) -----------------------
create or replace function public.projects_new_task() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'submitted' then
    perform public.enqueue_notification(new.user_id, 'task_submitted', 'project', new.id, '/projects/' || new.id);
    perform public.portal_notify_segment('qqd', 'portal_new_task', new.id, '/quotes/' || new.id);
  end if;
  return null;
end;
$$;
revoke all on function public.projects_new_task() from public, anon, authenticated;

drop trigger if exists projects_new_task on public.projects;
create trigger projects_new_task
  after insert on public.projects
  for each row execute function public.projects_new_task();

-- 5. Time-based events (called by cron-middleware) ----------------------------------------------
create or replace function public.portal_notification_sweep()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_quotes integer;
  v_offers integer;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'worker only' using errcode = '42501';
  end if;

  -- Quote expiring within 24 hours, once per quote.
  with due as (
    select p.id, p.user_id from public.projects p
     where p.status = 'quoted'
       and p.quote_expires_at between now() and now() + interval '24 hours'
       and not exists (select 1 from public.notifications n
                        where n.template_type = 'quote_expiring' and n.entity_id = p.id
                          and n.created_at > coalesce(p.quote_sent_at, p.updated_at))
  )
  insert into public.notifications (recipient_id, template_type, entity_type, entity_id, deep_link)
    select user_id, 'quote_expiring', 'project', id, '/projects/' || id from due;
  get diagnostics v_quotes = row_count;

  -- Offer ending within 30 minutes, once per offer.
  with due as (
    select pd.id, pd.doer_id, pd.project_id from public.project_doers pd
     where pd.status = 'offered'
       and pd.offer_expires_at between now() and now() + interval '30 minutes'
       and not exists (select 1 from public.audit_log a where a.action = 'offer_expiring_sent' and a.entity_id = pd.id)
  ), sent as (
    insert into public.notifications (recipient_id, template_type, entity_type, entity_id, deep_link)
      select doer_id, 'offer_expiring', 'project', project_id, '/pool' from due
  )
  insert into public.audit_log (actor_id, action, entity_type, entity_id)
    select null, 'offer_expiring_sent', 'project_doer', id from due;
  get diagnostics v_offers = row_count;

  return jsonb_build_object('quote_expiring', v_quotes, 'offer_expiring', v_offers);
end;
$$;
revoke all on function public.portal_notification_sweep() from public, anon, authenticated;
grant execute on function public.portal_notification_sweep() to service_role;

-- PRD 16.2: approval reminders on day 3 and day 7 (assign-x 0078 sent day 3 and day 6). Same
-- signature, schedule and template; only the second reminder's day changes.
create or replace function public.remind_stale_deliveries()
  returns integer
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_count integer := 0;
  v_n integer;
begin
  with due as (
    select p.id, p.user_id from public.projects p
     where p.status = 'delivered' and p.delivered_at is not null
       and p.delivered_at < now() - interval '3 days'
       and not exists (select 1 from public.audit_log a where a.action = 'delivery_reminder_3' and a.entity_id = p.id)
  ), sent as (
    insert into public.notifications (recipient_id, template_type, entity_type, entity_id, deep_link)
      select user_id, 'delivery_reminder', 'project', id, '/projects/' || id::text from due
  )
  insert into public.audit_log (actor_id, action, entity_type, entity_id)
    select null, 'delivery_reminder_3', 'project', id from due;
  get diagnostics v_n = row_count;
  v_count := v_count + v_n;

  with due as (
    select p.id, p.user_id from public.projects p
     where p.status = 'delivered' and p.delivered_at is not null
       and p.delivered_at < now() - interval '7 days'
       and not exists (select 1 from public.audit_log a
                        where a.action in ('delivery_reminder_7', 'delivery_reminder_6') and a.entity_id = p.id)
  ), sent as (
    insert into public.notifications (recipient_id, template_type, entity_type, entity_id, deep_link)
      select user_id, 'delivery_reminder', 'project', id, '/projects/' || id::text from due
  )
  insert into public.audit_log (actor_id, action, entity_type, entity_id)
    select null, 'delivery_reminder_7', 'project', id from due;
  get diagnostics v_n = row_count;
  v_count := v_count + v_n;

  return v_count;
end;
$$;
revoke all on function public.remind_stale_deliveries() from public, anon, authenticated;

-- 6. Run portal-notify every minute (same Vault pattern as 0172) ----------------------------------
-- Vault secret per environment: portal_notify_url = https://<project>.supabase.co/functions/v1/portal-notify
-- (portal_cron_apikey and cron_worker_secret from 0172 are reused).
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice '0182: pg_cron is not installed; skipping the portal-notify schedule.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'portal-notify') then
    perform cron.unschedule('portal-notify');
  end if;
  perform cron.schedule(
    'portal-notify',
    '* * * * *',
    $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'portal_notify_url'),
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
