-- Migration 0177: the doer offer loop (build list step 5).
--
-- Depends on 0171, 0173 and 0175. Safe to re-run.
--
-- Before this, portal-api inserted offers directly (no verified-doer check, a cap that only
-- counted some projects, a fixed 2-hour expiry), accepting an offer allocated no workspace
-- login, declining was not possible from Dolancer, cron expiry raced and told nobody, and
-- the Dolancer pool showed every paid project to every matching doer, skipping supervisor
-- offers entirely. This adds:
--
--   helpers                 doer_code, doer_live_project_count, doer_pool_left,
--                           doer_assert_can_take
--   workspace logins        a trigger hands a free expert-NN login to a doer when their part
--                           becomes accepted and frees it when the part ends
--   portal_offer_doer       supervisor sends an offer with every check in one transaction
--   respond_to_doer_offer   Dolancer accept and decline (same signature as 0171)
--   claim_project_as_doer   Dolancer accept by project id, plus the open pool claim
--   portal_open_pool        supervisor opens the pool after enough failed offers
--   portal_expire_offers    cron: expire offers, count them, alert the supervisor
--   doer_pool (view)        a doer's own live offers plus open-pool projects only
--
-- The doer share is the 33% pool from the quote (0173); offers and pool claims never go over it.

alter table public.projects add column if not exists open_pool_at timestamptz;

-- Helpers --------------------------------------------------------------------------------

-- The anonymous code staff see for a doer (matches portal-api).
create or replace function public.doer_code(p_doer uuid) returns text
language sql immutable as $$
  select 'R-' || upper(left(replace(p_doer::text, '-', ''), 6))
$$;

-- Live projects a doer is working on, counted once each (legacy doer_id or an accepted part).
create or replace function public.doer_live_project_count(p_doer uuid) returns integer
language sql stable security definer set search_path = public as $$
  select count(distinct p.id)::integer
    from public.projects p
   where p.status in ('paid', 'in_progress', 'in_review', 'delivered')
     and (p.doer_id = p_doer
          or exists (select 1 from public.project_doers pd
                      where pd.project_id = p.id and pd.doer_id = p_doer and pd.status = 'accepted'))
$$;
revoke all on function public.doer_live_project_count(uuid) from public, anon, authenticated;

-- What is left of the doer share to offer: the latest quote's doer share minus open offers
-- and working or finished parts.
create or replace function public.doer_pool_left(p_project uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select greatest(0,
    coalesce((select q.doer_payout_paise from public.quotes q where q.project_id = p_project order by q.created_at desc limit 1), 0)
    - coalesce((select sum(pd.payout_amount_inr) from public.project_doers pd
                 where pd.project_id = p_project and pd.status in ('offered', 'accepted', 'completed')), 0)
  )::bigint
$$;
revoke all on function public.doer_pool_left(uuid) from public, anon, authenticated;

-- Raises a plain reason when a doer can't take on work right now.
create or replace function public.doer_assert_can_take(p_doer uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  v_kyc public.kyc_status;
  v_cap integer;
begin
  if public.is_suspended(p_doer) then
    raise exception 'Your account is suspended.' using errcode = '42501';
  end if;
  select status into v_kyc from public.kyc where doer_id = p_doer;
  if v_kyc is distinct from 'approved' then
    raise exception 'Finish verification before taking work.' using errcode = '55000';
  end if;
  select doer_concurrency_cap into v_cap from public.portal_config where id = 1;
  if public.doer_live_project_count(p_doer) >= coalesce(v_cap, 3) then
    raise exception 'You already have % live projects, which is the limit.', coalesce(v_cap, 3) using errcode = '55000';
  end if;
end;
$$;
revoke all on function public.doer_assert_can_take(uuid) from public, anon, authenticated;

-- Workspace logins -------------------------------------------------------------------------
-- Give a part a free login, preferring the one it had before (a revision re-opens the same
-- part). If the pool of 50 is empty, QQD is alerted and the part goes ahead without one.
create or replace function public.portal_allocate_workspace_login(p_part uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_prev text;
  v_login text;
  v_project uuid;
begin
  select login into v_login from public.workspace_logins where active_project_doer_id = p_part;
  if v_login is not null then return v_login; end if;

  select workspace_identity, project_id into v_prev, v_project from public.project_doers where id = p_part;
  if v_prev is not null then
    update public.workspace_logins set active_project_doer_id = p_part, allocated_at = now()
      where login = v_prev and active_project_doer_id is null;
    if found then return v_prev; end if;
  end if;

  select login into v_login from public.workspace_logins
    where active_project_doer_id is null order by login limit 1 for update skip locked;
  if v_login is null then
    perform public.portal_notify_segment('qqd', 'portal_workspace_logins_out', v_project, '/logins');
    return null;
  end if;
  update public.workspace_logins set active_project_doer_id = p_part, allocated_at = now() where login = v_login;
  update public.project_doers set workspace_identity = v_login where id = p_part;
  return v_login;
end;
$$;
revoke all on function public.portal_allocate_workspace_login(uuid) from public, anon, authenticated;

create or replace function public.project_doers_workspace_login() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'accepted' then perform public.portal_allocate_workspace_login(new.id); end if;
  elsif new.status = 'accepted' and old.status is distinct from 'accepted' then
    perform public.portal_allocate_workspace_login(new.id);
  elsif old.status in ('offered', 'accepted') and new.status in ('removed', 'declined', 'expired', 'completed') then
    -- The login is freed for reuse; workspace_identity stays on the part as history.
    update public.workspace_logins set active_project_doer_id = null, allocated_at = null
      where active_project_doer_id = new.id;
  end if;
  return null;
end;
$$;
revoke all on function public.project_doers_workspace_login() from public, anon, authenticated;

drop trigger if exists project_doers_workspace_login on public.project_doers;
create trigger project_doers_workspace_login
  after insert or update of status on public.project_doers
  for each row execute function public.project_doers_workspace_login();

-- Send an offer -------------------------------------------------------------------------------
-- Supervisor only (portal-api checks the segment and passes the actor). p_discipline is a
-- backend category code.
create or replace function public.portal_offer_doer(
  p_project uuid,
  p_actor uuid,
  p_doer uuid,
  p_discipline text,
  p_payout_paise bigint,
  p_scope_note text default null,
  p_module uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_doer public.profiles;
  v_minutes integer;
  v_left bigint;
  v_note text := nullif(btrim(coalesce(p_scope_note, '')), '');
  v_id uuid;
  v_expires timestamptz;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'offers are sent through the portal API' using errcode = '42501';
  end if;

  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if v_row.status not in ('paid', 'in_progress') then
    raise exception 'Offers can only go out on paid projects that are under way.' using errcode = '55000';
  end if;
  if p_discipline is null or p_discipline not in (
    'writing_content', 'creative_media', 'design', 'it_software', 'ai_automation', 'marketing',
    'cyber_security', 'research_business', 'other'
  ) then
    raise exception 'Pick the part of the work this offer covers.' using errcode = '22023';
  end if;
  if p_payout_paise is null or p_payout_paise <= 0 then
    raise exception 'Set a payout amount.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 2000 then
    raise exception 'Keep the scope note under 2000 characters.' using errcode = '22023';
  end if;

  select * into v_doer from public.profiles where id = p_doer;
  if v_doer.id is null or v_doer.role::text <> 'doer' then
    raise exception 'That doer was not found.' using errcode = 'P0002';
  end if;
  -- BR-023 verified doers only, BR-021 the concurrency cap, and not suspended.
  begin
    perform public.doer_assert_can_take(p_doer);
  exception when others then
    raise exception '%: %', public.doer_code(p_doer),
      case sqlerrm
        when 'Finish verification before taking work.' then 'not verified yet, so they can''t get offers'
        when 'Your account is suspended.' then 'suspended'
        else 'already at the live project limit'
      end using errcode = '55000';
  end;

  if exists (select 1 from public.project_doers
              where project_id = p_project and doer_id = p_doer and status in ('offered', 'accepted')) then
    raise exception '% is already on this project.', public.doer_code(p_doer) using errcode = '55000';
  end if;
  if exists (select 1 from public.project_doers
              where project_id = p_project and discipline = p_discipline and status in ('offered', 'accepted', 'completed')) then
    raise exception 'This part already has an open offer or a doer.' using errcode = '55000';
  end if;

  v_left := public.doer_pool_left(p_project);
  if p_payout_paise > v_left then
    raise exception 'That''s more than the doer share. ₹% is left to offer on this project.',
      to_char(v_left / 100.0, 'FM99,99,99,990.00') using errcode = '22023';
  end if;

  select offer_expiry_minutes into v_minutes from public.portal_config where id = 1;
  v_expires := now() + make_interval(mins => coalesce(v_minutes, 120));

  insert into public.project_doers (
    project_id, doer_id, doer_code, discipline, payout_amount_inr, scope_note,
    offered_at, offer_expires_at, status, required_module_id
  ) values (
    p_project, p_doer, public.doer_code(p_doer), p_discipline, p_payout_paise, v_note,
    now(), v_expires, 'offered', p_module
  ) returning id into v_id;

  perform public.enqueue_notification(p_doer, 'work_invite', 'project', p_project, '/pool');
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'offer_sent', 'project', p_project,
      jsonb_build_object('offer_id', v_id, 'doer_id', p_doer, 'discipline', p_discipline, 'payout_paise', p_payout_paise));

  return jsonb_build_object('offer_id', v_id, 'doer_code', public.doer_code(p_doer), 'offer_expires_at', v_expires,
    'doer_share_left_paise', v_left - p_payout_paise);
end;
$$;
revoke all on function public.portal_offer_doer(uuid, uuid, uuid, text, bigint, text, uuid) from public, anon, authenticated;
grant execute on function public.portal_offer_doer(uuid, uuid, uuid, text, bigint, text, uuid) to service_role;

-- Accept (internal) ----------------------------------------------------------------------------
create or replace function public.doer_accept_offer(p_offer uuid, p_doer uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_part public.project_doers;
  v_project public.projects;
begin
  select * into v_part from public.project_doers
    where id = p_offer and doer_id = p_doer and status = 'offered' for update;
  if v_part.id is null or v_part.offer_expires_at <= now() then
    return false;
  end if;
  select * into v_project from public.projects where id = v_part.project_id for update;
  if v_project.status not in ('paid', 'in_progress') then
    return false;
  end if;
  perform public.doer_assert_can_take(p_doer);

  -- The trigger hands out a workspace login.
  update public.project_doers set status = 'accepted', accepted_at = now() where id = v_part.id;
  update public.projects set doer_id = coalesce(doer_id, p_doer), updated_at = now() where id = v_part.project_id;

  perform public.enqueue_notification(v_project.supervisor_id, 'portal_offer_accepted', 'project', v_part.project_id, '/projects/' || v_part.project_id);
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_doer, 'offer_accepted', 'project', v_part.project_id, jsonb_build_object('offer_id', v_part.id));
  return true;
end;
$$;
revoke all on function public.doer_accept_offer(uuid, uuid) from public, anon, authenticated;

-- Dolancer: accept or decline an offer (same signature and grants as 0171) -----------------------
create or replace function public.respond_to_doer_offer(p_offer_id uuid, p_accept boolean, p_reason text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.project_doers;
  v_supervisor uuid;
begin
  if (auth.jwt() ->> 'assignx_role') is distinct from 'doer' then
    return false;
  end if;
  if p_accept then
    return public.doer_accept_offer(p_offer_id, v_uid);
  end if;

  select * into v_row from public.project_doers
    where id = p_offer_id and doer_id = v_uid and status = 'offered' for update;
  if v_row.id is null or v_row.offer_expires_at <= now() then
    return false;
  end if;
  update public.project_doers
    set status = 'declined', decline_reason = left(nullif(btrim(p_reason), ''), 500)
    where id = v_row.id;
  update public.projects
    set failed_offer_count = failed_offer_count + 1, updated_at = now()
    where id = v_row.project_id
    returning supervisor_id into v_supervisor;
  perform public.enqueue_notification(v_supervisor, 'portal_offer_declined', 'project', v_row.project_id, '/projects/' || v_row.project_id);
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (v_uid, 'offer_declined', 'project', v_row.project_id, jsonb_build_object('offer_id', v_row.id));
  return true;
end;
$$;
revoke all on function public.respond_to_doer_offer(uuid, boolean, text) from public, anon;
grant execute on function public.respond_to_doer_offer(uuid, boolean, text) to authenticated;

-- Dolancer: accept by project id (the pool page), or claim an open-pool project ----------------
-- Same signature and grants as 0171. Returns false when nothing could be taken (offer gone,
-- pool closed, share used up); raises a plain reason for suspension, verification or the cap.
create or replace function public.claim_project_as_doer(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_offer uuid;
  v_project public.projects;
  v_left bigint;
begin
  if (auth.jwt() ->> 'assignx_role') is distinct from 'doer' then
    return false;
  end if;

  -- 1. A direct offer to this doer.
  select id into v_offer from public.project_doers
    where project_id = p_id and doer_id = v_uid and status = 'offered' and offer_expires_at > now()
    order by offered_at desc limit 1;
  if v_offer is not null then
    return public.doer_accept_offer(v_offer, v_uid);
  end if;

  -- 2. The open pool, only once the supervisor has opened it (FR-SV-008).
  select * into v_project from public.projects where id = p_id for update;
  if v_project.id is null or not v_project.in_open_pool or v_project.status not in ('paid', 'in_progress') then
    return false;
  end if;
  if not exists (
    select 1 from public.doer_skills ds join public.skills s on s.id = ds.skill_id
     where ds.doer_id = v_uid and s.category = v_project.category
  ) then
    return false;
  end if;
  if exists (select 1 from public.project_doers
              where project_id = p_id and doer_id = v_uid and status in ('offered', 'accepted', 'completed')) then
    return false;
  end if;
  v_left := public.doer_pool_left(p_id);
  if v_left <= 0 then
    return false;
  end if;
  perform public.doer_assert_can_take(v_uid);

  begin
    -- The trigger hands out a workspace login.
    insert into public.project_doers (
      project_id, doer_id, doer_code, discipline, payout_amount_inr, scope_note,
      offered_at, offer_expires_at, accepted_at, status
    ) values (
      p_id, v_uid, public.doer_code(v_uid), v_project.category, v_left, 'Claimed from the open pool',
      now(), now(), now(), 'accepted'
    );
  exception when unique_violation then
    return false;
  end;
  update public.projects
    set doer_id = coalesce(doer_id, v_uid), in_open_pool = false, updated_at = now()
    where id = p_id;
  perform public.enqueue_notification(v_project.supervisor_id, 'portal_pool_claimed', 'project', p_id, '/projects/' || p_id);
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (v_uid, 'pool_claimed', 'project', p_id, jsonb_build_object('payout_paise', v_left));
  return true;
end;
$$;
revoke all on function public.claim_project_as_doer(uuid) from public, anon;
grant execute on function public.claim_project_as_doer(uuid) to authenticated;

-- Supervisor opens the pool -----------------------------------------------------------------
create or replace function public.portal_open_pool(p_project uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.projects;
  v_needed integer;
begin
  if (auth.jwt() ->> 'role') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'the pool is opened through the portal API' using errcode = '42501';
  end if;
  select * into v_row from public.projects where id = p_project for update;
  if v_row.id is null or v_row.supervisor_id is distinct from p_actor then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if v_row.status not in ('paid', 'in_progress') then
    raise exception 'The pool is for paid projects that are under way.' using errcode = '55000';
  end if;
  select open_pool_after_failed_offers into v_needed from public.portal_config where id = 1;
  v_needed := coalesce(v_needed, 2);
  if v_row.failed_offer_count < v_needed then
    raise exception 'The pool opens after % direct offers are declined or expire.', v_needed using errcode = '55000';
  end if;
  if public.doer_pool_left(p_project) <= 0 then
    raise exception 'Nothing is left in the doer share to offer.' using errcode = '55000';
  end if;
  update public.projects set in_open_pool = true, open_pool_at = now(), updated_at = now() where id = p_project;
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor, 'pool_opened', 'project', p_project, '{}'::jsonb);
  return jsonb_build_object('project_id', p_project, 'in_open_pool', true);
end;
$$;
revoke all on function public.portal_open_pool(uuid, uuid) from public, anon, authenticated;
grant execute on function public.portal_open_pool(uuid, uuid) to service_role;

-- Cron: expire offers --------------------------------------------------------------------------
create or replace function public.portal_expire_offers()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_supervisor uuid;
  v_total integer := 0;
begin
  for r in
    with expired as (
      update public.project_doers set status = 'expired'
       where status = 'offered' and offer_expires_at < now()
      returning project_id
    )
    select project_id, count(*)::integer as n from expired group by project_id
  loop
    update public.projects
      set failed_offer_count = failed_offer_count + r.n, updated_at = now()
      where id = r.project_id
      returning supervisor_id into v_supervisor;
    perform public.enqueue_notification(v_supervisor, 'portal_offer_expired', 'project', r.project_id, '/projects/' || r.project_id);
    v_total := v_total + r.n;
  end loop;
  return v_total;
end;
$$;
revoke all on function public.portal_expire_offers() from public, anon, authenticated;
grant execute on function public.portal_expire_offers() to service_role;

-- What a doer sees on the Dolancer pool page --------------------------------------------------
-- Their own live offers, plus projects a supervisor opened to the pool that match their skills,
-- still have doer share left and that they are not already on. The first seven columns are the
-- same as assign-x 0136 so existing reads keep working; the last four are new. No client price,
-- client identity or supervisor identity, as before.
create or replace view public.doer_pool with (security_barrier = true) as
  select p.id, p.category, p.status,
    pd.payout_amount_inr as doer_payout_paise,
    q.delivery_at,
    pd.offered_at as created_at,
    coalesce(p.doer_brief, q.doer_brief) as doer_brief,
    pd.id as offer_id,
    pd.offer_expires_at,
    pd.scope_note,
    'offer'::text as source
  from public.project_doers pd
  join public.projects p on p.id = pd.project_id
  left join lateral (
    select quotes.delivery_at, quotes.doer_brief from public.quotes
     where quotes.project_id = p.id order by quotes.created_at desc limit 1
  ) q on true
  where pd.doer_id = (select auth.uid())
    and pd.status = 'offered'
    and pd.offer_expires_at > now()
    and (auth.jwt() ->> 'assignx_role') = 'doer'
  union all
  select p.id, p.category, p.status,
    public.doer_pool_left(p.id) as doer_payout_paise,
    q.delivery_at,
    coalesce(p.open_pool_at, p.updated_at) as created_at,
    coalesce(p.doer_brief, q.doer_brief) as doer_brief,
    null::uuid as offer_id,
    null::timestamptz as offer_expires_at,
    null::text as scope_note,
    'open_pool'::text as source
  from public.projects p
  left join lateral (
    select quotes.delivery_at, quotes.doer_brief from public.quotes
     where quotes.project_id = p.id order by quotes.created_at desc limit 1
  ) q on true
  where p.in_open_pool
    and p.status in ('paid', 'in_progress')
    and (auth.jwt() ->> 'assignx_role') = 'doer'
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.available)
    and exists (
      select 1 from public.doer_skills ds join public.skills s on s.id = ds.skill_id
       where ds.doer_id = (select auth.uid()) and s.category = p.category
    )
    and not exists (
      select 1 from public.project_doers pd
       where pd.project_id = p.id and pd.doer_id = (select auth.uid()) and pd.status in ('offered', 'accepted', 'completed')
    )
    and public.doer_pool_left(p.id) > 0
    -- Head start (assign-x 0095): higher levels see the pool first.
    and (
      public.rating_level(
        coalesce((select avg(r.score) from public.ratings r where r.ratee_id = (select auth.uid())), 0),
        (select count(*) from public.ratings r where r.ratee_id = (select auth.uid()))
      ) in ('L2', 'L3')
      or coalesce(p.open_pool_at, p.updated_at)
         <= now() - make_interval(mins => coalesce((select head_start_minutes from public.claim_pool_config where id = 1), 0))
    );

grant select on public.doer_pool to authenticated;
