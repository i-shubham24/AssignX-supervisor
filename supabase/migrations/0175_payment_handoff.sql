-- Migration 0175: from payment to a working supervisor (build list step 4).
--
-- Depends on 0171, 0173 and 0174. Safe to re-run.
--
--   1. portal_notify_segment   in-app alert to staff in a segment (on duty first).
--   2. mark_project_paid       the payment handoff:
--        * refuses a capture on a quote expired for over 30 minutes (grace as in 0148),
--        * is idempotent on the payment id, not just on status,
--        * first payment: project paid, invoice number and payment ref stamped, client told,
--          QQD alerted to assign a supervisor (PRD 15-minute assignment target),
--        * paid extra revision: straight back to work with the same doers and supervisor,
--          revision count up, supervisor alerted.
--   3. portal_assign_supervisor  QQD assigns or reassigns with real checks, alerts the
--                                supervisor (and the previous one on a reassign).
--
-- Alerts use the existing notifications table and enqueue_notification (assign-x 0064). The
-- portal shows them in-app now. assign-x's notify-deliver has no email or WhatsApp copy for
-- these portal_* types yet, so it records them as failed render and does not retry; that copy
-- is build list step 10.

-- 1. Alert staff in a segment ------------------------------------------------------
-- Everyone in the segment who is on duty; if nobody is, everyone in it, so an alert is never
-- dropped. Internal helper, not granted to callers.
create or replace function public.portal_notify_segment(p_segment text, p_template text, p_project uuid, p_deep_link text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
  v_id uuid;
begin
  for v_id in
    select id from public.profiles
     where portal_segment = p_segment and on_duty
  loop
    perform public.enqueue_notification(v_id, p_template, 'project', p_project, p_deep_link);
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then
    for v_id in select id from public.profiles where portal_segment = p_segment loop
      perform public.enqueue_notification(v_id, p_template, 'project', p_project, p_deep_link);
      v_count := v_count + 1;
    end loop;
  end if;
  return v_count;
end;
$$;
revoke all on function public.portal_notify_segment(text, text, uuid, text) from public, anon, authenticated;

-- 2. The payment handoff -------------------------------------------------------------
-- Same signature, security and grants as 0021, so the assign-x webhook calls it unchanged.
create or replace function public.mark_project_paid(p_id uuid, p_payment_id text, p_amount_paise bigint)
  returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_row public.projects;
  v_revision integer;
begin
  select * into v_row from public.projects where id = p_id for update;
  if v_row.id is null then
    raise exception 'unknown project';
  end if;

  -- Idempotent on the payment itself: a replayed capture (or a second event for the same
  -- payment) is a no-op even after the project has moved on.
  if exists (
    select 1 from public.ledger_entries
     where idempotency_key = p_payment_id || '_hold' and entry_type = 'hold'
  ) then
    return false;
  end if;
  if v_row.status = 'paid' then
    return false;
  end if;
  if v_row.status <> 'quoted' then
    raise exception 'project is not awaiting payment (status %)', v_row.status;
  end if;
  if v_row.quote_expires_at is not null and v_row.quote_expires_at < now() - interval '30 minutes' then
    raise exception 'quote expired at %', v_row.quote_expires_at;
  end if;
  if p_amount_paise is distinct from v_row.user_price_paise then
    raise exception 'captured amount does not match the quoted price';
  end if;

  if v_row.paid_revision_pending then
    -- Paid extra revision (PRD 9.4): back to the same supervisor and doers right away.
    v_revision := coalesce(v_row.user_revision_count, 0) + 1;
    update public.projects set
      status = 'in_progress',
      paid_revision_pending = false,
      user_revision_count = v_revision,
      qc_bounce_count = 0,
      last_bounce_reason = null,
      progress_label = format('Paid revision %s', v_revision),
      progress_updated_at = now(),
      updated_at = now()
    where id = p_id;
    update public.project_doers set status = 'accepted'
      where project_id = p_id and status = 'completed';
    perform public.portal_post_system_message(p_id, v_row.user_id, 'Payment received. Your extra revision is under way.');
    perform public.enqueue_notification(v_row.supervisor_id, 'portal_paid_revision_funded', 'project', p_id, '/projects/' || p_id);
  else
    update public.projects set
      status = 'paid',
      razorpay_payment_id = coalesce(razorpay_payment_id, p_payment_id),
      invoice_number = coalesce(invoice_number, 'INV-' || coalesce(replace(code, 'AX-', ''), left(p_id::text, 8))),
      updated_at = now()
    where id = p_id;
    perform public.portal_post_system_message(p_id, v_row.user_id, 'Payment received. We''re assigning your coordinator now.');
    perform public.portal_notify_segment('qqd', 'portal_payment_received', p_id, '/assignment');
  end if;

  insert into public.ledger_entries (project_id, entry_type, amount_paise, idempotency_key)
    values (p_id, 'hold', p_amount_paise, p_payment_id || '_hold')
    on conflict (idempotency_key, entry_type) do nothing;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (null, case when v_row.paid_revision_pending then 'paid_revision_captured' else 'payment_captured' end,
      'project', p_id, jsonb_build_object('payment_id', p_payment_id, 'amount_paise', p_amount_paise));

  return true;
end;
$$;

revoke all on function public.mark_project_paid(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.mark_project_paid(uuid, text, bigint) to service_role;

-- 3. Assign or reassign a supervisor ---------------------------------------------------
-- QQD only (portal-api checks the segment and passes the actor). Returns the supervisor's
-- live load and whether the project's category is one of theirs, so the portal can warn.
create or replace function public.portal_assign_supervisor(
  p_project uuid,
  p_actor uuid,
  p_supervisor uuid,
  p_reassign boolean default false,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_target public.profiles;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_previous uuid;
  v_load integer;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'supervisors are assigned through the portal API' using errcode = '42501';
  end if;

  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;

  select * into v_target from public.profiles where id = p_supervisor;
  if v_target.id is null
     or coalesce(v_target.portal_segment, case when v_target.role::text = 'supervisor' then 'supervisor' end) is distinct from 'supervisor' then
    raise exception 'Choose a supervisor.' using errcode = '22023';
  end if;
  if public.is_suspended(p_supervisor) then
    raise exception 'That supervisor''s account is suspended.' using errcode = '55000';
  end if;

  if p_reassign then
    if v_row.status not in ('paid', 'in_progress', 'in_review', 'delivered') then
      raise exception 'Only live projects can change supervisor.' using errcode = '55000';
    end if;
    if v_row.supervisor_id is null then
      raise exception 'Assign a supervisor first.' using errcode = '55000';
    end if;
    if v_row.supervisor_id = p_supervisor then
      raise exception 'That supervisor already has this project.' using errcode = '55000';
    end if;
    if char_length(v_reason) < 5 or char_length(v_reason) > 500 then
      raise exception 'Add a short reason.' using errcode = '22023';
    end if;
  else
    if v_row.status not in ('paid', 'in_progress') then
      raise exception 'Only paid projects can be assigned.' using errcode = '55000';
    end if;
    if v_row.supervisor_id is not null then
      raise exception 'This project already has a supervisor.' using errcode = '55000';
    end if;
  end if;

  v_previous := v_row.supervisor_id;
  update public.projects set
    supervisor_id = p_supervisor,
    supervisor_assigned_at = case when p_reassign then supervisor_assigned_at else now() end,
    updated_at = now()
  where id = p_project;

  if p_reassign then
    perform public.enqueue_notification(p_supervisor, 'portal_project_handed_over', 'project', p_project, '/projects/' || p_project);
    perform public.enqueue_notification(v_previous, 'portal_project_moved', 'project', p_project, '/projects');
  else
    perform public.enqueue_notification(p_supervisor, 'portal_project_assigned', 'project', p_project, '/projects/' || p_project);
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, case when p_reassign then 'supervisor_reassigned' else 'supervisor_assigned' end, 'project', p_project,
      jsonb_build_object('supervisor_id', p_supervisor, 'previous_supervisor_id', v_previous, 'reason', nullif(v_reason, '')));

  select count(*) into v_load from public.projects
    where supervisor_id = p_supervisor and status in ('paid', 'in_progress', 'in_review', 'delivered');

  return jsonb_build_object(
    'project_id', p_project,
    'supervisor_id', p_supervisor,
    'active_projects', v_load,
    'category_match', v_row.category = any (coalesce(v_target.categories, '{}'::text[])) or coalesce(cardinality(v_target.categories), 0) = 0
  );
end;
$$;
revoke all on function public.portal_assign_supervisor(uuid, uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.portal_assign_supervisor(uuid, uuid, uuid, boolean, text) to service_role;
