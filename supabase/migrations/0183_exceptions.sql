-- Migration 0183: exceptions: tickets, flag replies, escalations and refunds (build list step 11).
--
-- Depends on 0171, 0174, 0175, 0181 and 0182. Safe to re-run.
--
-- PRD 6.5, 6.6, 11.3, 14.6. Support works tickets and may recommend a refund; the project's
-- supervisor decides whether the doer was at fault; only QQD executes the refund, through
-- Razorpay, and the fault decision sets what each doer is still paid.
--
-- Before this: the portal's ticket screens had no backend (lists came back empty), flag replies
-- and escalations had no route, a fault decision was a bare update with no checks, and
-- "execute refund" flipped a status without moving money. assign-x's own refund_project is full
-- refunds only, admin only, and never calls Razorpay.
--
--   tickets + ticket_messages   reference numbers, priority, fuller status, source, resolution,
--                               internal notes the requester can never read
--   portal_ticket_reply/update/resolve, portal_escalate   Support and QQD work tickets;
--                               supervisors escalate to Support
--   portal_respond_flag         the supervisor answers a client flag in the client chat
--   third-flag tickets          made critical and routed to Support and QQD
--   portal_recommend_refund     Support's recommendation (one per ticket, before approval)
--   portal_decide_liability     the supervisor's fault decision, applied to each doer's payout
--   portal_prepare_refund, portal_record_refund   QQD executes through Razorpay: refund
--                               ledger leg, credits returned, a credit note number, the project
--                               cancelled on a full refund, the client told

-- 1. Tickets --------------------------------------------------------------------------------------
create sequence if not exists public.ticket_reference_seq start with 400;

alter table public.tickets
  add column if not exists reference text,
  add column if not exists priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'critical')),
  add column if not exists portal_status text not null default 'new'
    check (portal_status in ('new', 'in_progress', 'awaiting_requester', 'awaiting_internal', 'resolved', 'closed')),
  add column if not exists source text not null default 'in_app'
    check (source in ('contact_form', 'in_app', 'project_link', 'third_flag', 'doer_report', 'supervisor_escalation')),
  add column if not exists first_response_at timestamptz,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolution text;

update public.tickets set reference = 'SUP-' || lpad(nextval('public.ticket_reference_seq')::text, 6, '0') where reference is null;
create unique index if not exists tickets_reference_uniq on public.tickets (reference);

-- Every new ticket gets a reference, and the two statuses stay in step whichever side moves.
create or replace function public.tickets_portal_fields() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.reference is null then
    new.reference := 'SUP-' || lpad(nextval('public.ticket_reference_seq')::text, 6, '0');
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status and new.portal_status is not distinct from old.portal_status then
    -- assign-x's admin functions (update_ticket, escalate_ticket) move the coarse status: follow it.
    new.portal_status := case new.status
      when 'open' then case when old.portal_status in ('new', 'in_progress') then old.portal_status else 'in_progress' end
      when 'pending' then 'awaiting_internal'
      when 'resolved' then 'resolved' else 'closed' end;
  else
    new.status := case new.portal_status
      when 'new' then 'open' when 'in_progress' then 'open'
      when 'awaiting_requester' then 'pending' when 'awaiting_internal' then 'pending'
      when 'resolved' then 'resolved' else 'closed' end::public.ticket_status;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.tickets_portal_fields() from public, anon, authenticated;
drop trigger if exists tickets_portal_fields on public.tickets;
create trigger tickets_portal_fields before insert or update on public.tickets
  for each row execute function public.tickets_portal_fields();

alter table public.ticket_messages
  add column if not exists kind text not null default 'requester'
    check (kind in ('requester', 'reply', 'internal_note', 'event'));

-- The requester never reads internal notes (PRD 11.3). Same predicate as assign-x 0043 otherwise.
drop policy if exists ticket_messages_read on public.ticket_messages;
create policy ticket_messages_read on public.ticket_messages
  for select to authenticated
  using (
    exists (
      select 1 from public.tickets t
       where t.id = ticket_id
         and (
           (t.opener_id = (select auth.uid()) and kind <> 'internal_note')
           or t.assignee_id = (select auth.uid())
           or (select auth.jwt() ->> 'assignx_role') = 'admin'
         )
    )
  );
-- A requester can only add their own requester messages.
drop policy if exists ticket_messages_insert on public.ticket_messages;
create policy ticket_messages_insert on public.ticket_messages
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and kind = 'requester'
    and exists (select 1 from public.tickets t where t.id = ticket_id and t.opener_id = (select auth.uid()))
  );

create or replace function public.portal_ticket_event(p_ticket uuid, p_actor uuid, p_body text) returns void
language sql security definer set search_path = public as $$
  insert into public.ticket_messages (ticket_id, author_id, body, kind) values (p_ticket, p_actor, p_body, 'event')
$$;
revoke all on function public.portal_ticket_event(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.portal_assert_service() returns void
language plpgsql stable as $$
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'this goes through the portal API' using errcode = '42501';
  end if;
end;
$$;

-- Reply or internal note (Support and QQD; portal-api checks the segment).
create or replace function public.portal_ticket_reply(p_ticket uuid, p_actor uuid, p_body text, p_internal boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_t public.tickets;
  v_body text := btrim(coalesce(p_body, ''));
begin
  perform public.portal_assert_service();
  select * into v_t from public.tickets where id = p_ticket for update;
  if v_t.id is null then raise exception 'Ticket not found.' using errcode = 'P0002'; end if;
  if v_t.portal_status in ('resolved', 'closed') then raise exception 'Reopen the ticket to reply.' using errcode = '55000'; end if;
  if v_body = '' or char_length(v_body) > 4000 then raise exception 'Write a reply of up to 4000 characters.' using errcode = '22023'; end if;

  insert into public.ticket_messages (ticket_id, author_id, body, kind)
    values (p_ticket, p_actor, v_body, case when p_internal then 'internal_note' else 'reply' end);
  update public.tickets set
    first_response_at = case when not p_internal then coalesce(first_response_at, now()) else first_response_at end,
    portal_status = case when not p_internal and portal_status = 'new' then 'in_progress' else portal_status end,
    assignee_id = coalesce(assignee_id, p_actor)
  where id = p_ticket;
  if not p_internal then
    perform public.enqueue_notification(v_t.opener_id, 'support_reply', 'ticket', p_ticket, '/support');
  end if;
  return jsonb_build_object('ticket_id', p_ticket, 'ok', true);
end;
$$;
revoke all on function public.portal_ticket_reply(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.portal_ticket_reply(uuid, uuid, text, boolean) to service_role;

create or replace function public.portal_ticket_update(
  p_ticket uuid, p_actor uuid, p_status text default null, p_priority text default null,
  p_owner uuid default null, p_clear_owner boolean default false, p_category text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_t public.tickets;
  v_changes text[] := '{}';
begin
  perform public.portal_assert_service();
  select * into v_t from public.tickets where id = p_ticket for update;
  if v_t.id is null then raise exception 'Ticket not found.' using errcode = 'P0002'; end if;
  if p_status is not null and p_status not in ('new', 'in_progress', 'awaiting_requester', 'awaiting_internal', 'resolved', 'closed') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;
  if p_status in ('resolved', 'closed') and v_t.resolution is null then
    raise exception 'Record a resolution before closing.' using errcode = '55000';
  end if;
  if p_priority is not null and p_priority not in ('low', 'normal', 'high', 'critical') then
    raise exception 'Unknown priority.' using errcode = '22023';
  end if;
  if p_owner is not null and not exists (select 1 from public.profiles where id = p_owner and portal_segment in ('support', 'qqd')) then
    raise exception 'Tickets are owned by Support or QQD.' using errcode = '22023';
  end if;

  if p_status is not null and p_status <> v_t.portal_status then v_changes := v_changes || ('status to ' || replace(p_status, '_', ' ')); end if;
  if p_priority is not null and p_priority <> v_t.priority then v_changes := v_changes || ('priority to ' || p_priority); end if;
  if p_clear_owner or (p_owner is not null and p_owner is distinct from v_t.assignee_id) then v_changes := v_changes || 'owner'::text; end if;
  if p_category is not null and p_category <> v_t.category then v_changes := v_changes || ('category to ' || replace(p_category, '_', ' ')); end if;

  update public.tickets set
    portal_status = coalesce(p_status, portal_status),
    priority = coalesce(p_priority, priority),
    assignee_id = case when p_clear_owner then null else coalesce(p_owner, assignee_id) end,
    category = coalesce(left(p_category, 40), category)
  where id = p_ticket;
  if array_length(v_changes, 1) > 0 then
    perform public.portal_ticket_event(p_ticket, p_actor, 'Changed ' || array_to_string(v_changes, ', '));
  end if;
  return jsonb_build_object('ticket_id', p_ticket, 'ok', true);
end;
$$;
revoke all on function public.portal_ticket_update(uuid, uuid, text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.portal_ticket_update(uuid, uuid, text, text, uuid, boolean, text) to service_role;

create or replace function public.portal_ticket_resolve(p_ticket uuid, p_actor uuid, p_resolution text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_t public.tickets;
  v_text text := btrim(coalesce(p_resolution, ''));
begin
  perform public.portal_assert_service();
  select * into v_t from public.tickets where id = p_ticket for update;
  if v_t.id is null then raise exception 'Ticket not found.' using errcode = 'P0002'; end if;
  if char_length(v_text) < 10 or char_length(v_text) > 2000 then
    raise exception 'Describe the resolution in a sentence or two.' using errcode = '22023';
  end if;
  update public.tickets set resolution = v_text, portal_status = 'resolved', resolved_at = now() where id = p_ticket;
  perform public.portal_ticket_event(p_ticket, p_actor, 'Resolved');
  perform public.enqueue_notification(v_t.opener_id, 'support_resolved', 'ticket', p_ticket, '/support');
  return jsonb_build_object('ticket_id', p_ticket, 'status', 'resolved');
end;
$$;
revoke all on function public.portal_ticket_resolve(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_ticket_resolve(uuid, uuid, text) to service_role;

-- A supervisor escalates a project to Support.
create or replace function public.portal_escalate(p_project uuid, p_actor uuid, p_category text, p_priority text, p_subject text, p_body text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_row public.projects;
  v_subject text := btrim(coalesce(p_subject, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
  v_ref text;
begin
  perform public.portal_assert_service();
  select * into v_row from public.projects where id = p_project;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then raise exception 'Project not found.' using errcode = 'P0002'; end if;
  if char_length(v_subject) < 5 or char_length(v_subject) > 140 then raise exception 'Add a short subject.' using errcode = '22023'; end if;
  if char_length(v_body) < 20 or char_length(v_body) > 4000 then raise exception 'Tell Support what happened and what you need.' using errcode = '22023'; end if;
  if p_priority not in ('low', 'normal', 'high', 'critical') then raise exception 'Unknown priority.' using errcode = '22023'; end if;

  insert into public.tickets (opener_id, project_id, subject, category, priority, source)
    values (p_actor, p_project, v_subject, coalesce(left(nullif(p_category, ''), 40), 'general'), p_priority, 'supervisor_escalation')
    returning id, reference into v_id, v_ref;
  insert into public.ticket_messages (ticket_id, author_id, body, kind) values (v_id, p_actor, v_body, 'requester');
  perform public.portal_notify_segment('support', 'portal_escalation', p_project, '/tickets/' || v_id);
  return jsonb_build_object('ticket_id', v_id, 'reference', v_ref);
end;
$$;
revoke all on function public.portal_escalate(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.portal_escalate(uuid, uuid, text, text, text, text) to service_role;

-- 2. Flags ----------------------------------------------------------------------------------------
-- The third flag's ticket (made by client_raise_flag in 0174) becomes critical and routed.
create or replace function public.project_flags_third_ticket() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.ticket_id is not null and old.ticket_id is null then
    update public.tickets set source = 'third_flag', priority = 'critical' where id = new.ticket_id;
    perform public.portal_ticket_event(new.ticket_id, null, 'Third flag raised. Escalated to QQD and Support.');
    perform public.portal_notify_segment('support', 'portal_third_flag', new.project_id, '/tickets/' || new.ticket_id);
    perform public.portal_notify_segment('qqd', 'portal_third_flag', new.project_id, '/projects/' || new.project_id);
  end if;
  return null;
end;
$$;
revoke all on function public.project_flags_third_ticket() from public, anon, authenticated;
drop trigger if exists project_flags_third_ticket on public.project_flags;
create trigger project_flags_third_ticket after update of ticket_id on public.project_flags
  for each row execute function public.project_flags_third_ticket();

-- Supervisors hear about every flag (2-hour reply target).
create or replace function public.project_flags_raised() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_sup uuid;
begin
  select supervisor_id into v_sup from public.projects where id = new.project_id;
  perform public.enqueue_notification(v_sup, 'portal_flag_raised', 'project', new.project_id, '/projects/' || new.project_id);
  return null;
end;
$$;
revoke all on function public.project_flags_raised() from public, anon, authenticated;
drop trigger if exists project_flags_raised on public.project_flags;
create trigger project_flags_raised after insert on public.project_flags
  for each row execute function public.project_flags_raised();

create or replace function public.portal_respond_flag(p_project uuid, p_flag uuid, p_actor uuid, p_message text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_row public.projects;
  v_flag public.project_flags;
  v_text text := btrim(coalesce(p_message, ''));
  v_thread uuid;
begin
  perform public.portal_assert_service();
  select * into v_row from public.projects where id = p_project;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then raise exception 'Project not found.' using errcode = 'P0002'; end if;
  select * into v_flag from public.project_flags where id = p_flag and project_id = p_project for update;
  if v_flag.id is null then raise exception 'That flag was not found.' using errcode = 'P0002'; end if;
  if v_flag.resolved_at is not null then raise exception 'This flag is already handled.' using errcode = '55000'; end if;
  if char_length(v_text) < 20 or char_length(v_text) > 4000 then raise exception 'Write the client a clear reply or plan.' using errcode = '22023'; end if;

  insert into public.threads (project_id, kind) values (p_project, 'user_supervisor') on conflict (project_id, kind) do nothing;
  select id into v_thread from public.threads where project_id = p_project and kind = 'user_supervisor';
  insert into public.messages (thread_id, author_id, body, state) values (v_thread, p_actor, v_text, 'delivered');
  update public.project_flags set response = v_text, resolved_by = p_actor, resolved_at = now() where id = p_flag;
  perform public.enqueue_notification(v_row.user_id, 'flag_acknowledged', 'project', p_project, '/projects/' || p_project);
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'flag_answered', 'project', p_project, jsonb_build_object('flag_id', p_flag));
  return jsonb_build_object('flag_id', p_flag, 'resolved', true);
end;
$$;
revoke all on function public.portal_respond_flag(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_respond_flag(uuid, uuid, uuid, text) to service_role;

-- 3. Refunds --------------------------------------------------------------------------------------
alter table public.refund_requests
  add column if not exists ticket_id uuid references public.tickets (id) on delete set null,
  add column if not exists razorpay_refund_id text,
  add column if not exists refund_amount_paise bigint,
  add column if not exists credit_note_number text,
  add column if not exists failure_reason text;
do $$
begin
  alter table public.refund_requests drop constraint if exists refund_requests_status_check;
  alter table public.refund_requests add constraint refund_requests_status_check
    check (status in ('awaiting_execution', 'executing', 'executed', 'failed'));
end $$;
create unique index if not exists refund_requests_one_per_ticket
  on public.refund_requests (ticket_id) where ticket_id is not null and status <> 'failed';
create sequence if not exists public.credit_note_seq start with 1;

-- Support recommends; one live recommendation per ticket; only before client approval.
create or replace function public.portal_recommend_refund(p_ticket uuid, p_actor uuid, p_kind text, p_amount bigint, p_note text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_t public.tickets;
  v_row public.projects;
  v_note text := btrim(coalesce(p_note, ''));
  v_paid bigint;
  v_pre_doer boolean;
  v_fee bigint := 0;
  v_credits bigint := 0;
  v_id uuid;
begin
  perform public.portal_assert_service();
  select * into v_t from public.tickets where id = p_ticket for update;
  if v_t.id is null then raise exception 'Ticket not found.' using errcode = 'P0002'; end if;
  if v_t.project_id is null then raise exception 'Link the ticket to a project before recommending a refund.' using errcode = '55000'; end if;
  if exists (select 1 from public.refund_requests where ticket_id = p_ticket and status <> 'failed') then
    raise exception 'A refund is already recommended for this ticket.' using errcode = '55000';
  end if;
  if p_kind not in ('full', 'partial') then raise exception 'Choose full or partial.' using errcode = '22023'; end if;
  if char_length(v_note) < 20 or char_length(v_note) > 2000 then raise exception 'Explain the recommendation so QQD can act on it.' using errcode = '22023'; end if;

  select * into v_row from public.projects where id = v_t.project_id for update;
  if v_row.status not in ('paid', 'in_progress', 'in_review', 'delivered') or v_row.payout_released_at is not null then
    raise exception 'The refund window closed at client approval or payout release.' using errcode = '55000';
  end if;
  select coalesce(sum(amount_paise), 0) into v_paid from public.ledger_entries where project_id = v_row.id and entry_type = 'hold';
  v_paid := greatest(v_paid - coalesce(v_row.credits_applied_inr, 0), 0);
  if p_kind = 'full' then
    p_amount := v_paid;
  elsif p_amount is null or p_amount <= 0 or p_amount >= v_paid then
    raise exception 'A partial refund is above zero and below the ₹% paid.', to_char(v_paid / 100.0, 'FM99,99,99,990.00') using errcode = '22023';
  end if;

  -- Before any doer worked on it: a full refund keeps the gateway fee (2.5%) and credits go back.
  v_pre_doer := not exists (select 1 from public.project_doers where project_id = v_row.id and status in ('accepted', 'completed'));
  if v_pre_doer then
    v_credits := coalesce(v_row.credits_applied_inr, 0);
    if p_kind = 'full' then v_fee := round(p_amount * 0.025)::bigint; end if;
  end if;

  insert into public.refund_requests (
    ticket_reference, ticket_id, project_id, kind, amount, currency, recommended_by, recommendation,
    gateway_fee_inr, credits_restored_inr
  ) values (
    v_t.reference, p_ticket, v_row.id, p_kind, p_amount, 'INR', p_actor, v_note, v_fee, v_credits
  ) returning id into v_id;

  update public.tickets set portal_status = 'awaiting_internal' where id = p_ticket;
  perform public.portal_ticket_event(p_ticket, p_actor, format('Recommended a %s refund and sent it to QQD', p_kind));
  perform public.portal_notify_segment('qqd', 'portal_refund_recommended', v_row.id, '/refunds');
  perform public.enqueue_notification(v_row.supervisor_id, 'portal_decide_fault', 'project', v_row.id, '/projects/' || v_row.id);
  return jsonb_build_object('refund_id', v_id, 'amount', p_amount, 'gateway_fee_inr', v_fee, 'credits_restored_inr', v_credits);
end;
$$;
revoke all on function public.portal_recommend_refund(uuid, uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function public.portal_recommend_refund(uuid, uuid, text, bigint, text) to service_role;

-- The project's supervisor decides doer fault (PRD 11.3), applied to each doer's payout line.
create or replace function public.portal_decide_liability(p_refund uuid, p_actor uuid, p_decision text, p_reason text, p_partial_inr bigint default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_r public.refund_requests;
  v_row public.projects;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_total bigint;
begin
  perform public.portal_assert_service();
  select * into v_r from public.refund_requests where id = p_refund for update;
  if v_r.id is null then raise exception 'That refund was not found.' using errcode = 'P0002'; end if;
  if v_r.status in ('executing', 'executed') then raise exception 'This refund was already executed.' using errcode = '55000'; end if;
  select * into v_row from public.projects where id = v_r.project_id;
  if v_row.supervisor_id is distinct from p_actor then raise exception 'That refund was not found.' using errcode = 'P0002'; end if;
  if p_decision not in ('not_at_fault', 'partial', 'at_fault', 'company_process') then raise exception 'Choose a decision.' using errcode = '22023'; end if;
  if char_length(v_reason) < 10 or char_length(v_reason) > 1000 then raise exception 'Write the reason in a sentence. The doer can see it.' using errcode = '22023'; end if;

  select coalesce(sum(payout_amount_inr), 0) into v_total from public.project_doers
    where project_id = v_row.id and status in ('accepted', 'completed');
  if p_decision = 'partial' and (p_partial_inr is null or p_partial_inr <= 0 or p_partial_inr >= v_total) then
    raise exception 'Set a partial payout above zero and below the full payout.' using errcode = '22023';
  end if;

  update public.refund_requests set liability_decision = p_decision, liability_reason = v_reason, liability_decided_by = p_actor where id = p_refund;
  -- Company process failure pays the doer in full; partial is split by each doer's share.
  update public.project_doers set
    liability_decision = case when p_decision = 'company_process' then 'not_at_fault' else p_decision end,
    partial_payout_inr = case when p_decision = 'partial' and v_total > 0 then round(p_partial_inr::numeric * payout_amount_inr / v_total)::bigint end
  where project_id = v_row.id and status in ('accepted', 'completed');

  perform public.portal_notify_segment('qqd', 'portal_refund_ready', v_row.id, '/refunds');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'liability_decided', 'project', v_row.id, jsonb_build_object('refund_id', p_refund, 'decision', p_decision, 'partial_inr', p_partial_inr));
  return jsonb_build_object('refund_id', p_refund, 'liability_decision', p_decision);
end;
$$;
revoke all on function public.portal_decide_liability(uuid, uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.portal_decide_liability(uuid, uuid, text, text, bigint) to service_role;

-- QQD executes: lock it, work out the amount, and hand portal-api the Razorpay payment to refund.
create or replace function public.portal_prepare_refund(p_refund uuid, p_actor uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_r public.refund_requests;
  v_row public.projects;
  v_amount bigint;
begin
  perform public.portal_assert_service();
  select * into v_r from public.refund_requests where id = p_refund for update;
  if v_r.id is null then raise exception 'That refund was not found.' using errcode = 'P0002'; end if;
  if v_r.status = 'executed' then raise exception 'This refund was already executed.' using errcode = '55000'; end if;
  if v_r.status = 'executing' then raise exception 'This refund is already being sent. Check Razorpay before trying again.' using errcode = '55000'; end if;
  if v_r.liability_decision is null then raise exception 'Waiting for the supervisor''s fault decision.' using errcode = '55000'; end if;
  select * into v_row from public.projects where id = v_r.project_id for update;
  if v_row.razorpay_payment_id is null then raise exception 'There is no Razorpay payment on this project to refund.' using errcode = '55000'; end if;
  if v_row.status = 'approved' or v_row.payout_released_at is not null
     or exists (select 1 from public.ledger_entries where project_id = v_row.id and entry_type in ('release_doer', 'release_supervisor', 'platform_take')) then
    raise exception 'The money for this project was already released, so it can''t be refunded here.' using errcode = '55000';
  end if;

  v_amount := v_r.amount - coalesce(v_r.gateway_fee_inr, 0);
  if v_amount <= 0 then raise exception 'Nothing is left to refund after the gateway fee.' using errcode = '55000'; end if;
  update public.refund_requests set status = 'executing', refund_amount_paise = v_amount, executed_by = p_actor, failure_reason = null where id = p_refund;
  return jsonb_build_object('refund_id', p_refund, 'payment_id', v_row.razorpay_payment_id, 'amount_paise', v_amount, 'project_id', v_row.id);
end;
$$;
revoke all on function public.portal_prepare_refund(uuid, uuid) from public, anon, authenticated;
grant execute on function public.portal_prepare_refund(uuid, uuid) to service_role;

create or replace function public.portal_record_refund(p_refund uuid, p_actor uuid, p_razorpay_id text, p_ok boolean, p_error text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_r public.refund_requests;
  v_row public.projects;
  v_remaining bigint;
  v_restore bigint;
  v_note text;
  r record;
begin
  perform public.portal_assert_service();
  select * into v_r from public.refund_requests where id = p_refund for update;
  if v_r.id is null then raise exception 'That refund was not found.' using errcode = 'P0002'; end if;
  select * into v_row from public.projects where id = v_r.project_id for update;

  if not p_ok then
    -- Back to waiting, with the reason, so QQD can try again.
    update public.refund_requests set status = 'awaiting_execution', failure_reason = left(coalesce(p_error, 'Razorpay did not accept the refund.'), 300) where id = p_refund;
    insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
      values (p_actor, 'refund_failed', 'project', v_row.id, jsonb_build_object('refund_id', p_refund, 'error', p_error));
    return jsonb_build_object('refund_id', p_refund, 'status', 'awaiting_execution', 'failure_reason', p_error);
  end if;

  v_note := 'CN-' || coalesce(replace(v_row.code, 'AX-', ''), left(v_row.id::text, 8)) || '-' || lpad(nextval('public.credit_note_seq')::text, 4, '0');
  update public.refund_requests set
    status = 'executed', razorpay_refund_id = p_razorpay_id, executed_by = p_actor, executed_at = now(),
    credit_note_number = v_note, failure_reason = null
  where id = p_refund;

  insert into public.ledger_entries (project_id, entry_type, amount_paise, beneficiary_id, idempotency_key)
    values (v_row.id, 'refund', v_r.refund_amount_paise, v_row.user_id, p_refund::text || '_refund')
    on conflict (idempotency_key, entry_type) do nothing;

  -- Credits used on the project go back to the client's balance (PRD 15.1), as assign-x 0139 does.
  v_remaining := coalesce(v_r.credits_restored_inr, 0);
  for r in
    select id, redeemed_paise from public.credits
     where user_id = v_row.user_id and redeemed_paise > 0 and expires_at > now()
     order by expires_at desc
     for update
  loop
    exit when v_remaining <= 0;
    v_restore := least(r.redeemed_paise, v_remaining);
    update public.credits set redeemed_paise = redeemed_paise - v_restore where id = r.id;
    v_remaining := v_remaining - v_restore;
  end loop;

  if v_r.kind = 'full' then
    update public.projects set status = 'cancelled', cancellation_reason = 'refunded', cancelled_at = now(), updated_at = now() where id = v_row.id;
    -- Doers' slots free; what they are still owed follows the fault decision.
    update public.project_doers set status = 'completed' where project_id = v_row.id and status = 'accepted';
    update public.project_doers set status = 'removed' where project_id = v_row.id and status = 'offered';
    perform public.portal_post_system_message(v_row.id, p_actor, 'This task was cancelled');
  end if;
  if v_r.ticket_id is not null then
    perform public.portal_ticket_event(v_r.ticket_id, p_actor, format('Refund executed. Credit note %s.', v_note));
  end if;
  perform public.enqueue_notification(v_row.user_id, 'refund_initiated', 'project', v_row.id, '/projects/' || v_row.id);

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'refund_executed', 'project', v_row.id, jsonb_build_object(
      'refund_id', p_refund, 'kind', v_r.kind, 'amount_paise', v_r.refund_amount_paise, 'gateway_fee_inr', v_r.gateway_fee_inr,
      'credits_restored_paise', coalesce(v_r.credits_restored_inr, 0) - v_remaining, 'razorpay_refund_id', p_razorpay_id,
      'credit_note', v_note, 'liability', v_r.liability_decision));
  return jsonb_build_object('refund_id', p_refund, 'status', 'executed', 'credit_note_number', v_note, 'razorpay_refund_id', p_razorpay_id);
end;
$$;
revoke all on function public.portal_record_refund(uuid, uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.portal_record_refund(uuid, uuid, text, boolean, text) to service_role;

-- 4. The new alerts are sent by portal-notify (0182) ------------------------------------------------
create or replace function public.portal_owned_template(p_template text) returns boolean
language sql immutable as $$
  select p_template like 'portal\_%' escape '\'
      or p_template in ('work_invite', 'offer_expiring', 'task_submitted', 'quote_updated', 'quote_expiring', 'expert_assigned',
                        'support_reply', 'support_resolved', 'flag_acknowledged', 'refund_initiated')
$$;
