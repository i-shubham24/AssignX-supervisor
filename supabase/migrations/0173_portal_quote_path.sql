-- Migration 0173: the real quote write path for the portal (build list step 2).
--
-- Depends on 0171. Safe to re-run.
--
-- Before this, portal-api wrote quote fields straight onto projects: no quotes row (so the
-- client checkout, which prices from quotes_user, found nothing), no split, no status check,
-- and no message to the client. This adds:
--
--   0. portal_config     the 33 / 33 / 34 revenue split.
--   1. messages.kind      'user' (default) or 'system', so apps can render system notes apart.
--   2. portal_send_quote  QQD sends or updates a quote, or sends a paid revision quote.
--   3. portal_reopen_quote QQD sends an unpaid or expired quote back to the quote queue.
--   4. (moved to 0175)    mark_project_paid refuses a capture on an expired quote.
--   5. quotes_user        exposes expires_at so the client app can show and enforce it.
--
-- Both portal RPCs are service_role only: portal-api checks the caller's segment (QQD) and
-- passes the actor id. Money is integer minor units throughout.
--
-- Decided by the project manager (2026-12-01):
--   * Quotes are in INR only for now. The client's country no longer picks the currency.
--   * The quote splits 33% supervisor, 33% doers (one pool shared by every doer on the
--     project), and the rest (34%) to AssignX. Kept in portal_config so it can change without
--     a migration. The remainder after rounding goes to AssignX, so quotes_reconciles holds.
--     Credits a client redeems come out of AssignX's share.

-- 0. The revenue split ------------------------------------------------------------
alter table public.portal_config
  add column if not exists supervisor_share_pct integer not null default 33,
  add column if not exists doer_share_pct integer not null default 33;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'portal_config_split_check') then
    alter table public.portal_config add constraint portal_config_split_check check (
      supervisor_share_pct between 0 and 100 and doer_share_pct between 0 and 100
      and supervisor_share_pct + doer_share_pct <= 100
    );
  end if;
end $$;

-- 1. System messages ----------------------------------------------------------
alter table public.messages
  add column if not exists kind text not null default 'user';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'messages_kind_check') then
    alter table public.messages add constraint messages_kind_check check (kind in ('user', 'system'));
  end if;
end $$;

-- Post a system note into the client thread, creating the thread if needed. Internal helper.
create or replace function public.portal_post_system_message(p_project uuid, p_author uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread uuid;
  v_id uuid;
begin
  insert into public.threads (project_id, kind)
    values (p_project, 'user_supervisor')
    on conflict (project_id, kind) do nothing;
  select id into v_thread from public.threads where project_id = p_project and kind = 'user_supervisor';
  insert into public.messages (thread_id, author_id, body, state, kind)
    values (v_thread, p_author, p_body, 'delivered', 'system')
    returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.portal_post_system_message(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_post_system_message(uuid, uuid, text) to service_role;

-- 2. Send or update a quote -----------------------------------------------------
-- p_charge_minor is INR paise. p_currency must be 'INR' for now; it stays a parameter so other
-- currencies can come back without changing the signature. The doer, supervisor and AssignX
-- shares come from portal_config, never from the request. Returns a summary for the API.
drop function if exists public.portal_send_quote(uuid, uuid, text, bigint, integer, bigint, text, boolean);
create or replace function public.portal_send_quote(
  p_project uuid,
  p_actor uuid,
  p_currency text,
  p_charge_minor bigint,
  p_duration_hours integer,
  p_note text default null,
  p_paid_revision boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status public.project_status;
  v_category text;
  v_deadline timestamptz;
  v_revisions integer;
  v_revision_pending boolean;
  v_currency text := 'INR';
  v_rate bigint := 100;
  v_price_paise bigint;
  v_doer_pct integer;
  v_supervisor_pct integer;
  v_doer_paise bigint;
  v_commission bigint;
  v_take bigint;
  v_expires timestamptz;
  v_sheet uuid;
  v_quote uuid;
  v_updating boolean;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'quotes are sent through the portal API' using errcode = '42501';
  end if;
  if p_charge_minor is null or p_charge_minor <= 0 then
    raise exception 'Enter a quote amount above zero.' using errcode = '22023';
  end if;
  if p_duration_hours is null or p_duration_hours <= 0 or p_duration_hours > 24 * 90 then
    raise exception 'Enter a delivery duration.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the coordinator note under 500 characters.' using errcode = '22023';
  end if;

  select p.status, p.category, p.deadline_utc, coalesce(p.user_revision_count, 0), p.paid_revision_pending
    into v_status, v_category, v_deadline, v_revisions, v_revision_pending
    from public.projects p
    where p.id = p_project
    for update;
  if v_status is null then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;

  if p_paid_revision then
    -- A paid revision applies to delivered work once the 3 free revisions are used, or
    -- updates a paid revision quote that is still unpaid.
    if not (v_status = 'delivered' or (v_status = 'quoted' and v_revision_pending)) then
      raise exception 'Paid revision quotes apply only to delivered work.' using errcode = '55000';
    end if;
    if v_revisions < 3 and not v_revision_pending then
      raise exception 'The client still has free revisions left.' using errcode = '55000';
    end if;
    v_updating := v_status = 'quoted';
  else
    if v_status not in ('submitted', 'claimed', 'quoted') or (v_status = 'quoted' and v_revision_pending) then
      raise exception 'This project can''t be quoted now.' using errcode = '55000';
    end if;
    v_updating := v_status = 'quoted';
  end if;

  -- INR only for now (PM decision).
  if upper(coalesce(p_currency, '')) <> 'INR' then
    raise exception 'Quotes are in INR for now.' using errcode = '22023';
  end if;
  v_price_paise := p_charge_minor;

  -- PRD 6.8: the quote expires at the client deadline minus the delivery duration, and a quote
  -- that is already expired cannot be sent. No deadline means no expiry.
  if v_deadline is not null then
    v_expires := v_deadline - make_interval(hours => p_duration_hours);
    if v_expires <= now() then
      raise exception 'The client''s deadline can''t be met with this delivery duration.' using errcode = '22023';
    end if;
  end if;

  -- 33 / 33 / 34 split (portal_config). Floors to whole paise; AssignX keeps the remainder.
  select doer_share_pct, supervisor_share_pct into v_doer_pct, v_supervisor_pct
    from public.portal_config where id = 1;
  v_doer_pct := coalesce(v_doer_pct, 33);
  v_supervisor_pct := coalesce(v_supervisor_pct, 33);
  v_doer_paise := v_price_paise * v_doer_pct / 100;
  v_commission := v_price_paise * v_supervisor_pct / 100;
  v_take := v_price_paise - v_doer_paise - v_commission;

  select id into v_sheet from public.price_sheets where category = v_category order by version desc limit 1;

  insert into public.quotes (
    project_id, price_sheet_id, user_price_paise, doer_payout_paise, supervisor_commission_paise,
    platform_take_paise, delivery_at, expires_at, doer_brief, charge_currency, charge_amount_minor,
    fx_paise_per_unit
  ) values (
    p_project, v_sheet, v_price_paise, v_doer_paise, v_commission,
    v_take, now() + make_interval(hours => p_duration_hours), v_expires, null, v_currency, p_charge_minor,
    v_rate
  ) returning id into v_quote;

  update public.projects set
    status = 'quoted',
    user_price_paise = v_price_paise,
    quote_currency = v_currency,
    quote_amount_inr = v_price_paise,
    expected_doer_cost_inr = v_doer_paise,
    delivery_duration_hours = p_duration_hours,
    quote_note = coalesce(v_note, case when p_paid_revision then 'Paid additional revision.' end),
    quote_expires_at = v_expires,
    quote_sent_at = now(),
    qqd_id = p_actor,
    paid_revision_pending = p_paid_revision,
    updated_at = now()
  where id = p_project;

  perform public.portal_post_system_message(
    p_project, p_actor,
    case
      when p_paid_revision and v_updating then 'Your paid revision quote has been updated'
      when p_paid_revision then 'A paid revision quote has been sent'
      when v_updating then 'Your quote has been updated'
      else 'A quote has been sent'
    end
  );

  -- A changed quote doesn't change the status, so assign-x's status alert won't fire (PRD 16.2).
  if v_updating then
    perform public.enqueue_notification(
      (select user_id from public.projects where id = p_project), 'quote_updated', 'project', p_project, '/projects/' || p_project);
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, case when v_updating then 'quote_updated' else 'quote_sent' end, 'project', p_project,
      jsonb_build_object('quote_id', v_quote, 'currency', v_currency, 'price_paise', v_price_paise,
        'doer_share_paise', v_doer_paise, 'supervisor_share_paise', v_commission, 'platform_share_paise', v_take,
        'paid_revision', p_paid_revision));

  return jsonb_build_object(
    'quote_id', v_quote,
    'project_id', p_project,
    'status', 'awaiting_payment',
    'currency', v_currency,
    'charge_minor', p_charge_minor,
    'price_paise', v_price_paise,
    'doer_share_paise', v_doer_paise,
    'supervisor_share_paise', v_commission,
    'platform_share_paise', v_take,
    'expires_at', v_expires,
    'updated', v_updating
  );
end;
$$;
revoke all on function public.portal_send_quote(uuid, uuid, text, bigint, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.portal_send_quote(uuid, uuid, text, bigint, integer, text, boolean) to service_role;

-- 3. Reopen a quote ---------------------------------------------------------------
-- Internal: clear the quote fields, move the project back to the quote queue and tell the
-- client. Callers check who may do this and when. Not granted to anyone; only the SECURITY
-- DEFINER functions here (QQD reopen, client re-quote in 0174) call it.
create or replace function public.portal_reset_quote(p_project uuid, p_actor uuid, p_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.projects set
    status = 'submitted',
    user_price_paise = null,
    quote_amount_inr = null,
    quote_note = null,
    quote_expires_at = null,
    quote_sent_at = null,
    delivery_duration_hours = null,
    paid_revision_pending = false,
    cancelled_at = null,
    cancellation_reason = null,
    updated_at = now()
  where id = p_project;
  perform public.portal_post_system_message(p_project, p_actor, p_message);
end;
$$;
revoke all on function public.portal_reset_quote(uuid, uuid, text) from public, anon, authenticated;

-- QQD sends an unpaid quote, or one cancelled because it expired, back to the quote queue.
create or replace function public.portal_reopen_quote(p_project uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status public.project_status;
  v_reason text;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'quotes are reopened through the portal API' using errcode = '42501';
  end if;

  select status, cancellation_reason into v_status, v_reason
    from public.projects where id = p_project for update;
  if v_status is null then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if not (v_status = 'quoted' or (v_status = 'cancelled' and v_reason = 'quote_expired')) then
    raise exception 'Only an unpaid quote can be reopened.' using errcode = '55000';
  end if;

  perform public.portal_reset_quote(p_project, p_actor, 'We''re preparing a new quote for you');

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'quote_reopened', 'project', p_project, jsonb_build_object('from_status', v_status));

  return jsonb_build_object('project_id', p_project, 'status', 'awaiting_quote');
end;
$$;
revoke all on function public.portal_reopen_quote(uuid, uuid) from public, anon, authenticated;
grant execute on function public.portal_reopen_quote(uuid, uuid) to service_role;

-- 4. Payment rejecting an expired quote now lives in 0175 (mark_project_paid), together with
--    the rest of the payment handoff.

-- 5. Let the client app see when its quote expires -------------------------------------
-- Columns are appended at the end (CREATE OR REPLACE VIEW cannot reorder them).
create or replace view public.quotes_user as
  select q.id, q.project_id, q.user_price_paise, q.delivery_at, q.created_at,
    q.charge_currency, q.charge_amount_minor, q.expires_at
  from public.quotes q
  join public.projects p on p.id = q.project_id
  where p.user_id = (select auth.uid());
