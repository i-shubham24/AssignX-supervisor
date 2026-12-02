-- Migration 0184: ops safeguards (build list step 12).
--
-- Depends on 0171, 0175, 0179, 0181 and 0182. Safe to re-run.
--
--   portal_stalled_scan      PRD 5.2 queue time limits, checked every 5 minutes by cron-middleware:
--                            the owner is alerted when an item passes its target, QQD leads when it
--                            passes the escalation limit. Each alert fires once per item and stage.
--   silent release           cron used to release payouts by itself 14 days after delivery; the PRD
--                            has the supervisor release them, so the supervisor is now alerted instead
--   portal_reserves          10% of the platform's margin held as a chargeback reserve when a
--                            project is released (PRD 14.6), released after 90 days
--   payout failures          QQD is alerted when any payout fails, including failures RazorpayX
--                            reports later through its webhook
--   portal_money_attention   the retry queue: failed payouts, and payouts or refunds stuck mid-send
--                            that need checking against Razorpay before anyone retries

-- 1. Stalled monitor -----------------------------------------------------------------------------
-- QQD leads, or all of QQD if nobody is marked lead.
create or replace function public.portal_notify_leads(p_template text, p_project uuid, p_link text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_n integer := 0;
begin
  for v_id in select id from public.profiles where portal_segment = 'qqd' and is_lead loop
    perform public.enqueue_notification(v_id, p_template, 'project', p_project, p_link);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    perform public.portal_notify_segment('qqd', p_template, p_project, p_link);
  end if;
end;
$$;
revoke all on function public.portal_notify_leads(text, uuid, text) from public, anon, authenticated;

create or replace function public.portal_stalled_scan()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_alerts integer := 0;
  v_key text;
begin
  perform public.portal_assert_service();

  for r in
    -- queue, project, owner (null = QQD segment), when the clock started, target, escalation limit
    select 'quote' as q, p.id, null::uuid as owner, p.created_at as since, interval '30 minutes' as target, interval '45 minutes' as esc
      from public.projects p where p.status in ('submitted', 'claimed')
    union all
    select 'assignment', p.id, null, coalesce(p.paid_at, p.updated_at), interval '15 minutes', interval '30 minutes'
      from public.projects p where p.status = 'paid' and p.supervisor_id is null
    union all
    select 'sourcing', p.id, p.supervisor_id, p.supervisor_assigned_at, interval '2 hours', interval '4 hours'
      from public.projects p
     where p.status in ('paid', 'in_progress') and p.supervisor_id is not null and not p.self_assigned
       and p.supervisor_assigned_at is not null
       and not exists (select 1 from public.project_doers pd where pd.project_id = p.id and pd.status in ('accepted', 'completed'))
    union all
    select 'qc', p.id, p.supervisor_id, coalesce(p.progress_updated_at, p.updated_at), interval '4 hours', interval '8 hours'
      from public.projects p where p.status = 'in_review'
    union all
    select 'progress', p.id, p.supervisor_id, coalesce(p.progress_updated_at, p.supervisor_assigned_at, p.updated_at), interval '48 hours', null
      from public.projects p where p.status = 'in_progress'
    union all
    select 'disbursement', p.id, null, coalesce(p.approved_at, p.payout_released_at), interval '24 hours', interval '36 hours'
      from public.projects p
     where (p.status = 'approved' or (p.status = 'delivered' and p.payout_released_at is not null))
       and exists (select 1 from public.project_doers pd where pd.project_id = p.id and pd.status in ('accepted', 'completed')
                     and pd.payout_status not in ('released', 'withheld'))
    union all
    select 'moderation', t.project_id, pj.supervisor_id, min(m.created_at), interval '15 minutes', interval '30 minutes'
      from public.messages m join public.threads t on t.id = m.thread_id join public.projects pj on pj.id = t.project_id
     where m.state = 'held'
     group by t.project_id, pj.supervisor_id
    union all
    -- BR-007: the supervisor releases after 14 days of client silence (no escalation stage).
    select 'release_due', p.id, p.supervisor_id, p.delivered_at, interval '14 days', null
      from public.projects p where p.status = 'delivered' and p.payout_released_at is null and p.delivered_at is not null
  loop
    continue when r.since is null;

    -- Past the target: tell the owner, once per item and clock start.
    if now() - r.since > r.target then
      v_key := 'stall_' || r.q || '_' || extract(epoch from r.since)::bigint;
      if not exists (select 1 from public.audit_log where action = v_key and entity_id = r.id) then
        if r.owner is null then
          perform public.portal_notify_segment('qqd', 'portal_late_' || r.q, r.id, '/stalled');
        else
          perform public.enqueue_notification(r.owner, 'portal_late_' || r.q, 'project', r.id, '/projects/' || r.id);
        end if;
        insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
          values (null, v_key, 'project', r.id, jsonb_build_object('queue', r.q, 'since', r.since));
        v_alerts := v_alerts + 1;
      end if;
    end if;

    -- Past the escalation limit: QQD leads.
    if r.esc is not null and now() - r.since > r.esc then
      v_key := 'stall_esc_' || r.q || '_' || extract(epoch from r.since)::bigint;
      if not exists (select 1 from public.audit_log where action = v_key and entity_id = r.id) then
        perform public.portal_notify_leads('portal_overdue', r.id, '/stalled');
        insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
          values (null, v_key, 'project', r.id, jsonb_build_object('queue', r.q, 'since', r.since));
        v_alerts := v_alerts + 1;
      end if;
    end if;
  end loop;

  -- Reserves past 90 days are released (PRD 14.6).
  update public.portal_reserves set released_at = now()
   where released_at is null and release_after <= now();

  return jsonb_build_object('alerts', v_alerts);
end;
$$;
revoke all on function public.portal_stalled_scan() from public, anon, authenticated;
grant execute on function public.portal_stalled_scan() to service_role;

-- 2. Chargeback reserve ----------------------------------------------------------------------------
create table if not exists public.portal_reserves (
  project_id uuid primary key references public.projects (id) on delete restrict,
  margin_paise bigint not null check (margin_paise >= 0),
  amount_paise bigint not null check (amount_paise >= 0),
  held_at timestamptz not null default now(),
  release_after timestamptz not null,
  released_at timestamptz,
  used_paise bigint not null default 0 check (used_paise >= 0)
);
alter table public.portal_reserves enable row level security;
alter table public.portal_reserves force row level security;
revoke all on public.portal_reserves from anon, authenticated;

-- Held whenever a project's platform take is booked, through either release path.
create or replace function public.ledger_hold_reserve() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.entry_type = 'platform_take' then
    insert into public.portal_reserves (project_id, margin_paise, amount_paise, release_after)
      values (new.project_id, new.amount_paise, floor(new.amount_paise * 0.1)::bigint, now() + interval '90 days')
      on conflict (project_id) do nothing;
  end if;
  return null;
end;
$$;
revoke all on function public.ledger_hold_reserve() from public, anon, authenticated;
drop trigger if exists ledger_hold_reserve on public.ledger_entries;
create trigger ledger_hold_reserve after insert on public.ledger_entries
  for each row execute function public.ledger_hold_reserve();

-- 3. Payout failures alert QQD, wherever they come from -------------------------------------------
create or replace function public.razorpay_payouts_failed_alert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if lower(coalesce(new.status, '')) in ('failed', 'reversed', 'rejected', 'cancelled')
     and lower(coalesce(old.status, '')) not in ('failed', 'reversed', 'rejected', 'cancelled') then
    perform public.portal_notify_segment('qqd', 'portal_payout_failed', new.project_id, '/disbursement');
  end if;
  return null;
end;
$$;
revoke all on function public.razorpay_payouts_failed_alert() from public, anon, authenticated;
drop trigger if exists razorpay_payouts_failed_alert on public.razorpay_payouts;
create trigger razorpay_payouts_failed_alert after update of status on public.razorpay_payouts
  for each row execute function public.razorpay_payouts_failed_alert();

-- 4. Retry queue --------------------------------------------------------------------------------------
create or replace function public.portal_money_attention()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_payouts jsonb;
  v_refunds jsonb;
  v_reserves jsonb;
begin
  perform public.portal_assert_service();

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', rp.id,
      'kind', case when lower(rp.status) in ('failed', 'reversed', 'rejected', 'cancelled') then 'failed' else 'stuck' end,
      'project_id', rp.project_id,
      'project_code', p.code,
      'role', rp.role,
      'payee', case when rp.role = 'supervisor' then pr.full_name else public.doer_code(rp.beneficiary_id) end,
      'project_doer_id', pd.id,
      'gross_inr', rp.gross_paise, 'tds_inr', rp.tds_paise, 'net_inr', rp.amount_paise,
      'status', rp.status,
      'reason', coalesce(rp.failure_reason,
                  case when lower(rp.status) = 'queued' then 'Prepared but RazorpayX never confirmed it. Check RazorpayX before retrying.' end),
      'attempts', rp.attempt + 1,
      'updated_at', coalesce(rp.status_event_at, rp.executed_at, rp.created_at)
    ) order by coalesce(rp.executed_at, rp.created_at) desc), '[]'::jsonb)
    into v_payouts
    from public.razorpay_payouts rp
    join public.projects p on p.id = rp.project_id
    left join public.profiles pr on pr.id = rp.beneficiary_id
    left join lateral (select id from public.project_doers x where x.project_id = rp.project_id and x.doer_id = rp.beneficiary_id limit 1) pd on true
   where lower(rp.status) in ('failed', 'reversed', 'rejected', 'cancelled')
      or (lower(rp.status) = 'queued' and rp.razorpay_payout_id is null and coalesce(rp.executed_at, rp.created_at) < now() - interval '15 minutes');

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', rr.id,
      'kind', case when rr.status = 'executing' then 'stuck' else 'failed' end,
      'project_id', rr.project_id, 'project_code', p.code,
      'amount_inr', coalesce(rr.refund_amount_paise, rr.amount),
      'reason', coalesce(rr.failure_reason, 'Sent to Razorpay with no answer recorded. Check the payment in Razorpay before trying again.'),
      'status', rr.status
    )), '[]'::jsonb)
    into v_refunds
    from public.refund_requests rr join public.projects p on p.id = rr.project_id
   where (rr.status = 'executing' and coalesce(rr.executed_at, rr.approved_at) < now() - interval '15 minutes')
      or (rr.status = 'awaiting_execution' and rr.failure_reason is not null);

  select jsonb_build_object(
      'held_inr', coalesce(sum(amount_paise - used_paise) filter (where released_at is null), 0),
      'released_inr', coalesce(sum(amount_paise - used_paise) filter (where released_at is not null), 0),
      'next_release_at', min(release_after) filter (where released_at is null))
    into v_reserves
    from public.portal_reserves;

  return jsonb_build_object('payouts', v_payouts, 'refunds', v_refunds, 'reserves', v_reserves);
end;
$$;
revoke all on function public.portal_money_attention() from public, anon, authenticated;
grant execute on function public.portal_money_attention() to service_role;

-- A refund stuck mid-send can be unlocked by QQD once they've checked Razorpay: either it went
-- through (record it with the Razorpay refund id) or it didn't (back to the queue).
create or replace function public.portal_resolve_stuck_refund(p_refund uuid, p_actor uuid, p_went_through boolean, p_razorpay_id text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status text;
begin
  perform public.portal_assert_service();
  select status into v_status from public.refund_requests where id = p_refund for update;
  if v_status is null then raise exception 'That refund was not found.' using errcode = 'P0002'; end if;
  if v_status <> 'executing' then raise exception 'This refund isn''t stuck.' using errcode = '55000'; end if;
  if p_went_through then
    if p_razorpay_id is null or p_razorpay_id !~ '^rfnd_[A-Za-z0-9]+$' then
      raise exception 'Enter the Razorpay refund id (it starts with rfnd_).' using errcode = '22023';
    end if;
    return public.portal_record_refund(p_refund, p_actor, p_razorpay_id, true, null);
  end if;
  return public.portal_record_refund(p_refund, p_actor, null, false, 'Checked in Razorpay: the refund did not go through.');
end;
$$;
revoke all on function public.portal_resolve_stuck_refund(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.portal_resolve_stuck_refund(uuid, uuid, boolean, text) to service_role;
