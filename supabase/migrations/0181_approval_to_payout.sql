-- Migration 0181: from approval to payout (build list step 9).
--
-- Depends on 0171, 0173, 0177 and 0180. Safe to re-run.
--
-- PRD 14.5: QQD pays each doer separately through RazorpayX within 24 hours of client approval
-- (or a supervisor's silent release 14 days after delivery). TDS is Section 194J at 10 percent,
-- worked out on the payee's cumulative payments in the financial year, not per payment, and every
-- payout record shows gross, TDS and net. PAN must be on file. Supervisors are paid their 33%
-- share (project manager decision, 2026-12-01).
--
-- Before this, portal-api's payout route worked out TDS as if every payment were the first of
-- the year, sent no money and wrote no ledger. This builds on assign-x's own payout system so
-- there is one record of money: ledger_entries legs (release_doer, release_supervisor,
-- platform_take, tax) and razorpay_payouts (one row per project and payee, updated by the
-- existing RazorpayX webhook).
--
--   portal_config            TDS rate and yearly threshold for doers and for supervisors
--   razorpay_payouts         + gross, TDS, net basis, failure reason, who executed it
--   portal_release_project   writes the ledger legs once: one per doer part (after any fault
--                            decision), the supervisor share, the platform take
--   portal_prepare_payout    PAN, payout method and block checks, cumulative-year TDS, the payout
--                            row and tax leg; portal-api then calls RazorpayX
--   portal_record_payout     stores RazorpayX's answer; failures stay in the retry queue
--   portal_disbursement_queue  what QQD's disbursement page shows
--   ready-to-pay alert       QQD hears when a project is approved or silently released
--
-- OPEN: assign-x's admin release path (release_payout, write_tax_legs) withholds 0.1% TDS under
-- Section 194-O plus 18% GST from payouts. This portal path follows the PRD (194J 10% over the
-- threshold). The two must not both run on one project (portal_release_project refuses a
-- project the admin path already released) and the product owner should confirm which rule is
-- correct. The supervisor rate is a separate setting because supervisors are staff.

-- 1. Settings ---------------------------------------------------------------------------------
alter table public.portal_config
  add column if not exists tds_rate_bps integer not null default 1000 check (tds_rate_bps between 0 and 10000),
  add column if not exists tds_fy_threshold_paise bigint not null default 3000000 check (tds_fy_threshold_paise >= 0),
  add column if not exists supervisor_tds_rate_bps integer not null default 1000 check (supervisor_tds_rate_bps between 0 and 10000);

-- 2. Payout records carry the TDS working --------------------------------------------------------
alter table public.razorpay_payouts
  add column if not exists gross_paise bigint check (gross_paise is null or gross_paise >= 0),
  add column if not exists tds_paise bigint check (tds_paise is null or tds_paise >= 0),
  add column if not exists fy_paid_before_paise bigint,
  add column if not exists fy_start date,
  add column if not exists failure_reason text,
  add column if not exists executed_by uuid references public.profiles (id) on delete set null,
  add column if not exists executed_at timestamptz;

-- 3. Financial year and TDS ------------------------------------------------------------------------
-- The Indian financial year starts on 1 April, in India time.
create or replace function public.fy_start(p_at timestamptz) returns date
language sql immutable as $$
  select case
    when extract(month from (p_at at time zone 'Asia/Kolkata')) >= 4
      then make_date(extract(year from (p_at at time zone 'Asia/Kolkata'))::int, 4, 1)
    else make_date(extract(year from (p_at at time zone 'Asia/Kolkata'))::int - 1, 4, 1)
  end
$$;

-- Gross already paid to this payee this financial year, on any other project, counting every
-- payout that has not failed.
create or replace function public.portal_fy_gross_paid(p_beneficiary uuid, p_exclude_project uuid)
returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(coalesce(rp.gross_paise, rp.amount_paise)), 0)::bigint
    from public.razorpay_payouts rp
   where rp.beneficiary_id = p_beneficiary
     and rp.project_id is distinct from p_exclude_project
     and coalesce(rp.fy_start, public.fy_start(rp.created_at)) = public.fy_start(now())
     and lower(rp.status) not in ('failed', 'reversed', 'rejected', 'cancelled')
$$;
revoke all on function public.portal_fy_gross_paid(uuid, uuid) from public, anon, authenticated;

-- PRD 14.5: nothing below the yearly threshold; once crossed, the deduction covers the whole
-- cumulative amount from that point (capped at this payment); after that, the rate on each payment.
create or replace function public.tds_on_payment(p_before bigint, p_gross bigint, p_rate_bps integer, p_threshold bigint)
returns bigint
language sql immutable as $$
  select case
    when p_gross <= 0 or p_rate_bps <= 0 then 0
    when p_before + p_gross <= p_threshold then 0
    when p_before > p_threshold then floor(p_gross::numeric * p_rate_bps / 10000)::bigint
    else least(p_gross, floor((p_before + p_gross)::numeric * p_rate_bps / 10000)::bigint)
  end
$$;

-- 4. Release: the ledger legs, written once -------------------------------------------------------
create or replace function public.portal_release_project(p_project uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_quote public.quotes;
  v_block text;
  v_credit bigint;
  v_doers bigint := 0;
  v_part record;
  v_gross bigint;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'payouts go through the portal API' using errcode = '42501';
  end if;
  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if not (v_row.status = 'approved' or (v_row.status = 'delivered' and v_row.payout_released_at is not null)) then
    raise exception 'Payout opens after client approval or a silent release.' using errcode = '55000';
  end if;
  v_block := public.payout_block_reason(p_project);
  if v_block is not null then
    raise exception 'Payout is blocked: %.', v_block using errcode = '55000';
  end if;
  if exists (select 1 from public.ledger_entries where project_id = p_project and idempotency_key = p_project::text || '_release_doer') then
    raise exception 'This project was released through the admin payout path. Pay it there.' using errcode = '55000';
  end if;

  -- Already released: nothing to write again.
  if exists (select 1 from public.ledger_entries where project_id = p_project and entry_type = 'platform_take'
              and idempotency_key = p_project::text || '_platform_take') then
    return jsonb_build_object('project_id', p_project, 'released', false);
  end if;

  select * into v_quote from public.quotes where project_id = p_project order by created_at desc limit 1;
  if v_quote.id is null then
    raise exception 'There is no quote to pay from.' using errcode = '55000';
  end if;

  -- One leg per doer part, after the supervisor's fault decision (PRD 6.6, 11.3).
  for v_part in
    select id, doer_id, payout_amount_inr, liability_decision, partial_payout_inr
      from public.project_doers
     where project_id = p_project and status in ('accepted', 'completed')
  loop
    v_gross := case
      when v_part.liability_decision = 'at_fault' then 0
      when v_part.liability_decision = 'partial' then least(v_part.payout_amount_inr, coalesce(v_part.partial_payout_inr, v_part.payout_amount_inr))
      else v_part.payout_amount_inr
    end;
    if v_gross > 0 then
      insert into public.ledger_entries (project_id, entry_type, amount_paise, beneficiary_id, idempotency_key)
        values (p_project, 'release_doer', v_gross, v_part.doer_id, p_project::text || '_release_doer_' || v_part.id::text)
        on conflict (idempotency_key, entry_type) do nothing;
      v_doers := v_doers + v_gross;
    else
      update public.project_doers set payout_status = 'withheld' where id = v_part.id;
    end if;
  end loop;

  if v_row.supervisor_id is not null and coalesce(v_quote.supervisor_commission_paise, 0) > 0 then
    insert into public.ledger_entries (project_id, entry_type, amount_paise, beneficiary_id, idempotency_key)
      values (p_project, 'release_supervisor', v_quote.supervisor_commission_paise, v_row.supervisor_id, p_project::text || '_release_supervisor')
      on conflict (idempotency_key, entry_type) do nothing;
  end if;

  select coalesce(sum(amount_paise), 0) into v_credit
    from public.ledger_entries where project_id = p_project and entry_type = 'credit';
  insert into public.ledger_entries (project_id, entry_type, amount_paise, beneficiary_id, idempotency_key)
    values (p_project, 'platform_take',
      greatest(v_quote.user_price_paise - v_credit - coalesce(v_quote.supervisor_commission_paise, 0) - v_doers, 0),
      null, p_project::text || '_platform_take')
    on conflict (idempotency_key, entry_type) do nothing;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'portal_release', 'project', p_project,
      jsonb_build_object('doer_gross_paise', v_doers, 'supervisor_paise', v_quote.supervisor_commission_paise));
  return jsonb_build_object('project_id', p_project, 'released', true);
end;
$$;
revoke all on function public.portal_release_project(uuid, uuid) from public, anon, authenticated;
grant execute on function public.portal_release_project(uuid, uuid) to service_role;

-- 5. Prepare one payout ------------------------------------------------------------------------
-- p_role is 'doer' or 'supervisor'. Returns what portal-api needs to call RazorpayX. A retry of a
-- failed payout reuses the amounts worked out the first time, so TDS never shifts between tries.
create or replace function public.portal_prepare_payout(p_project uuid, p_beneficiary uuid, p_role text, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.razorpay_payouts;
  v_method record;
  v_kyc public.kyc_status;
  v_pan text;
  v_gross bigint;
  v_before bigint;
  v_tds bigint;
  v_net bigint;
  v_rate integer;
  v_threshold bigint;
  v_attempt integer;
  v_key text;
  v_row_id uuid;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'payouts go through the portal API' using errcode = '42501';
  end if;
  if p_role not in ('doer', 'supervisor') then
    raise exception 'Unknown payee.' using errcode = '22023';
  end if;

  perform public.portal_release_project(p_project, p_actor);

  -- PAN before any payout (PRD 14.5): doers through approved KYC, supervisors on their profile.
  if p_role = 'doer' then
    select status into v_kyc from public.kyc where doer_id = p_beneficiary;
    if v_kyc is distinct from 'approved' then
      raise exception 'This doer''s PAN and identity aren''t verified yet.' using errcode = '55000';
    end if;
  else
    select pan_hash into v_pan from public.profiles where id = p_beneficiary;
    if v_pan is null then
      raise exception 'This supervisor has no PAN on file.' using errcode = '55000';
    end if;
  end if;

  select razorpay_fund_account_id, method_type into v_method
    from public.payout_methods
   where beneficiary_id = p_beneficiary and razorpay_fund_account_id is not null
   order by is_primary desc nulls last, created_at desc limit 1;
  if v_method.razorpay_fund_account_id is null then
    raise exception 'This payee hasn''t added a verified bank account or UPI yet.' using errcode = '55000';
  end if;

  select * into v_existing from public.razorpay_payouts
    where project_id = p_project and beneficiary_id = p_beneficiary for update;
  if v_existing.id is not null and lower(v_existing.status) not in ('failed', 'reversed', 'rejected', 'cancelled') then
    raise exception 'This payout was already sent.' using errcode = '55000';
  end if;

  if v_existing.id is not null and v_existing.gross_paise is not null then
    v_gross := v_existing.gross_paise;
    v_before := v_existing.fy_paid_before_paise;
    v_tds := v_existing.tds_paise;
    v_net := v_existing.amount_paise;
    v_attempt := v_existing.attempt + 1;
  else
    select coalesce(sum(amount_paise), 0) into v_gross
      from public.ledger_entries
     where project_id = p_project and beneficiary_id = p_beneficiary
       and entry_type = case when p_role = 'doer' then 'release_doer'::public.ledger_entry_type else 'release_supervisor'::public.ledger_entry_type end;
    if v_gross <= 0 then
      raise exception 'Nothing is due to this payee on this project.' using errcode = '55000';
    end if;
    select case when p_role = 'doer' then tds_rate_bps else supervisor_tds_rate_bps end, tds_fy_threshold_paise
      into v_rate, v_threshold from public.portal_config where id = 1;
    v_before := public.portal_fy_gross_paid(p_beneficiary, p_project);
    v_tds := public.tds_on_payment(v_before, v_gross, coalesce(v_rate, 1000), coalesce(v_threshold, 3000000));
    v_net := v_gross - v_tds;
    v_attempt := coalesce(v_existing.attempt + 1, 0);
    if v_tds > 0 then
      insert into public.ledger_entries
        (project_id, entry_type, amount_paise, beneficiary_id, idempotency_key, tax_line_type, tax_amount_paise)
        values (p_project, 'tax', v_tds, p_beneficiary, p_project::text || '_tds_' || p_beneficiary::text, 'tds_194j', v_tds)
        on conflict (idempotency_key, entry_type) do nothing;
    end if;
  end if;

  if v_net <= 0 then
    raise exception 'After TDS nothing is left to transfer.' using errcode = '55000';
  end if;

  -- RazorpayX accepts up to 36 characters; one key per attempt.
  v_key := md5(p_project::text || ':' || p_beneficiary::text || ':' || v_attempt::text);

  if v_existing.id is null then
    insert into public.razorpay_payouts (
      project_id, beneficiary_id, role, fund_account_id, amount_paise, status, idempotency_key, attempt,
      gross_paise, tds_paise, fy_paid_before_paise, fy_start, executed_by
    ) values (
      p_project, p_beneficiary, p_role, v_method.razorpay_fund_account_id, v_net, 'queued', v_key, v_attempt,
      v_gross, v_tds, v_before, public.fy_start(now()), p_actor
    ) returning id into v_row_id;
  else
    update public.razorpay_payouts set
      fund_account_id = v_method.razorpay_fund_account_id, amount_paise = v_net, status = 'queued',
      idempotency_key = v_key, attempt = v_attempt, razorpay_payout_id = null, failure_reason = null,
      gross_paise = v_gross, tds_paise = v_tds, fy_paid_before_paise = v_before,
      fy_start = coalesce(fy_start, public.fy_start(now())), executed_by = p_actor
    where id = v_existing.id
    returning id into v_row_id;
  end if;

  return jsonb_build_object(
    'payout_row_id', v_row_id,
    'fund_account_id', v_method.razorpay_fund_account_id,
    'mode', case when v_method.method_type = 'upi' then 'UPI' else 'IMPS' end,
    'gross_paise', v_gross, 'fy_paid_before_paise', v_before, 'tds_paise', v_tds, 'net_paise', v_net,
    'idempotency_key', v_key,
    'reference_id', left(p_project::text || ':' || case when p_role = 'doer' then 'd' else 's' end || left(p_beneficiary::text, 4), 40)
  );
end;
$$;
revoke all on function public.portal_prepare_payout(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.portal_prepare_payout(uuid, uuid, text, uuid) to service_role;

-- 6. Record what RazorpayX said ---------------------------------------------------------------------
create or replace function public.portal_record_payout(p_row uuid, p_actor uuid, p_razorpay_id text, p_status text, p_error text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.razorpay_payouts;
  v_failed boolean := p_razorpay_id is null or lower(coalesce(p_status, 'failed')) in ('failed', 'reversed', 'rejected', 'cancelled');
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'payouts go through the portal API' using errcode = '42501';
  end if;
  update public.razorpay_payouts set
    razorpay_payout_id = coalesce(p_razorpay_id, razorpay_payout_id),
    status = case when v_failed then 'failed' else lower(p_status) end,
    failure_reason = case when v_failed then left(coalesce(p_error, 'The transfer did not go through.'), 300) else null end,
    executed_by = p_actor,
    executed_at = now()
  where id = p_row
  returning * into v_row;
  if v_row.id is null then
    raise exception 'Payout not found.' using errcode = 'P0002';
  end if;

  if not v_failed then
    if v_row.role = 'doer' then
      update public.project_doers set payout_status = 'released'
        where project_id = v_row.project_id and doer_id = v_row.beneficiary_id;
    end if;
    perform public.enqueue_notification(v_row.beneficiary_id, 'payout_released', 'project', v_row.project_id, '/payouts');
  else
    if v_row.role = 'doer' then
      update public.project_doers set payout_status = 'failed'
        where project_id = v_row.project_id and doer_id = v_row.beneficiary_id;
    end if;
  end if;

  -- PRD 14.5: every disbursement logged with actor, amount, recipient, TDS and project (audit_log is append-only).
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, case when v_failed then 'payout_failed' else 'payout_executed' end, 'project', v_row.project_id,
      jsonb_build_object('payee', v_row.beneficiary_id, 'role', v_row.role, 'currency', 'INR', 'gross_paise', v_row.gross_paise,
        'tds_paise', v_row.tds_paise, 'net_paise', v_row.amount_paise, 'razorpay_payout_id', v_row.razorpay_payout_id,
        'attempt', v_row.attempt, 'error', v_row.failure_reason));
  return jsonb_build_object('payout_row_id', v_row.id, 'status', v_row.status, 'failure_reason', v_row.failure_reason);
end;
$$;
revoke all on function public.portal_record_payout(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.portal_record_payout(uuid, uuid, text, text, text) to service_role;

-- 7. QQD's disbursement queue --------------------------------------------------------------------
-- Approved or silently released projects not yet fully paid, plus those fully paid in the last
-- two days. Lines show stored figures once a payout exists, a live preview before that.
create or replace function public.portal_disbursement_queue()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_items jsonb := '[]'::jsonb;
  v_project record;
  v_lines jsonb;
  v_part record;
  v_pay public.razorpay_payouts;
  v_gross bigint;
  v_before bigint;
  v_tds bigint;
  v_rate integer;
  v_srate integer;
  v_threshold bigint;
  v_doer_total bigint;
  v_supervisor jsonb;
  v_margin bigint;
  v_all_paid boolean;
  v_last_paid timestamptz;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'read through the portal API' using errcode = '42501';
  end if;
  select tds_rate_bps, supervisor_tds_rate_bps, tds_fy_threshold_paise into v_rate, v_srate, v_threshold
    from public.portal_config where id = 1;

  for v_project in
    select p.*, q.user_price_paise as q_price, q.supervisor_commission_paise as q_super
      from public.projects p
      left join lateral (select * from public.quotes where project_id = p.id order by created_at desc limit 1) q on true
     where p.status = 'approved' or (p.status = 'delivered' and p.payout_released_at is not null)
     order by coalesce(p.approved_at, p.payout_released_at) asc
     limit 200
  loop
    v_lines := '[]'::jsonb;
    v_doer_total := 0;
    v_all_paid := true;
    v_last_paid := null;
    for v_part in
      select * from public.project_doers where project_id = v_project.id and status in ('accepted', 'completed') order by created_at
    loop
      v_gross := case
        when v_part.liability_decision = 'at_fault' then 0
        when v_part.liability_decision = 'partial' then least(v_part.payout_amount_inr, coalesce(v_part.partial_payout_inr, v_part.payout_amount_inr))
        else v_part.payout_amount_inr end;
      v_doer_total := v_doer_total + v_gross;
      select * into v_pay from public.razorpay_payouts where project_id = v_project.id and beneficiary_id = v_part.doer_id;
      if v_pay.id is not null and v_pay.gross_paise is not null then
        v_before := v_pay.fy_paid_before_paise; v_tds := v_pay.tds_paise;
      else
        v_before := public.portal_fy_gross_paid(v_part.doer_id, v_project.id);
        v_tds := public.tds_on_payment(v_before, v_gross, coalesce(v_rate, 1000), coalesce(v_threshold, 3000000));
      end if;
      if v_gross > 0 and (v_pay.id is null or lower(v_pay.status) <> 'processed') then v_all_paid := false; end if;
      if lower(coalesce(v_pay.status, '')) = 'processed' then v_last_paid := greatest(coalesce(v_last_paid, v_pay.executed_at), v_pay.executed_at); end if;
      v_lines := v_lines || jsonb_build_object(
        'project_doer_id', v_part.id,
        'doer_code', v_part.doer_code,
        'discipline', v_part.discipline,
        'gross_inr', v_gross,
        'fy_paid_before_inr', v_before,
        'tds_inr', v_tds,
        'net_inr', v_gross - v_tds,
        'liability_decision', v_part.liability_decision,
        'status', case
          when v_gross = 0 then 'withheld'
          when v_pay.id is null then 'queued'
          when lower(v_pay.status) = 'processed' then 'paid'
          when lower(v_pay.status) in ('failed', 'reversed', 'rejected', 'cancelled') then 'failed'
          else 'executing' end,
        'failure_reason', v_pay.failure_reason,
        'executed_by', (select full_name from public.profiles where id = v_pay.executed_by),
        'executed_at', v_pay.executed_at,
        'provider_ref', v_pay.razorpay_payout_id
      );
      v_pay := null;
    end loop;

    -- The supervisor's 33% share, paid the same way.
    v_supervisor := null;
    if v_project.supervisor_id is not null and coalesce(v_project.q_super, 0) > 0 then
      select * into v_pay from public.razorpay_payouts where project_id = v_project.id and beneficiary_id = v_project.supervisor_id;
      if v_pay.id is not null and v_pay.gross_paise is not null then
        v_before := v_pay.fy_paid_before_paise; v_tds := v_pay.tds_paise;
      else
        v_before := public.portal_fy_gross_paid(v_project.supervisor_id, v_project.id);
        v_tds := public.tds_on_payment(v_before, v_project.q_super, coalesce(v_srate, 1000), coalesce(v_threshold, 3000000));
      end if;
      if v_pay.id is null or lower(v_pay.status) <> 'processed' then v_all_paid := false; end if;
      v_supervisor := jsonb_build_object(
        'supervisor_id', v_project.supervisor_id,
        'name', (select full_name from public.profiles where id = v_project.supervisor_id),
        'gross_inr', v_project.q_super, 'fy_paid_before_inr', v_before, 'tds_inr', v_tds, 'net_inr', v_project.q_super - v_tds,
        'status', case when v_pay.id is null then 'queued' when lower(v_pay.status) = 'processed' then 'paid'
                       when lower(v_pay.status) in ('failed', 'reversed', 'rejected', 'cancelled') then 'failed' else 'executing' end,
        'failure_reason', v_pay.failure_reason, 'provider_ref', v_pay.razorpay_payout_id, 'executed_at', v_pay.executed_at);
      v_pay := null;
    end if;

    -- Hide projects fully paid more than two days ago.
    if v_all_paid and v_last_paid is not null and v_last_paid < now() - interval '2 days' then
      continue;
    end if;

    v_margin := coalesce(v_project.q_price, v_project.user_price_paise, 0) - coalesce(v_project.credits_applied_inr, 0)
                - coalesce(v_project.q_super, 0) - v_doer_total;
    v_items := v_items || jsonb_build_object(
      'project', jsonb_build_object(
        'id', v_project.id, 'code', v_project.code, 'title', v_project.title, 'category', v_project.category,
        'quote_amount', coalesce(v_project.q_price, v_project.user_price_paise), 'quote_currency', 'INR',
        'quote_amount_inr', coalesce(v_project.q_price, v_project.user_price_paise), 'credits_applied_inr', coalesce(v_project.credits_applied_inr, 0)),
      'trigger', case when v_project.status = 'approved' then 'client_approved' else 'silent_release' end,
      'triggered_at', coalesce(v_project.approved_at, v_project.payout_released_at, v_project.updated_at),
      'lines', v_lines,
      'supervisor_line', v_supervisor,
      'margin_inr', v_margin,
      -- PRD 14.6: 10% of margin held as a chargeback reserve (booking it is build list step 12).
      'reserve_inr', case when v_margin > 0 then floor(v_margin * 0.1)::bigint else 0 end
    );
  end loop;
  return v_items;
end;
$$;
revoke all on function public.portal_disbursement_queue() from public, anon, authenticated;
grant execute on function public.portal_disbursement_queue() to service_role;

-- 8. Tell QQD when a project is ready to pay (24-hour target) ------------------------------------
create or replace function public.projects_ready_to_pay() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.status = 'approved' and old.status is distinct from 'approved')
     or (new.payout_released_at is not null and old.payout_released_at is null) then
    perform public.portal_notify_segment('qqd', 'portal_ready_to_pay', new.id, '/disbursement');
  end if;
  return null;
end;
$$;
revoke all on function public.projects_ready_to_pay() from public, anon, authenticated;

drop trigger if exists projects_ready_to_pay on public.projects;
create trigger projects_ready_to_pay
  after update of status, payout_released_at on public.projects
  for each row execute function public.projects_ready_to_pay();
