-- Migration 0174: the client API for the redesigned AssignX client app (build list step 3).
--
-- Depends on 0171 and 0173. Safe to re-run. (discipline_label also covers the two codes 0176 adds.)
--
-- The client app calls these with its own signed-in Supabase session (supabase.rpc and a
-- select on projects_client). Every function checks the caller is a client ('user' role)
-- and owns the project, so ids cannot be probed. Money is integer minor units.
--
--   projects_client          the client's projects with PRD statuses and what they can do now
--   client_submit_project    submit a new request (title, category, brief, deadline, urgency)
--   client_checkout_quote    the exact amount to charge; refuses an expired quote. The
--                            client-checkout Edge Function uses it to create the Razorpay order.
--   client_approve           approve delivered work, with an optional rating
--   client_request_revision  3 free revisions, then asks QQD for a paid revision quote
--   client_raise_flag        up to 3 flags; the third opens a Support ticket
--   client_rate              rate or re-rate after approval
--   client_request_requote   ask for a new quote after one expired
--
-- Defaults until the PO decides (docs/MIDDLEWARE-GAPS.md):
--   * One full payment per quote, as in the PRD. The redesign's milestones are not modelled.
--   * The client sees their supervisor as "Coordinator" and doers as "[Discipline] Expert".

-- Shared limits -----------------------------------------------------------------
create or replace function public.client_free_revisions() returns integer
  language sql immutable as $$ select 3 $$;
create or replace function public.client_max_flags() returns integer
  language sql immutable as $$ select 3 $$;

-- The PRD's seven statuses, as the client and the portal show them.
create or replace function public.prd_status(p_status public.project_status) returns text
language sql immutable as $$
  select case p_status
    when 'draft' then 'awaiting_quote'
    when 'submitted' then 'awaiting_quote'
    when 'claimed' then 'awaiting_quote'
    when 'quoted' then 'awaiting_payment'
    when 'paid' then 'in_progress'
    when 'in_progress' then 'in_progress'
    when 'in_review' then 'in_review'
    when 'delivered' then 'delivered'
    when 'approved' then 'completed'
    when 'cancelled' then 'cancelled'
  end
$$;

-- "[Discipline] Expert" for a category code.
create or replace function public.discipline_label(p_category text) returns text
language sql immutable as $$
  select case p_category
    when 'writing_content' then 'Writing'
    when 'creative_media' then 'Creative Media'
    when 'design' then 'Design'
    when 'it_software' then 'Software'
    when 'ai_automation' then 'Automation'
    when 'marketing' then 'Marketing'
    when 'cyber_security' then 'Cyber Security'
    when 'research_business' then 'Research'
    else 'Subject'
  end
$$;

-- Caller must be a signed-in client who owns the project. Locks the row.
create or replace function public.client_own_project(p_project uuid)
returns public.projects
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
begin
  if (auth.jwt() ->> 'assignx_role') is distinct from 'user' then
    raise exception 'Only clients can do this.' using errcode = '42501';
  end if;
  select * into v_row from public.projects
    where id = p_project and user_id = (select auth.uid())
    for update;
  if v_row.id is null then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;
revoke all on function public.client_own_project(uuid) from public, anon, authenticated;

-- Project flags (PRD 6.5) ----------------------------------------------------------
-- Separate from the admin moderation table public.flags (0047): these are a client's
-- escalations on their own project, answered by the supervisor.
create table if not exists public.project_flags (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  raised_by uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (reason in ('delay', 'quality', 'communication', 'scope_mismatch', 'other')),
  detail text not null check (char_length(detail) between 1 and 500),
  ticket_id uuid references public.tickets (id) on delete set null,
  response text,
  resolved_by uuid references public.profiles (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists project_flags_project_idx on public.project_flags (project_id, created_at);

alter table public.project_flags enable row level security;
alter table public.project_flags force row level security;
-- Clients read their own flags. Staff read through portal-api (service role). All writes go
-- through the functions below.
drop policy if exists project_flags_client_select on public.project_flags;
create policy project_flags_client_select on public.project_flags
  for select to authenticated
  using (raised_by = (select auth.uid()));
revoke all on public.project_flags from anon;
revoke insert, update, delete on public.project_flags from authenticated;
grant select on public.project_flags to authenticated;

-- Client read model -----------------------------------------------------------------
create or replace view public.projects_client with (security_barrier = true) as
  select
    p.id,
    p.code,
    p.title,
    p.category,
    p.description,
    p.urgency,
    p.deadline_utc,
    public.prd_status(p.status) as status,
    (p.status = 'quoted' and p.quote_expires_at is not null and p.quote_expires_at <= now()) as quote_expired,
    q.charge_currency as quote_currency,
    q.charge_amount_minor as quote_amount_minor,
    p.quote_expires_at,
    p.quote_note,
    p.delivery_duration_hours,
    p.paid_revision_pending,
    p.progress_pct,
    p.progress_label,
    coalesce(p.user_revision_count, 0) as revisions_used,
    greatest(public.client_free_revisions() - coalesce(p.user_revision_count, 0), 0) as free_revisions_left,
    p.flag_count as flags_used,
    'Coordinator'::text as coordinator_label,
    public.discipline_label(p.category) || ' Expert' as expert_label,
    p.client_rating,
    p.client_review_note,
    p.paid_at,
    p.delivered_at,
    p.approved_at,
    p.cancelled_at,
    p.cancellation_reason,
    p.created_at,
    p.updated_at,
    -- What the client can do right now, so the app never guesses.
    (p.status = 'quoted' and (p.quote_expires_at is null or p.quote_expires_at > now())) as can_pay,
    (p.status = 'delivered') as can_approve,
    (p.status = 'delivered' and not p.paid_revision_pending) as can_request_changes,
    (p.status in ('paid', 'in_progress', 'in_review', 'delivered') and p.flag_count < public.client_max_flags()) as can_flag,
    ((p.status = 'quoted' and p.quote_expires_at is not null and p.quote_expires_at <= now())
      or (p.status = 'cancelled' and p.cancellation_reason = 'quote_expired')) as can_request_requote
  from public.projects p
  left join lateral (
    select quotes.charge_currency, quotes.charge_amount_minor
    from public.quotes where quotes.project_id = p.id order by quotes.created_at desc limit 1
  ) q on p.status = 'quoted'
  where p.user_id = (select auth.uid())
    and (select auth.jwt() ->> 'assignx_role') = 'user';
revoke all on public.projects_client from anon;
grant select on public.projects_client to authenticated;

-- Submit -----------------------------------------------------------------------------
-- Wraps create_project (role, suspension, deletion and re-consent checks, thread and first
-- message) and adds the PRD fields.
create or replace function public.client_submit_project(
  p_title text,
  p_category text,
  p_description text,
  p_deadline timestamptz,
  p_urgency text default 'standard'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_urgency text := coalesce(nullif(btrim(p_urgency), ''), 'standard');
  v_id uuid;
  v_code text;
begin
  if char_length(v_title) < 3 or char_length(v_title) > 120 then
    raise exception 'Give the project a title of 3 to 120 characters.' using errcode = '22023';
  end if;
  if p_description is null or char_length(btrim(p_description)) < 20 then
    raise exception 'Describe what you need in at least 20 characters.' using errcode = '22023';
  end if;
  if p_deadline is null or p_deadline <= now() + interval '1 hour' then
    raise exception 'Pick a deadline at least an hour from now.' using errcode = '22023';
  end if;
  if v_urgency not in ('standard', 'express', 'urgent') then
    raise exception 'Pick standard, express or urgent.' using errcode = '22023';
  end if;

  v_id := public.create_project(p_category, p_description, p_deadline, null);

  update public.projects set
    title = v_title,
    description = left(btrim(p_description), 4000),
    deadline_utc = p_deadline,
    urgency = v_urgency,
    updated_at = now()
  where id = v_id
  returning code into v_code;

  return jsonb_build_object('id', v_id, 'code', v_code, 'status', 'awaiting_quote');
end;
$$;
revoke all on function public.client_submit_project(text, text, text, timestamptz, text) from public, anon;
grant execute on function public.client_submit_project(text, text, text, timestamptz, text) to authenticated;

-- Checkout ------------------------------------------------------------------------------
-- The exact charge for the current quote, or an error the app can show. Read-only: it
-- never marks anything paid (only the verified payment.captured webhook does).
create or replace function public.client_checkout_quote(p_project uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_quote public.quotes;
begin
  v_row := public.client_own_project(p_project);
  if public.is_suspended((select auth.uid())) then
    raise exception 'Your account is suspended.' using errcode = '42501';
  end if;
  if v_row.status <> 'quoted' then
    raise exception 'There is no quote to pay on this project.' using errcode = '55000';
  end if;
  if v_row.quote_expires_at is not null and v_row.quote_expires_at <= now() then
    raise exception 'This quote has expired. Ask for a new one.' using errcode = '55000';
  end if;
  select * into v_quote from public.quotes where project_id = p_project order by created_at desc limit 1;
  if v_quote.id is null or coalesce(v_quote.charge_amount_minor, 0) <= 0 then
    raise exception 'There is no quote to pay on this project.' using errcode = '55000';
  end if;
  return jsonb_build_object(
    'project_id', p_project,
    'quote_id', v_quote.id,
    'currency', v_quote.charge_currency,
    'amount_minor', v_quote.charge_amount_minor,
    'expires_at', v_row.quote_expires_at
  );
end;
$$;
revoke all on function public.client_checkout_quote(uuid) from public, anon;
grant execute on function public.client_checkout_quote(uuid) to authenticated;

-- Approve -------------------------------------------------------------------------------
create or replace function public.client_approve(p_project uuid, p_rating integer default null, p_review text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_review text := nullif(btrim(coalesce(p_review, '')), '');
begin
  v_row := public.client_own_project(p_project);
  if v_row.status <> 'delivered' then
    raise exception 'Only delivered work can be approved.' using errcode = '55000';
  end if;
  if p_rating is not null and (p_rating < 1 or p_rating > 5) then
    raise exception 'Rate from 1 to 5.' using errcode = '22023';
  end if;
  if v_review is not null and char_length(v_review) > 1000 then
    raise exception 'Keep the review under 1000 characters.' using errcode = '22023';
  end if;

  update public.projects set
    status = 'approved',
    approved_at = now(),
    client_rating = coalesce(p_rating, client_rating),
    client_review_note = coalesce(v_review, client_review_note),
    updated_at = now()
  where id = p_project;

  perform public.portal_post_system_message(p_project, (select auth.uid()), 'You approved this delivery. Project complete.');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values ((select auth.uid()), 'client_approved', 'project', p_project, jsonb_build_object('rating', p_rating));

  return jsonb_build_object('project_id', p_project, 'status', 'completed');
end;
$$;
revoke all on function public.client_approve(uuid, integer, text) from public, anon;
grant execute on function public.client_approve(uuid, integer, text) to authenticated;

-- Request changes ---------------------------------------------------------------------
-- PRD BR-012: 3 free revisions. After that the request goes to QQD for a paid revision
-- quote and the work stays delivered until it is paid.
create or replace function public.client_request_revision(p_project uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_used integer;
begin
  v_row := public.client_own_project(p_project);
  if v_row.status <> 'delivered' then
    raise exception 'You can ask for changes once the work is delivered.' using errcode = '55000';
  end if;
  if v_row.paid_revision_pending then
    raise exception 'We''re already preparing a quote for your extra revision.' using errcode = '55000';
  end if;
  if char_length(v_reason) < 10 or char_length(v_reason) > 2000 then
    raise exception 'Tell us what to change in at least 10 characters.' using errcode = '22023';
  end if;
  v_used := coalesce(v_row.user_revision_count, 0);

  if v_used >= public.client_free_revisions() then
    update public.projects set
      paid_revision_pending = true,
      user_revision_reason = v_reason,
      updated_at = now()
    where id = p_project;
    perform public.portal_post_system_message(p_project, (select auth.uid()),
      'You''ve used your 3 free revisions. We''ll send you a quote for this change.');
    insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
      values ((select auth.uid()), 'paid_revision_requested', 'project', p_project, jsonb_build_object('revisions_used', v_used));
    return jsonb_build_object('project_id', p_project, 'status', 'delivered', 'paid_quote_requested', true,
      'revisions_used', v_used, 'free_revisions_left', 0);
  end if;

  update public.projects set
    status = 'in_progress',
    qc_bounce_count = 0,
    last_bounce_reason = null,
    user_revision_reason = v_reason,
    user_revision_count = v_used + 1,
    progress_label = format('Revision %s of %s', v_used + 1, public.client_free_revisions()),
    progress_updated_at = now(),
    updated_at = now()
  where id = p_project;

  -- The experts who delivered pick the work back up.
  update public.project_doers set status = 'accepted'
    where project_id = p_project and status = 'completed';

  perform public.portal_post_system_message(p_project, (select auth.uid()), 'Revision requested');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values ((select auth.uid()), 'revision_requested', 'project', p_project, jsonb_build_object('revision', v_used + 1));

  return jsonb_build_object('project_id', p_project, 'status', 'in_progress', 'paid_quote_requested', false,
    'revisions_used', v_used + 1, 'free_revisions_left', public.client_free_revisions() - v_used - 1);
end;
$$;
revoke all on function public.client_request_revision(uuid, text) from public, anon;
grant execute on function public.client_request_revision(uuid, text) to authenticated;

-- Flag ------------------------------------------------------------------------------------
-- PRD 6.5: up to 3 flags on live work. The supervisor replies within 2 hours; the third flag
-- opens a Support ticket.
create or replace function public.client_raise_flag(p_project uuid, p_reason text, p_detail text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_detail text := btrim(coalesce(p_detail, ''));
  v_count integer;
  v_flag uuid;
  v_ticket uuid;
begin
  v_row := public.client_own_project(p_project);
  if v_row.status not in ('paid', 'in_progress', 'in_review', 'delivered') then
    raise exception 'You can flag a project while the work is under way.' using errcode = '55000';
  end if;
  if v_row.flag_count >= public.client_max_flags() then
    raise exception 'This project already has 3 flags. Our Support team is on it.' using errcode = '55000';
  end if;
  if p_reason is null or p_reason not in ('delay', 'quality', 'communication', 'scope_mismatch', 'other') then
    raise exception 'Pick a reason.' using errcode = '22023';
  end if;
  if char_length(v_detail) < 10 or char_length(v_detail) > 500 then
    raise exception 'Tell us what''s wrong in 10 to 500 characters.' using errcode = '22023';
  end if;

  v_count := v_row.flag_count + 1;
  insert into public.project_flags (project_id, raised_by, reason, detail)
    values (p_project, (select auth.uid()), p_reason, v_detail)
    returning id into v_flag;
  update public.projects set flag_count = v_count, updated_at = now() where id = p_project;

  if v_count = public.client_max_flags() then
    insert into public.tickets (opener_id, project_id, subject, category)
      values ((select auth.uid()), p_project,
        format('Third flag on %s', coalesce(v_row.code, left(p_project::text, 8))),
        case when p_reason = 'delay' then 'delay_complaint' else 'quality_complaint' end)
      returning id into v_ticket;
    update public.project_flags set ticket_id = v_ticket where id = v_flag;
  end if;

  perform public.portal_post_system_message(p_project, (select auth.uid()),
    case when v_ticket is null then 'This project has been escalated. Your coordinator will reply soon.'
         else 'This project has been escalated to our Support team.' end);
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values ((select auth.uid()), 'client_flag', 'project', p_project,
      jsonb_build_object('flag_id', v_flag, 'flag', v_count, 'reason', p_reason, 'ticket_id', v_ticket));

  return jsonb_build_object('project_id', p_project, 'flag_id', v_flag, 'flags_used', v_count,
    'flags_left', public.client_max_flags() - v_count, 'ticket_id', v_ticket);
end;
$$;
revoke all on function public.client_raise_flag(uuid, text, text) from public, anon;
grant execute on function public.client_raise_flag(uuid, text, text) to authenticated;

-- Rate --------------------------------------------------------------------------------------
create or replace function public.client_rate(p_project uuid, p_rating integer, p_review text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_review text := nullif(btrim(coalesce(p_review, '')), '');
begin
  v_row := public.client_own_project(p_project);
  if v_row.status <> 'approved' and v_row.payout_released_at is null then
    raise exception 'You can rate once the project is complete.' using errcode = '55000';
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'Rate from 1 to 5.' using errcode = '22023';
  end if;
  if v_review is not null and char_length(v_review) > 1000 then
    raise exception 'Keep the review under 1000 characters.' using errcode = '22023';
  end if;
  update public.projects set client_rating = p_rating, client_review_note = coalesce(v_review, client_review_note), updated_at = now()
    where id = p_project;
  return jsonb_build_object('project_id', p_project, 'rating', p_rating);
end;
$$;
revoke all on function public.client_rate(uuid, integer, text) from public, anon;
grant execute on function public.client_rate(uuid, integer, text) to authenticated;

-- Ask for a new quote ---------------------------------------------------------------------
create or replace function public.client_request_requote(p_project uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
begin
  v_row := public.client_own_project(p_project);
  if not ((v_row.status = 'quoted' and v_row.quote_expires_at is not null and v_row.quote_expires_at <= now())
          or (v_row.status = 'cancelled' and v_row.cancellation_reason = 'quote_expired')) then
    raise exception 'You can ask for a new quote once the old one has expired.' using errcode = '55000';
  end if;
  if v_row.deadline_utc is not null and v_row.deadline_utc <= now() + interval '1 hour' then
    raise exception 'Your deadline has passed. Submit a new request with a new deadline.' using errcode = '55000';
  end if;
  perform public.portal_reset_quote(p_project, (select auth.uid()), 'You asked for a new quote. We''ll send it shortly.');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values ((select auth.uid()), 'client_requote', 'project', p_project, jsonb_build_object('from_status', v_row.status));
  return jsonb_build_object('project_id', p_project, 'status', 'awaiting_quote');
end;
$$;
revoke all on function public.client_request_requote(uuid) from public, anon;
grant execute on function public.client_request_requote(uuid) to authenticated;
