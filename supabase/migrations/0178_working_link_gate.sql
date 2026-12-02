-- Migration 0178: the company workspace link and the start gate (build list step 6).
--
-- Depends on 0171, 0173, 0174 and 0177. Safe to re-run.
--
-- BR-018: doers work only inside a company workspace that the supervisor sets up. Before
-- this, portal-api accepted any https link, nobody was told when one was set, and start_work
-- (assign-x 0023) let the original doer start with no link at all, while doers on extra parts
-- could not start. This adds:
--
--   portal_config.workspace_hosts   the approved workspace providers (edit in AdminX)
--   is_allowed_workspace_url        https only, approved host, no login, port or raw IP
--   portal_set_working_link         supervisor sets a part's link: checks, tells the client
--                                   an expert is on the project, tells the doer which
--                                   workspace login to use
--   set_working_doc                 the staff RPC from 0171 now uses the same allow-list
--   start_work                      a doer starts only with a working link on their part
--
-- The host list matches src/lib/safe-url.ts WORKSPACE_HOSTS in the portal.

alter table public.portal_config
  add column if not exists workspace_hosts text[] not null default array[
    'figma.com', 'docs.google.com', 'drive.google.com', 'sheets.google.com', 'slides.google.com',
    'canva.com', 'github.com', 'gitlab.com', 'notion.so', 'miro.com', 'frame.io', 'dropbox.com',
    'onedrive.live.com', 'sharepoint.com'
  ];

-- Allow-list check --------------------------------------------------------------------------
-- Returns null when the link is fine, or the reason it isn't (shown to staff as it is).
create or replace function public.workspace_url_problem(p_url text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_url text := btrim(coalesce(p_url, ''));
  v_authority text;
  v_host text;
  v_hosts text[];
begin
  if v_url = '' then
    return 'Enter the workspace link.';
  end if;
  if length(v_url) > 2048 or v_url ~ '[[:space:][:cntrl:]]' then
    return 'That link is too long or has spaces in it.';
  end if;
  if v_url !~* '^https://' then
    return 'Workspace links must start with https://';
  end if;
  v_authority := lower(substring(v_url from '^[hH][tT][tT][pP][sS]://([^/?#]*)'));
  if v_authority is null or v_authority = '' then
    return 'Enter a full workspace link.';
  end if;
  if position('@' in v_authority) > 0 then
    return 'Remove the username or password from the link.';
  end if;
  if position(':' in v_authority) > 0 then
    return 'Workspace links can''t use a custom port.';
  end if;
  v_host := v_authority;
  if v_host ~ '^[0-9.]+$' or position('.' in v_host) = 0 or v_host = 'localhost'
     or v_host like '%.internal' or v_host like '%.local' then
    return 'Use the workspace provider''s public address.';
  end if;
  select workspace_hosts into v_hosts from public.portal_config where id = 1;
  if not exists (
    select 1 from unnest(coalesce(v_hosts, '{}'::text[])) as h(host)
     where v_host = lower(h.host) or v_host like '%.' || lower(h.host)
  ) then
    return 'That isn''t an approved company workspace (Figma, Google Docs or Drive, Canva, GitHub, Notion and similar).';
  end if;
  return null;
end;
$$;
revoke all on function public.workspace_url_problem(text) from public, anon, authenticated;

create or replace function public.is_allowed_workspace_url(p_url text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.workspace_url_problem(p_url) is null
$$;
revoke all on function public.is_allowed_workspace_url(text) from public, anon;
grant execute on function public.is_allowed_workspace_url(text) to authenticated;

-- Supervisor sets one part's workspace link -----------------------------------------------------
create or replace function public.portal_set_working_link(p_part uuid, p_actor uuid, p_url text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_part public.project_doers;
  v_project public.projects;
  v_url text := btrim(coalesce(p_url, ''));
  v_problem text;
  v_first boolean;
  v_others integer;
  v_label text;
  v_thread uuid;
  v_login text;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'working links are set through the portal API' using errcode = '42501';
  end if;

  select * into v_part from public.project_doers where id = p_part for update;
  if v_part.id is null then
    raise exception 'Assignment not found.' using errcode = 'P0002';
  end if;
  select * into v_project from public.projects where id = v_part.project_id for update;
  if v_project.supervisor_id is distinct from p_actor then
    raise exception 'Assignment not found.' using errcode = 'P0002';
  end if;
  if v_part.status not in ('accepted', 'completed') then
    raise exception 'Set the working link after the doer accepts.' using errcode = '55000';
  end if;
  if v_project.status not in ('paid', 'in_progress', 'in_review') then
    raise exception 'This project is no longer active.' using errcode = '55000';
  end if;
  v_problem := public.workspace_url_problem(v_url);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;

  v_first := v_part.working_link is null;
  update public.project_doers set working_link = v_url where id = p_part;
  -- Keep the older single-doer column in step for the project's first doer.
  if v_project.doer_id = v_part.doer_id or v_project.doer_id is null then
    update public.projects set working_doc_url = v_url, updated_at = now() where id = v_project.id;
  else
    update public.projects set updated_at = now() where id = v_project.id;
  end if;

  if v_first then
    -- Tell the client an expert is on the project, by discipline only (never a name).
    select count(*) into v_others from public.project_doers
      where project_id = v_project.id and id <> p_part and status in ('accepted', 'completed') and working_link is not null;
    v_label := public.discipline_label(v_part.discipline) || ' Expert';
    perform public.portal_post_system_message(v_project.id, p_actor,
      format('%s %s %s', case when v_label ~* '^[aeiou]' then 'An' else 'A' end, v_label,
        case when v_others > 0 then 'has joined your project' else 'has been allotted to your project' end));
    -- PRD 16.2: the client hears an expert is assigned (in-app and WhatsApp).
    perform public.enqueue_notification(v_project.user_id, 'expert_assigned', 'project', v_project.id, '/projects/' || v_project.id);
  end if;

  -- Tell the doer, in the doer chat, where to work and which company login to use.
  select login into v_login from public.workspace_logins where active_project_doer_id = p_part;
  insert into public.threads (project_id, kind) values (v_project.id, 'supervisor_doer')
    on conflict (project_id, kind) do nothing;
  select id into v_thread from public.threads where project_id = v_project.id and kind = 'supervisor_doer';
  insert into public.messages (thread_id, author_id, body, state)
    values (v_thread, p_actor,
      case when v_first then 'Your company workspace is ready. Open it from the project page and work only inside it.'
           else 'Your workspace link has changed. Use the new one from the project page.' end
      || case when v_login is not null then format(' Sign in as %s.', v_login) else '' end,
      'delivered');
  -- The message trigger alerts the project's first doer; a doer on another part needs their own alert.
  if v_project.doer_id is distinct from v_part.doer_id then
    perform public.enqueue_notification(v_part.doer_id, 'message_posted', 'thread', v_thread, '/work/' || v_project.id);
  end if;

  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'working_link_set', 'project', v_project.id, jsonb_build_object('part_id', p_part, 'first', v_first));

  return jsonb_build_object('part_id', p_part, 'project_id', v_project.id, 'first', v_first, 'workspace_login', v_login);
end;
$$;
revoke all on function public.portal_set_working_link(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_set_working_link(uuid, uuid, text) to service_role;

-- Staff RPC from 0171, now with the allow-list (same signature and grants) ------------------------
create or replace function public.set_working_doc(p_id uuid, p_url text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
  v_url text := nullif(btrim(p_url), '');
  v_seg text := public.portal_segment();
  v_problem text;
begin
  if v_seg not in ('supervisor', 'qqd') or not public.is_aal2() then
    raise exception 'only an authenticated supervisor with 2FA may set company working links';
  end if;
  if v_url is not null then
    v_problem := public.workspace_url_problem(v_url);
    if v_problem is not null then
      raise exception '%', v_problem;
    end if;
  end if;

  update public.projects
    set working_doc_url = v_url, updated_at = now()
    where id = p_id
      and (v_seg = 'qqd' or supervisor_id = (select auth.uid()))
      and status in ('paid', 'in_progress', 'in_review');
  get diagnostics n = row_count;

  if n > 0 then
    update public.project_doers
      set working_link = v_url
      where project_id = p_id and status in ('accepted', 'completed');
  end if;
  return n > 0;
end;
$$;
revoke all on function public.set_working_doc(uuid, text) from public, anon;
grant execute on function public.set_working_doc(uuid, text) to authenticated;

-- Start gate (same signature and grants as assign-x 0023) -----------------------------------------
-- A doer on any accepted part may start once their part has a working link. The project moves
-- from paid to in progress on the first start; later parts starting is a no-op that succeeds.
create or replace function public.start_work(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := (select auth.uid());
  v_status public.project_status;
  v_has_link boolean;
begin
  select status into v_status from public.projects where id = p_id for update;
  if v_status is null then
    return false;
  end if;

  select exists (
    select 1 from public.project_doers pd
     where pd.project_id = p_id and pd.doer_id = v_uid and pd.status = 'accepted'
       and pd.working_link is not null
  ) or exists (
    -- Older single-doer projects keep the link on the project.
    select 1 from public.projects p
     where p.id = p_id and p.doer_id = v_uid and p.working_doc_url is not null
       and not exists (select 1 from public.project_doers pd where pd.project_id = p_id and pd.doer_id = v_uid)
  ) into v_has_link;

  if not v_has_link then
    return false;
  end if;
  if v_status = 'in_progress' then
    return true;
  end if;
  if v_status <> 'paid' then
    return false;
  end if;
  update public.projects set status = 'in_progress', updated_at = now() where id = p_id;
  return true;
end;
$$;
revoke all on function public.start_work(uuid) from public, anon;
grant execute on function public.start_work(uuid) to authenticated;
