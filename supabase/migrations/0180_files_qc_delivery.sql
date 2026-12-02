-- Migration 0180: files, quality check and delivery (build list step 8).
--
-- Depends on 0171, 0173, 0177 and 0179. Safe to re-run.
--
-- Doers work inside the company workspace (PRD 10.x, BR-018), so a doer "submits" by marking
-- their part done; the supervisor then quality-checks and uploads the final files from the
-- portal. Before this, portal-api stored no files at all, delivery had no gates, a send-back
-- was a bare status change, only the first doer could submit, and doer slots never freed.
--
--   portal-files bucket     private; only the service role reads it, downloads are signed URLs
--   project_files           snapshots, deliverables and quality reports staff upload, after the
--                           bytes are checked (portal-api)
--   project_doers.submitted_at  each part is submitted on its own
--   submit_part, submit_for_review  a doer submits their part; the project goes to final
--                           checks when every part is in (submit_for_review keeps its
--                           assign-x signature, so Dolancer works unchanged)
--   portal_deliver          only with a complete QC, at least one deliverable and, for writing,
--                           the originality report; shows the files to the client, frees doer
--                           slots and workspace logins
--   portal_send_back        back to the doers with a reason; QQD alerted at the third bounce
--   portal_submit_own_work  a supervisor who took the work on sends it to final checks
--   projects_status_reset   back to work after delivery or final checks: parts submit again and
--                           delivered files are hidden until the next delivery
--   project_files_client, client_file_download  what the client sees and may download
--
-- File checks: type by magic bytes (never the declared type), size limits, safe names. There is
-- no antivirus engine in this stack yet; "clean" means the bytes were verified as an allowed
-- type. Wire a scanner into portal-api before scan_status can mean more.

-- 1. Storage --------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('portal-files', 'portal-files', false, 104857600)
on conflict (id) do nothing;
-- No storage policies for authenticated users on purpose: reads go through signed URLs that
-- portal-api and client-files create after their own checks.

-- 2. Files staff upload ------------------------------------------------------------------------
create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  kind text not null check (kind in ('snapshot', 'deliverable', 'quality_report')),
  object_path text not null unique,
  filename text not null check (char_length(filename) between 1 and 200),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  uploaded_by uuid not null references public.profiles (id) on delete restrict,
  scan_status text not null default 'clean' check (scan_status in ('pending', 'clean', 'infected')),
  client_visible boolean not null default false,
  note text check (note is null or char_length(note) <= 500),
  message_id uuid references public.messages (id) on delete set null,
  removed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists project_files_project_idx on public.project_files (project_id, created_at);

alter table public.project_files enable row level security;
alter table public.project_files force row level security;
revoke all on public.project_files from anon, authenticated;

-- 3. Parts submit on their own ----------------------------------------------------------------
alter table public.project_doers
  add column if not exists submitted_at timestamptz,
  add column if not exists submit_note text check (submit_note is null or char_length(submit_note) <= 1000);

-- Dolancer's project view (0171) plus whether this doer's part is submitted, appended at the end.
create or replace view public.projects_doer with (security_barrier = true) as
  select p.id, p.category, p.status, p.created_at, p.updated_at,
    coalesce(pd.working_link, p.working_doc_url) as working_doc_url,
    p.progress_pct, p.supervisor_id, p.qc_bounce_count, p.last_bounce_reason,
    coalesce(pd.payout_amount_inr, q.doer_payout_paise) as doer_payout_paise,
    coalesce(p.doer_brief, q.doer_brief) as doer_brief,
    q.delivery_at,
    p.user_revision_reason, p.user_revision_count,
    pd.submitted_at as part_submitted_at
  from public.projects p
  left join public.project_doers pd
    on pd.project_id = p.id
   and pd.doer_id = (select auth.uid())
   and pd.status in ('accepted', 'completed')
  left join lateral (
    select quotes.doer_payout_paise, quotes.doer_brief, quotes.delivery_at
    from public.quotes where quotes.project_id = p.id order by quotes.created_at desc limit 1
  ) q on true
  where p.doer_id = (select auth.uid()) or pd.id is not null;

create or replace function public.submit_part(p_id uuid, p_note text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_project public.projects;
  v_part public.project_doers;
  v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 1000);
begin
  if (auth.jwt() ->> 'assignx_role') is distinct from 'doer' then
    return false;
  end if;
  select * into v_project from public.projects where id = p_id for update;
  if v_project.id is null or v_project.status <> 'in_progress' then
    return false;
  end if;

  select * into v_part from public.project_doers
    where project_id = p_id and doer_id = v_uid and status = 'accepted' for update;

  if v_part.id is null then
    -- Older single-doer projects with no parts: the original assign-x behaviour.
    if v_project.doer_id is distinct from v_uid
       or exists (select 1 from public.project_doers where project_id = p_id) then
      return false;
    end if;
  else
    if v_part.working_link is null or v_part.submitted_at is not null then
      return false;
    end if;
    update public.project_doers set submitted_at = now(), submit_note = v_note where id = v_part.id;
    -- Other parts still working: the project stays in progress.
    if exists (select 1 from public.project_doers
                where project_id = p_id and status = 'accepted' and submitted_at is null) then
      perform public.enqueue_notification(v_project.supervisor_id, 'portal_part_submitted', 'project', p_id, '/projects/' || p_id);
      insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
        values (v_uid, 'part_submitted', 'project', p_id, jsonb_build_object('part_id', v_part.id));
      return true;
    end if;
  end if;

  -- Every part is in: final checks start with a fresh checklist.
  update public.projects set
    status = 'in_review',
    last_bounce_reason = null,
    qc_data = null,
    progress_pct = greatest(coalesce(progress_pct, 0), 90),
    progress_label = 'Submitted for final checks',
    progress_updated_at = now(),
    updated_at = now()
  where id = p_id;
  delete from public.project_qc_checks where project_id = p_id;
  perform public.enqueue_notification(v_project.supervisor_id, 'portal_work_submitted', 'project', p_id, '/qc/' || p_id);
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (v_uid, 'submitted_for_review', 'project', p_id, jsonb_build_object('part_id', v_part.id));
  return true;
end;
$$;
revoke all on function public.submit_part(uuid, text) from public, anon;
grant execute on function public.submit_part(uuid, text) to authenticated;

-- Same signature and grants as assign-x 0117; Dolancer calls this.
create or replace function public.submit_for_review(p_id uuid) returns boolean
  language sql security definer set search_path = public as $$
  select public.submit_part(p_id, null)
$$;
revoke all on function public.submit_for_review(uuid) from public, anon;
grant execute on function public.submit_for_review(uuid) to authenticated;

-- 4. Back to work resets ------------------------------------------------------------------------
create or replace function public.projects_status_reset() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'in_progress' and old.status in ('in_review', 'delivered') then
    update public.project_doers set submitted_at = null
      where project_id = new.id and status = 'accepted';
  end if;
  if new.status = 'in_progress' and old.status = 'delivered' then
    -- A revision: the client sees the files again only on the next delivery (PRD 9.4).
    update public.project_files set client_visible = false
      where project_id = new.id and kind in ('deliverable', 'quality_report');
  end if;
  return null;
end;
$$;
revoke all on function public.projects_status_reset() from public, anon, authenticated;

drop trigger if exists projects_status_reset on public.projects;
create trigger projects_status_reset
  after update of status on public.projects
  for each row execute function public.projects_status_reset();

-- 5. Deliver ------------------------------------------------------------------------------------
create or replace function public.portal_deliver(p_project uuid, p_actor uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 2000);
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'delivery goes through the portal API' using errcode = '42501';
  end if;
  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if v_row.status <> 'in_review' then
    raise exception 'Only work in final checks can be delivered.' using errcode = '55000';
  end if;
  if v_row.qc_data is null or (v_row.qc_data ->> 'completed_at') is null then
    raise exception 'Complete every quality check before delivering.' using errcode = '55000';
  end if;
  if not exists (select 1 from public.project_files
                  where project_id = p_project and kind = 'deliverable' and removed_at is null and scan_status = 'clean') then
    raise exception 'Upload at least one deliverable file.' using errcode = '55000';
  end if;
  if v_row.category = 'writing_content' and not exists (
    select 1 from public.project_files
     where project_id = p_project and kind = 'quality_report' and removed_at is null and scan_status = 'clean') then
    raise exception 'Attach the originality and AI report for written work.' using errcode = '55000';
  end if;

  update public.projects set
    status = 'delivered',
    delivery_note = v_note,
    progress_pct = 100,
    progress_label = 'Delivered',
    progress_updated_at = now(),
    updated_at = now()
  where id = p_project;

  -- The client can view the delivery now; downloads open on approval (PRD 9.4).
  update public.project_files set client_visible = true
    where project_id = p_project and kind in ('deliverable', 'quality_report') and removed_at is null;
  -- BR-021: doers' slots free on delivery; the workspace login is freed by the 0177 trigger.
  update public.project_doers set status = 'completed'
    where project_id = p_project and status = 'accepted';

  perform public.portal_post_system_message(p_project, p_actor, 'Your work has been delivered');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'delivered', 'project', p_project, '{}'::jsonb);
  return jsonb_build_object('project_id', p_project, 'status', 'delivered');
end;
$$;
revoke all on function public.portal_deliver(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_deliver(uuid, uuid, text) to service_role;

-- 6. Send back -----------------------------------------------------------------------------------
create or replace function public.portal_send_back(p_project uuid, p_actor uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_thread uuid;
  v_bounces integer;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'send-backs go through the portal API' using errcode = '42501';
  end if;
  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if v_row.status <> 'in_review' then
    raise exception 'Only work in final checks can be sent back.' using errcode = '55000';
  end if;
  if char_length(v_reason) < 10 or char_length(v_reason) > 2000 then
    raise exception 'Tell the doer what needs to change, in at least a sentence.' using errcode = '22023';
  end if;

  v_bounces := coalesce(v_row.qc_bounce_count, 0) + 1;
  update public.projects set
    status = 'in_progress',
    qc_data = null,
    qc_bounce_count = v_bounces,
    last_bounce_reason = v_reason,
    progress_label = 'Changes requested in final checks',
    progress_updated_at = now(),
    updated_at = now()
  where id = p_project;

  insert into public.threads (project_id, kind) values (p_project, 'supervisor_doer') on conflict (project_id, kind) do nothing;
  select id into v_thread from public.threads where project_id = p_project and kind = 'supervisor_doer';
  insert into public.messages (thread_id, author_id, body, state)
    values (v_thread, p_actor, 'Sent back for changes: ' || v_reason, 'delivered');

  if v_bounces >= 3 then
    perform public.portal_notify_segment('qqd', 'qc_bounce_limit', p_project, '/projects/' || p_project);
  end if;
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'sent_back', 'project', p_project, jsonb_build_object('bounce', v_bounces));
  return jsonb_build_object('project_id', p_project, 'status', 'in_progress', 'qc_bounce_count', v_bounces);
end;
$$;
revoke all on function public.portal_send_back(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_send_back(uuid, uuid, text) to service_role;

-- 7. Supervisor did the work themselves -----------------------------------------------------------
create or replace function public.portal_submit_own_work(p_project uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'this goes through the portal API' using errcode = '42501';
  end if;
  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if not v_row.self_assigned or v_row.status not in ('paid', 'in_progress') then
    raise exception 'Only work you took on yourself can be sent this way.' using errcode = '55000';
  end if;
  update public.projects set
    status = 'in_review', qc_data = null, progress_pct = 100,
    progress_label = 'Ready for quality check', progress_updated_at = now(), updated_at = now()
  where id = p_project;
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'submitted_own_work', 'project', p_project, '{}'::jsonb);
  return jsonb_build_object('project_id', p_project, 'status', 'in_review');
end;
$$;
revoke all on function public.portal_submit_own_work(uuid, uuid) from public, anon, authenticated;
grant execute on function public.portal_submit_own_work(uuid, uuid) to service_role;

-- 8. What the client sees -----------------------------------------------------------------------
create or replace view public.project_files_client with (security_barrier = true) as
  select f.id, f.project_id, f.kind, f.filename, f.mime_type, f.size_bytes, f.note, f.created_at,
    (f.kind = 'snapshot' or p.status = 'approved') as downloadable
  from public.project_files f
  join public.projects p on p.id = f.project_id
  where p.user_id = (select auth.uid())
    and (select auth.jwt() ->> 'assignx_role') = 'user'
    and f.client_visible and f.removed_at is null and f.scan_status = 'clean';
revoke all on public.project_files_client from anon;
grant select on public.project_files_client to authenticated;

-- Where to sign a download, only when the client may have it: snapshots any time, delivered
-- files once the client approves (PRD 9.4). Used by the client-files Edge Function.
create or replace function public.client_file_download(p_file uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_path text;
  v_name text;
begin
  select f.object_path, f.filename into v_path, v_name
    from public.project_files f join public.projects p on p.id = f.project_id
   where f.id = p_file
     and p.user_id = (select auth.uid())
     and (select auth.jwt() ->> 'assignx_role') = 'user'
     and f.client_visible and f.removed_at is null and f.scan_status = 'clean'
     and (f.kind = 'snapshot' or p.status = 'approved');
  if v_path is null then
    raise exception 'File not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('object_path', v_path, 'filename', v_name);
end;
$$;
revoke all on function public.client_file_download(uuid) from public, anon;
grant execute on function public.client_file_download(uuid) to authenticated;
