-- Migration 0185: close remaining middleware gaps (read/write portal-api coverage,
-- chat attachments, server rate limits, refund webhook settlement, and queue realtime).
--
-- Depends on 0171..0184 and assign-x core (0005, 0006, 0011, 0044, 0051, 0098). Safe to re-run.

-- 1. Verification / KYC onboarding metadata (VerificationPage) -------------------------
alter table public.kyc
  add column if not exists declared_name text,
  add column if not exists pan_doc_ref text,
  add column if not exists pan_legible boolean,
  add column if not exists pan_name_matches boolean,
  add column if not exists photo_id_legible boolean,
  add column if not exists photo_id_name_matches boolean,
  add column if not exists payout_name_matches boolean,
  add column if not exists assigned_supervisor_id uuid references public.profiles (id) on delete set null,
  add column if not exists rejection_reason text,
  add column if not exists verified_by uuid references public.profiles (id) on delete set null,
  add column if not exists verified_at timestamptz;

revoke select (pan_doc_ref) on public.kyc from anon, authenticated;
revoke insert (pan_doc_ref), update (pan_doc_ref) on public.kyc from anon, authenticated;

create or replace function public.portal_record_document_check(
  p_kyc uuid,
  p_actor uuid,
  p_pan_legible boolean,
  p_pan_name_matches boolean,
  p_photo_legible boolean,
  p_photo_name_matches boolean,
  p_payout_name_matches boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.kyc;
begin
  perform public.portal_assert_service();
  update public.kyc set
    pan_legible = p_pan_legible,
    pan_name_matches = p_pan_name_matches,
    photo_id_legible = p_photo_legible,
    photo_id_name_matches = p_photo_name_matches,
    payout_name_matches = p_payout_name_matches,
    updated_at = now()
  where id = p_kyc
    and status in ('pending', 'submitted')
  returning * into v_row;

  if v_row.id is null then
    raise exception 'Verification case not found or already decided.' using errcode = 'P0002';
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_actor, 'kyc_document_check', 'kyc', p_kyc, jsonb_build_object('payout_name_matches', p_payout_name_matches));

  return jsonb_build_object('id', v_row.id, 'updated_at', v_row.updated_at);
end;
$$;
revoke all on function public.portal_record_document_check(uuid, uuid, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.portal_record_document_check(uuid, uuid, boolean, boolean, boolean, boolean, boolean) to service_role;

create or replace function public.portal_assign_onboarding(
  p_kyc uuid,
  p_actor uuid,
  p_supervisor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kyc public.kyc;
  v_sup public.profiles;
begin
  perform public.portal_assert_service();
  select * into v_sup from public.profiles where id = p_supervisor;
  if v_sup.id is null or coalesce(v_sup.portal_segment, '') <> 'supervisor' or v_sup.suspended_until is not null then
    raise exception 'Select an active supervisor for onboarding.' using errcode = '22023';
  end if;

  update public.kyc set
    assigned_supervisor_id = p_supervisor,
    updated_at = now()
  where id = p_kyc
    and status in ('pending', 'submitted')
  returning * into v_kyc;

  if v_kyc.id is null then
    raise exception 'Verification case not found or already decided.' using errcode = 'P0002';
  end if;

  perform public.enqueue_notification(p_supervisor, 'portal_onboarding_assigned', 'kyc', p_kyc, '/onboarding');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_actor, 'kyc_onboarding_assigned', 'kyc', p_kyc, jsonb_build_object('supervisor_id', p_supervisor));

  return jsonb_build_object('id', v_kyc.id, 'assigned_supervisor_id', p_supervisor);
end;
$$;
revoke all on function public.portal_assign_onboarding(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.portal_assign_onboarding(uuid, uuid, uuid) to service_role;

create or replace function public.portal_decide_verification(
  p_kyc uuid,
  p_actor uuid,
  p_segment text,
  p_approve boolean,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kyc public.kyc;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public.portal_assert_service();
  select * into v_kyc from public.kyc where id = p_kyc for update;
  if v_kyc.id is null then
    raise exception 'Verification case not found.' using errcode = 'P0002';
  end if;
  if v_kyc.status in ('approved', 'rejected') then
    raise exception 'This verification case was already decided.' using errcode = '55000';
  end if;
  if p_segment = 'supervisor' and v_kyc.assigned_supervisor_id is distinct from p_actor then
    raise exception 'Verification case not found.' using errcode = 'P0002';
  end if;
  if not p_approve and char_length(v_reason) < 10 then
    raise exception 'Explain why the verification was rejected so the doer can re-upload.' using errcode = '22023';
  end if;

  update public.kyc set
    status = (case when p_approve then 'approved' else 'rejected' end)::public.kyc_status,
    rejection_reason = case when p_approve then null else left(v_reason, 1000) end,
    verified_by = p_actor,
    verified_at = now(),
    updated_at = now()
  where id = p_kyc;

  if p_approve then
    update public.profiles set
      role = 'doer',
      updated_at = now()
    where id = v_kyc.doer_id and role = 'user';
    perform public.enqueue_notification(v_kyc.doer_id, 'kyc_approved', 'kyc', p_kyc, '/profile');
  else
    perform public.enqueue_notification(v_kyc.doer_id, 'kyc_rejected', 'kyc', p_kyc, '/onboarding');
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_actor, case when p_approve then 'kyc_verified' else 'kyc_rejected' end, 'kyc', p_kyc, jsonb_build_object('doer_id', v_kyc.doer_id));

  return jsonb_build_object('id', p_kyc, 'status', case when p_approve then 'approved' else 'rejected' end);
end;
$$;
revoke all on function public.portal_decide_verification(uuid, uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.portal_decide_verification(uuid, uuid, text, boolean, text) to service_role;

-- 2. Supervisor onboarding checks & approval (SupervisorChecksPage) ----------------------
alter table public.supervisor_applications
  add column if not exists years_experience integer not null default 0,
  add column if not exists id_checked boolean not null default false,
  add column if not exists interview_done boolean not null default false,
  add column if not exists decision_reason text;

create or replace function public.portal_decide_supervisor_application(
  p_app uuid,
  p_actor uuid,
  p_approve boolean,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.supervisor_applications;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_cat text;
begin
  perform public.portal_assert_service();
  select * into v_row from public.supervisor_applications where id = p_app for update;
  if v_row.id is null then
    raise exception 'Application not found.' using errcode = 'P0002';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'Application already decided.' using errcode = '55000';
  end if;
  if p_approve and not (coalesce(v_row.id_checked, false) and coalesce(v_row.interview_done, false)) then
    raise exception 'ID check and interview must both be marked done before approving.' using errcode = '55000';
  end if;
  if not p_approve and char_length(v_reason) < 10 then
    raise exception 'Enter a rejection reason.' using errcode = '22023';
  end if;

  update public.supervisor_applications set
    status = (case when p_approve then 'approved' else 'rejected' end)::public.application_status,
    reviewed_by = p_actor,
    decision_reason = case when p_approve then null else left(v_reason, 1000) end,
    updated_at = now()
  where id = p_app;

  if p_approve then
    update public.profiles set
      role = 'supervisor',
      portal_segment = 'supervisor',
      categories = coalesce(v_row.categories, '{}'),
      updated_at = now()
    where id = v_row.applicant_id;

    delete from public.supervisor_expertise where supervisor_id = v_row.applicant_id;
    foreach v_cat in array coalesce(v_row.categories, '{}') loop
      insert into public.supervisor_expertise (supervisor_id, category) values (v_row.applicant_id, v_cat)
      on conflict (supervisor_id, category) do nothing;
    end loop;
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_actor, case when p_approve then 'supervisor_approved' else 'supervisor_rejected' end, 'supervisor_application', p_app, jsonb_build_object('applicant_id', v_row.applicant_id));

  return jsonb_build_object('id', p_app, 'status', case when p_approve then 'approved' else 'rejected' end);
end;
$$;
revoke all on function public.portal_decide_supervisor_application(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.portal_decide_supervisor_application(uuid, uuid, boolean, text) to service_role;

-- 3. Training CMS metadata on lessons (TrainingPage / TrainingEditorPage) ----------------
alter table public.lessons
  add column if not exists description text not null default '',
  add column if not exists categories text[] not null default '{}',
  add column if not exists archived boolean not null default false,
  add column if not exists has_assessment boolean not null default false,
  add column if not exists video_url text,
  add column if not exists files text[] not null default '{}';

-- 4. Reference rate bands (RatesPage / QuoteComposerPage) --------------------------------
create table if not exists public.portal_rate_bands (
  id text primary key,
  category text not null,
  scope_band text not null,
  currency text not null default 'INR',
  low_paise bigint not null check (low_paise >= 0),
  typical_paise bigint not null check (typical_paise >= 0),
  high_paise bigint not null check (high_paise >= 0),
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.portal_rate_bands enable row level security;
alter table public.portal_rate_bands force row level security;

drop policy if exists portal_rate_bands_staff_read on public.portal_rate_bands;
create policy portal_rate_bands_staff_read on public.portal_rate_bands
  for select to authenticated
  using (public.is_aal2() and public.portal_segment() in ('qqd', 'supervisor', 'support'));

insert into public.portal_rate_bands (id, category, scope_band, currency, low_paise, typical_paise, high_paise, sort_order) values
  ('rb-writing-short', 'writing_content', 'Short brief or article', 'INR', 120000, 250000, 450000, 1),
  ('rb-writing-long', 'writing_content', 'Long research report', 'INR', 500000, 950000, 1800000, 2),
  ('rb-design-kit', 'design', 'Logo and brand kit', 'INR', 1400000, 2400000, 4000000, 3),
  ('rb-design-ui', 'design', 'Web or app screens', 'INR', 1200000, 2200000, 4200000, 4),
  ('rb-creative-video', 'creative_media', 'Edited short reel', 'INR', 600000, 1200000, 2500000, 5),
  ('rb-it-feature', 'it_software', 'Full feature or API', 'INR', 1800000, 3500000, 7500000, 6),
  ('rb-ai-workflow', 'ai_automation', 'Agent or workflow build', 'INR', 1500000, 3000000, 6500000, 7),
  ('rb-marketing-audit', 'marketing', 'Campaign plan and audit', 'INR', 1000000, 2000000, 4000000, 8),
  ('rb-security-review', 'cyber_security', 'Scope assessment and fixes', 'INR', 2000000, 3800000, 8000000, 9),
  ('rb-research-sizing', 'research_business', 'Market sizing and deck', 'INR', 1400000, 2600000, 5500000, 10),
  ('rb-other-custom', 'other', 'Custom scope', 'INR', 800000, 1600000, 3500000, 11)
on conflict (id) do nothing;

-- 5. Allow chat attachments in project_files ---------------------------------------------
do $$
begin
  alter table public.project_files drop constraint if exists project_files_kind_check;
  alter table public.project_files add constraint project_files_kind_check
    check (kind in ('snapshot', 'deliverable', 'quality_report', 'chat'));
end $$;

-- 6. Server-side rate limiter (PRD 13.6: 20 messages/minute) -----------------------------
create table if not exists public.portal_rate_limits (
  rate_key text primary key,
  window_start timestamptz not null default now(),
  hits integer not null default 1
);
alter table public.portal_rate_limits enable row level security;
alter table public.portal_rate_limits force row level security;
revoke all on public.portal_rate_limits from anon, authenticated;

create or replace function public.portal_check_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_row public.portal_rate_limits;
  v_retry integer := 0;
begin
  perform public.portal_assert_service();
  select * into v_row from public.portal_rate_limits where rate_key = p_key for update;
  if v_row.rate_key is null or v_row.window_start + make_interval(secs => p_window_seconds) <= v_now then
    insert into public.portal_rate_limits (rate_key, window_start, hits)
    values (p_key, v_now, 1)
    on conflict (rate_key) do update set window_start = v_now, hits = 1;
    return jsonb_build_object('allowed', true, 'retry_after_seconds', 0);
  end if;

  if v_row.hits >= p_limit then
    v_retry := greatest(1, ceil(extract(epoch from (v_row.window_start + make_interval(secs => p_window_seconds) - v_now)))::integer);
    return jsonb_build_object('allowed', false, 'retry_after_seconds', v_retry);
  end if;

  update public.portal_rate_limits set hits = v_row.hits + 1 where rate_key = p_key;
  return jsonb_build_object('allowed', true, 'retry_after_seconds', 0);
end;
$$;
revoke all on function public.portal_check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.portal_check_rate_limit(text, integer, integer) to service_role;

-- 7. Razorpay refund webhook handler helper ----------------------------------------------
create or replace function public.portal_handle_refund_webhook(
  p_event_id text,
  p_razorpay_refund_id text,
  p_status text,
  p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.refund_requests;
  v_res jsonb;
begin
  perform public.portal_assert_service();
  if exists (select 1 from public.audit_log where action = 'refund_webhook:' || p_event_id) then
    return jsonb_build_object('ignored', true, 'reason', 'duplicate_event');
  end if;

  select * into v_req from public.refund_requests where razorpay_refund_id = p_razorpay_refund_id for update;
  if v_req.id is null then
    return jsonb_build_object('ignored', true, 'reason', 'unknown_refund');
  end if;

  if v_req.status = 'executed' and lower(p_status) = 'processed' then
    insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (null, 'refund_webhook:' || p_event_id, 'refund_request', v_req.id, jsonb_build_object('status', p_status));
    return jsonb_build_object('ignored', true, 'reason', 'already_executed');
  end if;

  if lower(p_status) = 'processed' then
    v_res := public.portal_record_refund(v_req.id, coalesce(v_req.executed_by, v_req.recommended_by), p_razorpay_refund_id, true, null);
  elsif lower(p_status) = 'failed' then
    v_res := public.portal_record_refund(v_req.id, coalesce(v_req.executed_by, v_req.recommended_by), p_razorpay_refund_id, false, coalesce(p_error, 'Razorpay refund failed.'));
  else
    return jsonb_build_object('ignored', true, 'reason', 'non_terminal_status');
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'refund_webhook:' || p_event_id, 'refund_request', v_req.id, jsonb_build_object('status', p_status));

  return v_res;
end;
$$;
revoke all on function public.portal_handle_refund_webhook(text, text, text, text) from public, anon, authenticated;
grant execute on function public.portal_handle_refund_webhook(text, text, text, text) to service_role;

-- 8. Queue / Project / Notification Realtime Broadcast Triggers --------------------------
create or replace function public.portal_broadcast_moderation() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_proj uuid;
begin
  if (tg_op = 'INSERT' and new.state = 'held')
     or (tg_op = 'UPDATE' and old.state is distinct from new.state and (old.state = 'held' or new.state = 'held')) then
    select project_id into v_proj from public.threads where id = new.thread_id;
    perform realtime.send(jsonb_build_object('id', new.id, 'project_id', v_proj, 'state', new.state), 'change', 'queue:moderation', true);
  end if;
  return null;
end;
$$;
revoke all on function public.portal_broadcast_moderation() from public, anon, authenticated;
drop trigger if exists messages_broadcast_moderation on public.messages;
create trigger messages_broadcast_moderation
  after insert or update of state on public.messages
  for each row execute function public.portal_broadcast_moderation();

create or replace function public.portal_broadcast_project() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_proj uuid;
begin
  v_proj := case when tg_table_name = 'projects' then new.id else new.project_id end;
  if v_proj is not null then
    perform realtime.send(jsonb_build_object('project_id', v_proj), 'change', 'project:' || v_proj::text, true);
  end if;
  return null;
end;
$$;
revoke all on function public.portal_broadcast_project() from public, anon, authenticated;

drop trigger if exists projects_broadcast_change on public.projects;
create trigger projects_broadcast_change
  after update of status, supervisor_id, progress_pct, delivered_at, approved_at, payout_released_at, flag_count on public.projects
  for each row execute function public.portal_broadcast_project();

drop trigger if exists project_doers_broadcast_change on public.project_doers;
create trigger project_doers_broadcast_change
  after insert or update of status, working_link, submitted_at, payout_status on public.project_doers
  for each row execute function public.portal_broadcast_project();

drop trigger if exists project_flags_broadcast_change on public.project_flags;
create trigger project_flags_broadcast_change
  after insert or update of resolved_at on public.project_flags
  for each row execute function public.portal_broadcast_project();

create or replace function public.portal_broadcast_notification() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(jsonb_build_object('id', new.id, 'template_type', new.template_type), 'INSERT', 'notifications:' || new.recipient_id::text, true);
  return null;
end;
$$;
revoke all on function public.portal_broadcast_notification() from public, anon, authenticated;
drop trigger if exists notifications_broadcast_insert on public.notifications;
create trigger notifications_broadcast_insert
  after insert on public.notifications
  for each row execute function public.portal_broadcast_notification();

create or replace function public.portal_broadcast_disbursement() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(jsonb_build_object('project_id', new.project_id), 'change', 'queue:disbursements', true);
  return null;
end;
$$;
revoke all on function public.portal_broadcast_disbursement() from public, anon, authenticated;
drop trigger if exists razorpay_payouts_broadcast_disbursement on public.razorpay_payouts;
create trigger razorpay_payouts_broadcast_disbursement
  after insert or update of status on public.razorpay_payouts
  for each row execute function public.portal_broadcast_disbursement();
