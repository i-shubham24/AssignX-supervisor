-- Migration 0179: chat for clients and doers, through screening (build list step 7).
--
-- Depends on 0171, 0173, 0174 and 0177. Safe to re-run.
--
-- PRD 13.1: every project has two channels. The client channel holds the client, the
-- Coordinator (QQD before payment, then the supervisor) and each Expert once assigned. The
-- internal channel holds the supervisor and every assigned doer, and is never shown to the
-- client. PRD 13.5: a held message is visible only to its author (client: "being reviewed",
-- doer: blocked with the reason) and to staff; recipients see nothing at all.
--
-- Before this:
--   * thread access covered only the project's first doer, and no doer could read the client
--     channel;
--   * the realtime trigger (assign-x 0022) broadcast every new message, body included, to the
--     thread, so held messages reached recipients anyway;
--   * new-message alerts went to the first doer only, and fired for held messages too.
--
-- This adds:
--   can_read_thread            QQD before a supervisor, and every assigned doer, in the right channels
--   chat_sender                who a client or doer is in a thread, used by screen-message
--   messages_client (view)     the client's chat with PRD labels and their own held messages
--   messages_doer (view)       a doer's chats with labels and their own held or removed messages
--   broadcast_message          realtime only for visible messages, and again when a held one is approved
--   notify_message_posted      alerts for visible messages only, to every participant who should know,
--                              and a moderation alert when a message is held

-- 1. Thread access (same signature and grants as assign-x 0003) ------------------------------
create or replace function public.can_read_thread(p_project uuid, p_kind public.thread_kind)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select
    (select auth.jwt() ->> 'assignx_role') = 'admin'
    or exists (
      select 1
      from public.projects p
      where p.id = p_project
        and (
          (p_kind = 'user_supervisor' and (
              (select auth.uid()) in (p.user_id, p.supervisor_id)
              -- QQD is the Coordinator until a supervisor takes over.
              or (p.supervisor_id is null and p.qqd_id = (select auth.uid()))
          ))
          or (p_kind = 'supervisor_doer' and (select auth.uid()) in (p.supervisor_id, p.doer_id))
          -- Every assigned doer joins both channels (PRD 13.1, multi-doer).
          or exists (
            select 1 from public.project_doers pd
             where pd.project_id = p.id and pd.doer_id = (select auth.uid())
               and pd.status in ('accepted', 'completed')
          )
        )
    );
$$;

-- 2. Who is sending (for screen-message, service role) -------------------------------------
create or replace function public.chat_sender(p_thread uuid, p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_kind public.thread_kind;
  v_project public.projects;
  v_role text;
begin
  select t.kind into v_kind from public.threads t where t.id = p_thread;
  if v_kind is null then
    return jsonb_build_object('allowed', false, 'reason', 'not_found');
  end if;
  select p.* into v_project from public.projects p join public.threads t on t.project_id = p.id where t.id = p_thread;

  if v_kind = 'user_supervisor' and v_project.user_id = p_user then
    v_role := 'client';
  elsif exists (select 1 from public.project_doers pd
                 where pd.project_id = v_project.id and pd.doer_id = p_user and pd.status in ('accepted', 'completed')) then
    v_role := 'expert';
  elsif v_kind = 'supervisor_doer' and v_project.doer_id = p_user then
    v_role := 'expert';
  end if;

  if v_role is null then
    return jsonb_build_object('allowed', false, 'reason', 'not_participant');
  end if;
  if v_project.status in ('approved', 'cancelled') then
    return jsonb_build_object('allowed', false, 'reason', 'read_only');
  end if;
  return jsonb_build_object(
    'allowed', true,
    'role', v_role,
    'channel', case when v_kind = 'user_supervisor' then 'client' else 'internal' end,
    'project_id', v_project.id,
    'category', v_project.category
  );
end;
$$;
revoke all on function public.chat_sender(uuid, uuid) from public, anon, authenticated;
grant execute on function public.chat_sender(uuid, uuid) to service_role;

-- 3. The client's chat ------------------------------------------------------------------------
-- PRD 13.2 labels. The client never sees a reason a message is held, only that it is pending.
create or replace view public.messages_client with (security_barrier = true) as
  select
    m.id,
    t.project_id,
    m.body,
    m.created_at,
    (m.author_id = (select auth.uid()) and m.kind <> 'system') as mine,
    case
      when m.kind = 'system' then 'system'
      when m.author_id = p.user_id then 'client'
      when pd.discipline is not null then 'expert'
      when prof.portal_segment = 'support' then 'support'
      else 'coordinator'
    end as sender,
    case
      when m.kind = 'system' or m.author_id = p.user_id then null
      when pd.discipline is not null then public.discipline_label(pd.discipline) || ' Expert'
      when prof.portal_segment = 'support' then 'Support'
      else 'Coordinator'
    end as sender_label,
    (m.state = 'held') as pending
  from public.messages m
  join public.threads t on t.id = m.thread_id and t.kind = 'user_supervisor'
  join public.projects p on p.id = t.project_id
  left join public.profiles prof on prof.id = m.author_id
  left join lateral (
    select x.discipline from public.project_doers x
     where x.project_id = p.id and x.doer_id = m.author_id
     order by x.created_at desc limit 1
  ) pd on true
  where p.user_id = (select auth.uid())
    and (select auth.jwt() ->> 'assignx_role') = 'user'
    and (m.state in ('delivered', 'approved') or (m.author_id = (select auth.uid()) and m.state = 'held'));
revoke all on public.messages_client from anon;
grant select on public.messages_client to authenticated;

-- 4. A doer's chats -----------------------------------------------------------------------------
-- The supervisor shows as "Supervisor" in the doer chat and "Coordinator" in the client chat;
-- other doers as discipline plus code (PRD 6.x multi-doer); the client as "Client". A doer
-- sees the reason on their own held or removed message (PRD 13.5).
create or replace view public.messages_doer with (security_barrier = true) as
  select
    m.id,
    t.project_id,
    m.thread_id,
    case when t.kind = 'user_supervisor' then 'client' else 'internal' end as channel,
    m.author_id,
    m.body,
    m.created_at,
    (m.author_id = (select auth.uid()) and m.kind <> 'system') as mine,
    case
      when m.kind = 'system' then null
      when m.author_id = (select auth.uid()) then null
      when m.author_id = p.user_id then 'Client'
      when pd.discipline is not null then public.discipline_label(pd.discipline) || ' expert ' || pd.doer_code
      when prof.portal_segment = 'support' then 'Support'
      when t.kind = 'supervisor_doer' then 'Supervisor'
      else 'Coordinator'
    end as sender_label,
    case when m.author_id = (select auth.uid()) then m.state else 'delivered' end as state,
    case when m.author_id = (select auth.uid()) and m.state in ('held', 'removed') then m.held_reason end as held_reason
  from public.messages m
  join public.threads t on t.id = m.thread_id
  join public.projects p on p.id = t.project_id
  left join public.profiles prof on prof.id = m.author_id
  left join lateral (
    select x.discipline, x.doer_code from public.project_doers x
     where x.project_id = p.id and x.doer_id = m.author_id
     order by x.created_at desc limit 1
  ) pd on true
  where (select auth.jwt() ->> 'assignx_role') = 'doer'
    and public.can_read_thread(t.project_id, t.kind)
    and (m.state in ('delivered', 'approved')
         or (m.author_id = (select auth.uid()) and m.state in ('held', 'removed')));
revoke all on public.messages_doer from anon;
grant select on public.messages_doer to authenticated;

-- 5. Realtime: visible messages only (replaces assign-x 0022's body) --------------------------
create or replace function public.broadcast_message()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if coalesce(new.state, 'delivered') not in ('delivered', 'approved') then
    return new;
  end if;
  perform realtime.send(
    jsonb_build_object(
      'id', new.id,
      'thread_id', new.thread_id,
      'author_id', new.author_id,
      'body', new.body,
      'created_at', new.created_at
    ),
    'INSERT',
    'thread:' || new.thread_id::text,
    true
  );
  return new;
end;
$$;
revoke all on function public.broadcast_message() from public, anon, authenticated;

-- An approved held message reaches recipients only now (PRD 13.5: in original time order).
drop trigger if exists messages_broadcast_approved on public.messages;
create trigger messages_broadcast_approved
  after update of state on public.messages
  for each row when (old.state = 'held' and new.state = 'approved')
  execute function public.broadcast_message();

-- 6. Alerts: visible messages only, to everyone who should know --------------------------------
create or replace function public.notify_message_posted()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_kind public.thread_kind;
  v_project public.projects;
  v_author_is_doer boolean;
  v_doer uuid;
begin
  select t.kind into v_kind from public.threads t where t.id = new.thread_id;
  select p.* into v_project from public.projects p join public.threads t on t.project_id = p.id where t.id = new.thread_id;
  if v_project.id is null then
    return new;
  end if;

  -- Held: nobody but the moderators hears about it (15-minute moderation target).
  if new.state = 'held' then
    if v_project.supervisor_id is not null then
      perform public.enqueue_notification(v_project.supervisor_id, 'portal_message_held', 'project', v_project.id, '/moderation');
    else
      perform public.portal_notify_segment('qqd', 'portal_message_held', v_project.id, '/moderation');
    end if;
    return new;
  end if;
  if new.state not in ('delivered', 'approved') then
    return new;
  end if;
  -- A system note the client triggered themselves (for example a payment) needs no alert.
  if new.kind = 'system' and new.author_id = v_project.user_id then
    return new;
  end if;

  v_author_is_doer := exists (select 1 from public.project_doers pd
                               where pd.project_id = v_project.id and pd.doer_id = new.author_id)
                      or new.author_id = v_project.doer_id;

  if v_kind = 'user_supervisor' then
    if new.author_id = v_project.user_id then
      -- Client wrote: the Coordinator (supervisor, or QQD before one is assigned).
      if v_project.supervisor_id is not null then
        perform public.enqueue_notification(v_project.supervisor_id, 'message_posted', 'thread', new.thread_id, '/projects/' || v_project.id);
      elsif v_project.qqd_id is not null then
        perform public.enqueue_notification(v_project.qqd_id, 'message_posted', 'thread', new.thread_id, '/projects/' || v_project.id);
      end if;
    else
      perform public.enqueue_notification(v_project.user_id, 'message_posted', 'thread', new.thread_id, '/projects/' || v_project.id);
      if v_author_is_doer and v_project.supervisor_id is not null then
        perform public.enqueue_notification(v_project.supervisor_id, 'message_posted', 'thread', new.thread_id, '/projects/' || v_project.id);
      end if;
    end if;
  else
    -- Internal channel: the supervisor hears from doers; every other assigned doer hears too.
    if v_author_is_doer and v_project.supervisor_id is not null then
      perform public.enqueue_notification(v_project.supervisor_id, 'message_posted', 'thread', new.thread_id, '/projects/' || v_project.id);
    end if;
    for v_doer in
      select distinct d from (
        select pd.doer_id as d from public.project_doers pd
         where pd.project_id = v_project.id and pd.status in ('accepted', 'completed')
        union
        select v_project.doer_id
      ) x
      where d is not null and d is distinct from new.author_id
    loop
      perform public.enqueue_notification(v_doer, 'message_posted', 'thread', new.thread_id, '/work/' || v_project.id);
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function public.notify_message_posted() from public, anon, authenticated;

drop trigger if exists messages_notify_approved on public.messages;
create trigger messages_notify_approved
  after update of state on public.messages
  for each row when (old.state = 'held' and new.state = 'approved')
  execute function public.notify_message_posted();
