-- Migration 0176: the PRD's eight project categories.
--
-- Depends on assign-x 0162 (latest create_project). Safe to re-run.
--
-- The PRD (3.3) and the redesigned client app have eight categories. The backend had seven:
-- it lacked "AI Agents & Automations" and "Marketing" (and has Cyber Security, which the
-- portal now shows too). This adds the two codes:
--
--   ai_automation   AI Agents & Automations
--   marketing       Marketing
--
-- Existing codes are unchanged, so nothing already stored moves. The portal keeps its own
-- short names and portal-api translates (supabase/functions/_shared/categories.ts).
--
-- 1. create_project accepts the two new codes. The body is assign-x 0162's, unchanged apart
--    from the list (suspension, deletion, re-consent checks and the first message all stay).
--    Signature and grants are unchanged.
-- 2. A version 1 price sheet for each, with the same defaults as assign-x 0030, so the older
--    submit_quote path also works for them. The portal's quote path does not need one.

create or replace function public.create_project(
  p_category text,
  p_brief text,
  p_requested_deadline timestamptz default null,
  p_requested_urgency_tier_id uuid default null
)
  returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_id uuid;
  v_thread uuid;
begin
  if (auth.jwt() ->> 'assignx_role') is distinct from 'user' then
    raise exception 'only a user may create a project';
  end if;
  if public.is_suspended((select auth.uid())) then
    raise exception 'account is suspended';
  end if;
  if public.is_pending_deletion((select auth.uid())) then
    raise exception 'account pending deletion';
  end if;
  -- Binding re-consent gate: a newer Terms/Privacy version published since the user last accepted
  -- must be accepted before starting new work (L32).
  if public.needs_reconsent() then
    raise exception 'you must accept the updated terms before starting a new project';
  end if;
  if btrim(coalesce(p_category, '')) not in (
    'writing_content', 'creative_media', 'design', 'it_software',
    'ai_automation', 'marketing',
    'cyber_security', 'research_business', 'other'
  ) then
    raise exception 'invalid category';
  end if;
  if p_brief is null or btrim(p_brief) = '' then
    raise exception 'brief is required';
  end if;
  if p_requested_deadline is not null and p_requested_deadline <= now() then
    raise exception 'deadline must be in the future';
  end if;
  if p_requested_urgency_tier_id is not null
     and not exists (
       select 1 from public.urgency_tiers t
       where t.id = p_requested_urgency_tier_id and t.active
     ) then
    raise exception 'invalid urgency tier';
  end if;

  insert into public.projects (
    user_id, category, status, brief, requested_deadline, requested_urgency_tier_id
  )
    values (
      auth.uid(), btrim(p_category), 'submitted', left(btrim(p_brief), 4000),
      p_requested_deadline, p_requested_urgency_tier_id
    )
    returning id into v_id;

  select id into v_thread from public.threads
    where project_id = v_id and kind = 'user_supervisor';
  if v_thread is null then
    raise exception 'thread bootstrap failed for project %', v_id;
  end if;
  insert into public.messages (thread_id, author_id, body)
    values (v_thread, auth.uid(), left(btrim(p_brief), 4000));

  return v_id;
end;
$$;


insert into public.price_sheets (
  category, version, commission_rate_bps,
  user_price_min_paise, user_price_max_paise,
  doer_payout_min_paise, doer_payout_max_paise
)
select t.category, 1, 1500, 50000, 50000000, 20000, 40000000
from (values ('ai_automation'), ('marketing')) as t(category)
where not exists (
  select 1 from public.price_sheets p where p.category = t.category and p.version = 1
);
