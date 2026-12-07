-- =====================================================================
-- CRM/Timer - Monvatti :: 0187 — Regra única de atraso (late_since) nos relatorios
-- =====================================================================
-- A 0186 criou task_instances.late_since (atraso permanente). Esta 0187 reemite
-- cada funcao de relatorio que calculava atraso inline, aplicando a regra unica:
--   aberta vencida:  status in ('a_fazer','iniciada') and (due_at < now() or late_since is not null)
--   concluida tarde: finalizada and finished_at is not null and (finished_at > due_at or late_since is not null)
--   no prazo:        finalizada and finished_at <= due_at and late_since is null   (so atrasos_*)
--   tempo de atraso: coalesce(late_since, due_at) no lugar de due_at na duracao do atraso
-- Nada mais muda (assinaturas, gates, grants, filtros de periodo preservados).
-- Reversao: supabase/migrations/reversao/0187_reversao.sql
-- =====================================================================

-- ===== 0098: contagens =====

create or replace function task_status_counts(
  p_start date,
  p_collaborator uuid default null,
  p_end date default null
) returns table(
  total bigint, a_fazer bigint, iniciada bigint,
  finalizada bigint, cancelada bigint, overdue bigint
)
  language sql
  stable
  set search_path to 'public'
as $$
  select
    count(*),
    count(*) filter (where status = 'a_fazer'),
    count(*) filter (where status = 'iniciada'),
    count(*) filter (where status = 'finalizada'),
    count(*) filter (where status = 'cancelada'),
    count(*) filter (where status in ('a_fazer', 'iniciada') and (due_at < now() or late_since is not null))
  from task_instances
  where task_in_period(due_at, status, p_start, p_end)
    and (p_collaborator is null or collaborator_id = p_collaborator);
$$;

create or replace function company_task_counts(
  p_start date,
  p_collaborator uuid default null,
  p_end date default null
) returns table(
  company_id uuid, company_name text, total bigint, done bigint,
  pending bigint, overdue bigint, due_soon bigint
)
  language sql
  stable
  set search_path to 'public'
as $$
  select ti.company_id,
         c.name,
         count(*),
         count(*) filter (where ti.status = 'finalizada'),
         count(*) filter (where ti.status not in ('finalizada', 'cancelada')),
         count(*) filter (
           where ti.status not in ('finalizada', 'cancelada')
             and (ti.due_at < now() or ti.late_since is not null)
         ),
         count(*) filter (
           where ti.status not in ('finalizada', 'cancelada')
             and ti.due_at >= now()
             and ti.due_at < now() + interval '24 hours'
         )
    from task_instances ti
    left join companies c on c.id = ti.company_id
   where task_in_period(ti.due_at, ti.status, p_start, p_end)
     and (p_collaborator is null or ti.collaborator_id = p_collaborator)
   group by ti.company_id, c.name;
$$;

create or replace function tasks_in_period(
  p_filter       text,
  p_start        date,
  p_end          date default null,
  p_collaborator uuid default null,
  p_company      uuid default null,
  p_limit        int  default 301
) returns table(
  id uuid,
  title text,
  status task_status,
  due_at timestamptz,
  task_date date,
  template_id uuid,
  total_seconds integer,
  company_id uuid,
  company_name text,
  collaborator_full_name text,
  collaborator_email text,
  collaborator_avatar_path text
)
  language sql
  stable
  set search_path to 'public'
as $$
  select ti.id, ti.title, ti.status, ti.due_at, ti.task_date, ti.template_id,
         ti.total_seconds, ti.company_id, c.name,
         p.full_name, p.email, p.avatar_path
    from task_instances ti
    left join companies c on c.id = ti.company_id
    left join profiles  p on p.id = ti.collaborator_id
   where task_in_period(ti.due_at, ti.status, p_start, p_end)
     and (p_collaborator is null or ti.collaborator_id = p_collaborator)
     and (p_company is null or ti.company_id = p_company)
     and (
       p_filter is null
       or (p_filter = 'atrasadas' and ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null))
       or (p_filter in ('a_fazer','iniciada','finalizada','cancelada') and ti.status::text = p_filter)
     )
   order by ti.due_at asc nulls last
   limit greatest(p_limit, 0);
$$;

-- ===== 0073: central da empresa =====

create or replace function company_overview(
  p_company_id uuid, p_start date, p_month_start date, p_end date default null
) returns table (
  total bigint, a_fazer bigint, iniciada bigint, finalizada bigint,
  cancelada bigint, overdue bigint,
  seconds_period bigint, seconds_month bigint, seconds_all bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    count(*) filter (
      where (p_start is null or task_date >= p_start)
        and (p_end is null or task_date <= p_end)),
    count(*) filter (where status = 'a_fazer'
      and (p_start is null or task_date >= p_start)
      and (p_end is null or task_date <= p_end)),
    count(*) filter (where status = 'iniciada'
      and (p_start is null or task_date >= p_start)
      and (p_end is null or task_date <= p_end)),
    count(*) filter (where status = 'finalizada'
      and (p_start is null or task_date >= p_start)
      and (p_end is null or task_date <= p_end)),
    count(*) filter (where status = 'cancelada'
      and (p_start is null or task_date >= p_start)
      and (p_end is null or task_date <= p_end)),
    count(*) filter (
      where status in ('a_fazer', 'iniciada')
        and (due_at < now() or late_since is not null)
        and (p_start is null or task_date >= p_start)
        and (p_end is null or task_date <= p_end)
    ),
    (select coalesce(sum(entry_seconds(te.seconds, te.started_at, te.ended_at)), 0)
       from time_entries te
       join task_instances t2 on t2.id = te.task_id
      where t2.company_id = p_company_id
        and (p_start is null or te.started_at >= (p_start::timestamp at time zone 'America/Sao_Paulo'))
        and (p_end is null or te.started_at < ((p_end + 1)::timestamp at time zone 'America/Sao_Paulo'))),
    (select coalesce(sum(entry_seconds(te.seconds, te.started_at, te.ended_at)), 0)
       from time_entries te
       join task_instances t2 on t2.id = te.task_id
      where t2.company_id = p_company_id
        and te.started_at >= (p_month_start::timestamp at time zone 'America/Sao_Paulo')),
    coalesce(sum(total_seconds), 0)
  from task_instances
  where company_id = p_company_id;
$$;

create or replace function task_group_stats(
  p_company_id uuid default null,
  p_collaborator_id uuid default null,
  p_start date default null,
  p_end date default null
)
returns table (
  template_id uuid,
  total bigint,
  finalizadas bigint,
  canceladas bigint,
  abertas bigint,
  atrasadas bigint,
  seconds bigint,
  first_date date,
  last_date date
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    ti.template_id,
    count(*)::bigint                                             as total,
    count(*) filter (where ti.status = 'finalizada')             as finalizadas,
    count(*) filter (where ti.status = 'cancelada')              as canceladas,
    count(*) filter (where ti.status in ('a_fazer', 'iniciada')) as abertas,
    count(*) filter (
      where ti.status in ('a_fazer', 'iniciada') and (ti.due_at < now() or ti.late_since is not null)
    )                                                            as atrasadas,
    coalesce(sum(ti.total_seconds), 0)::bigint                   as seconds,
    min(ti.task_date)                                            as first_date,
    max(ti.task_date)                                            as last_date
  from task_instances ti
  where ti.template_id is not null
    and (p_company_id is null or ti.company_id = p_company_id)
    and (p_collaborator_id is null or ti.collaborator_id = p_collaborator_id)
    and (p_start is null or ti.task_date >= p_start)
    and (p_end is null or ti.task_date <= p_end)
  group by ti.template_id
  having count(*) > 1;
$$;

grant execute on function company_overview(uuid, date, date, date) to authenticated;
grant execute on function task_group_stats(uuid, uuid, date, date) to authenticated;

-- ===== 0166: quadro de Atrasos (dashboard + facets) =====

create or replace function public.atrasos_dashboard(
  p_start date,
  p_end   date
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_result jsonb;
begin
  if not (select is_admin()) then
    raise exception 'atrasos_dashboard: acesso restrito a administradores.'
      using errcode = '42501';
  end if;

  with scope as (
    select
      ti.collaborator_id,
      tt.created_by,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired,
      (ti.status = 'finalizada' and ti.finished_at is not null and (ti.finished_at > ti.due_at or ti.late_since is not null)) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null)) as open_overdue_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at <= ti.due_at and ti.late_since is null) as on_time_raw
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
    where ti.due_at is not null
      and tt.standard_task_id is null
      and ti.collaborator_id <> all(public.atrasos_excluded_ids())
      and (tt.created_by is null or tt.created_by <> all(public.atrasos_excluded_ids()))
      and (p_start is null or (ti.due_at at time zone 'America/Sao_Paulo')::date >= p_start)
      and (p_end   is null or (ti.due_at at time zone 'America/Sao_Paulo')::date <= p_end)
  ),
  flagged as (
    select
      collaborator_id,
      created_by,
      is_expired,
      (not is_expired and done_late_raw)    as completed_late,
      (not is_expired and open_overdue_raw) as open_overdue,
      (not is_expired and on_time_raw)      as on_time
    from scope
  )
  select jsonb_build_object(
    'totals', (
      select jsonb_build_object(
        'completed_late', coalesce(sum(case when completed_late then 1 else 0 end), 0),
        'open_overdue',   coalesce(sum(case when open_overdue   then 1 else 0 end), 0),
        'expired',        coalesce(sum(case when is_expired     then 1 else 0 end), 0)
      )
      from flagged
    ),
    'responsibles', coalesce((
      select jsonb_agg(row_to_json(t)::jsonb order by t.late desc, t.total desc)
      from (
        select
          collaborator_id as id,
          count(*) as total,
          count(*) filter (where is_expired or completed_late or open_overdue) as late,
          round(100.0 * count(*) filter (where on_time) / nullif(count(*), 0)) as on_time_pct
        from flagged
        group by collaborator_id
        having count(*) filter (where is_expired or completed_late or open_overdue) > 0
      ) t
    ), '[]'::jsonb),
    'creators', coalesce((
      select jsonb_agg(row_to_json(t)::jsonb order by t.late desc, t.total desc)
      from (
        select
          created_by as id,
          count(*) as total,
          count(*) filter (where is_expired or completed_late or open_overdue) as late,
          round(100.0 * count(*) filter (where on_time) / nullif(count(*), 0)) as on_time_pct
        from flagged
        where created_by is not null
        group by created_by
        having count(*) filter (where is_expired or completed_late or open_overdue) > 0
      ) t
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;
revoke execute on function public.atrasos_dashboard(date, date) from public, anon;
grant  execute on function public.atrasos_dashboard(date, date) to authenticated;

create or replace function public.atrasos_facets(
  p_start            date,
  p_end              date,
  p_include_standard boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_companies jsonb;
  v_types jsonb;
  v_creators jsonb;
  v_responsibles jsonb;
begin
  if not (select is_admin()) then
    raise exception 'atrasos_facets: acesso restrito a administradores.'
      using errcode = '42501';
  end if;

  with base as (
    select
      ti.company_id, c.name as company_name,
      ti.collaborator_id, rp.full_name as responsible_name, rp.avatar_path as responsible_avatar_path,
      tt.created_by, cp.full_name as creator_name, cp.avatar_path as creator_avatar_path,
      case
        when tt.category is not null then 'cat:' || tt.category::text
        when tt.template_type = 'listagem' then 'cat:listagem'
        else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title)
      end as type_key,
      case
        when tt.category is not null then tt.category::text
        when tt.template_type = 'listagem' then 'Listagem'
        else coalesce(nullif(btrim(tt.title), ''), ti.title)
      end as type_label,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and (ti.finished_at > ti.due_at or ti.late_since is not null)) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null)) as open_overdue_raw
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
    left join companies      c  on c.id = ti.company_id
    left join profiles       rp on rp.id = ti.collaborator_id
    left join profiles       cp on cp.id = tt.created_by
    where ti.due_at is not null
      and (p_include_standard or tt.standard_task_id is null)
      and ti.collaborator_id <> all(public.atrasos_excluded_ids())
      and (tt.created_by is null or tt.created_by <> all(public.atrasos_excluded_ids()))
      and (p_start is null or (ti.due_at at time zone 'America/Sao_Paulo')::date >= p_start)
      and (p_end   is null or (ti.due_at at time zone 'America/Sao_Paulo')::date <= p_end)
  ),
  universe as (
    select * from base b
    where b.is_expired_raw or b.done_late_raw or b.open_overdue_raw
  )
  select
    coalesce((
      select jsonb_agg(jsonb_build_object('id', t.company_id, 'name', t.company_name)
                       order by t.company_name)
      from (select distinct company_id, company_name from universe where company_id is not null) t
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object('key', t.type_key, 'label', t.type_label)
                       order by (t.type_key like 'title:%'), t.type_label)
      from (select distinct type_key, type_label from universe) t
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', t.created_by, 'name', t.creator_name, 'avatar_path', t.creator_avatar_path)
                       order by t.creator_name)
      from (select distinct created_by, creator_name, creator_avatar_path from universe
            where created_by is not null and creator_name is not null) t
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', t.collaborator_id, 'name', t.responsible_name, 'avatar_path', t.responsible_avatar_path)
                       order by t.responsible_name)
      from (select distinct collaborator_id, responsible_name, responsible_avatar_path from universe
            where collaborator_id is not null and responsible_name is not null) t
    ), '[]'::jsonb)
  into v_companies, v_types, v_creators, v_responsibles;

  return jsonb_build_object(
    'companies', v_companies,
    'types', v_types,
    'creators', v_creators,
    'responsibles', v_responsibles
  );
end;
$$;
revoke execute on function public.atrasos_facets(date, date, boolean) from public, anon;
grant  execute on function public.atrasos_facets(date, date, boolean) to authenticated;

-- ===== 0184: atrasos_list / atrasos_summary / atrasos_cell_tasks / collaborator_tasks_page =====

create or replace function public.atrasos_list(p_start date, p_end date, p_include_standard boolean DEFAULT false, p_status text DEFAULT NULL::text, p_creator uuid DEFAULT NULL::uuid, p_responsible uuid DEFAULT NULL::uuid, p_company uuid DEFAULT NULL::uuid, p_type text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_order text DEFAULT 'atraso'::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, title text, company_id uuid, company_name text, type_key text, type_label text, responsible_id uuid, responsible_name text, responsible_avatar_path text, creator_id uuid, creator_name text, creator_avatar_path text, created_at timestamp with time zone, due_at timestamp with time zone, granted_seconds double precision, finished_at timestamp with time zone, delay_seconds double precision, situation text, total_count bigint)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_search text := lower(extensions.unaccent(coalesce(nullif(btrim(p_search), ''), '')));
begin
  if not (select is_admin()) then
    raise exception 'atrasos_list: acesso restrito a administradores.' using errcode = '42501';
  end if;
  return query
  with base as (
    select ti.id, ti.title, ti.company_id, c.name as company_name, c.trade_name as company_trade,
      ti.collaborator_id, rp.full_name as responsible_name, rp.avatar_path as responsible_avatar_path,
      tt.created_by, cp.full_name as creator_name, cp.avatar_path as creator_avatar_path,
      ti.created_at, ti.due_at, ti.finished_at, ti.late_since, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text
           when tt.template_type = 'listagem' then 'cat:listagem'
           else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      case when tt.category is not null then tt.category::text
           when tt.template_type = 'listagem' then 'Listagem'
           else coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_label,
      extract(epoch from (ti.due_at - case when tt.kind = 'diaria' then ti.created_at else coalesce(tt.created_at, ti.created_at) end))::double precision as granted_seconds,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and (ti.finished_at > ti.due_at or ti.late_since is not null)) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null)) as open_overdue_raw,
      (select min(ae.expired_at) from task_auto_expirations ae where ae.task_id = ti.id) as expired_at
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
    left join companies c on c.id = ti.company_id
    left join profiles rp on rp.id = ti.collaborator_id
    left join profiles cp on cp.id = tt.created_by
    where ti.due_at is not null and (p_include_standard or tt.standard_task_id is null)
      and ti.collaborator_id <> all(public.atrasos_excluded_ids())
      and (tt.created_by is null or tt.created_by <> all(public.atrasos_excluded_ids()))
      and (p_start is null or (ti.due_at at time zone 'America/Sao_Paulo')::date >= p_start)
      and (p_end   is null or (ti.due_at at time zone 'America/Sao_Paulo')::date <= p_end)
  ),
  universe as (
    select b.*,
      case when b.is_expired_raw then 'expired' when b.done_late_raw then 'completed_late'
           when b.open_overdue_raw then 'open_overdue' end as situation,
      (case when b.is_expired_raw then extract(epoch from (coalesce(b.expired_at, now()) - coalesce(b.late_since, b.due_at)))
            when b.done_late_raw then extract(epoch from (b.finished_at - coalesce(b.late_since, b.due_at)))
            when b.open_overdue_raw then extract(epoch from (now() - coalesce(b.late_since, b.due_at))) end)::double precision as delay_seconds
    from base b where b.is_expired_raw or b.done_late_raw or b.open_overdue_raw
  ),
  filtered as (
    select u.* from universe u
    where (p_company is null or u.company_id = p_company)
      and (p_type is null or u.type_key = p_type)
      and (p_creator is null or u.created_by = p_creator)
      and (p_responsible is null or u.collaborator_id = p_responsible)
      and (p_status is null or p_status = '' or u.situation = p_status)
      and (v_search = ''
        or lower(extensions.unaccent(coalesce(u.title, '')))        like '%' || v_search || '%'
        or company_search_match(u.company_name, u.company_trade, p_search)
        or lower(extensions.unaccent(public.strip_html(coalesce(u.description, ''))))  like '%' || v_search || '%'
        or lower(extensions.unaccent(coalesce(u.creator_name, '')))  like '%' || v_search || '%')
  ),
  ordered as (
    select f.*, count(*) over() as total_count from filtered f
    order by
      case when p_order = 'recentes' then f.created_at end desc nulls last,
      case when p_order = 'prazo' then f.granted_seconds end asc nulls last,
      case when p_order not in ('recentes','prazo') then f.delay_seconds end desc nulls last,
      f.id desc
    limit greatest(p_limit, 0) offset greatest(p_offset, 0)
  )
  select o.id, o.title, o.company_id, o.company_name, o.type_key, o.type_label,
    o.collaborator_id, o.responsible_name, o.responsible_avatar_path,
    o.created_by, o.creator_name, o.creator_avatar_path,
    o.created_at, o.due_at, o.granted_seconds, o.finished_at, o.delay_seconds, o.situation, o.total_count
  from ordered o
  order by
    case when p_order = 'recentes' then o.created_at end desc nulls last,
    case when p_order = 'prazo' then o.granted_seconds end asc nulls last,
    case when p_order not in ('recentes','prazo') then o.delay_seconds end desc nulls last,
    o.id desc;
end;
$function$;

create or replace function public.atrasos_summary(p_start date, p_end date, p_include_standard boolean DEFAULT false, p_status text DEFAULT NULL::text, p_creator uuid DEFAULT NULL::uuid, p_responsible uuid DEFAULT NULL::uuid, p_company uuid DEFAULT NULL::uuid, p_type text DEFAULT NULL::text, p_search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare
  v_search text := lower(extensions.unaccent(coalesce(nullif(btrim(p_search), ''), '')));
  v_result jsonb;
begin
  if not (select is_admin()) then
    raise exception 'atrasos_summary: acesso restrito a administradores.' using errcode = '42501';
  end if;
  with base as (
    select ti.id, ti.collaborator_id, tt.created_by, ti.company_id, c.name as company_name, c.trade_name as company_trade,
      ti.title, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text
           when tt.template_type = 'listagem' then 'cat:listagem'
           else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      cp.full_name as creator_name,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and (ti.finished_at > ti.due_at or ti.late_since is not null)) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null)) as open_overdue_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at <= ti.due_at and ti.late_since is null) as on_time_raw,
      extract(epoch from (ti.finished_at - coalesce(ti.late_since, ti.due_at))) as done_delay_seconds,
      extract(epoch from (ti.due_at - case when tt.kind = 'diaria' then ti.created_at else coalesce(tt.created_at, ti.created_at) end)) as granted_seconds
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
    left join companies c on c.id = ti.company_id
    left join profiles cp on cp.id = tt.created_by
    where ti.due_at is not null and (p_include_standard or tt.standard_task_id is null)
      and ti.collaborator_id <> all(public.atrasos_excluded_ids())
      and (tt.created_by is null or tt.created_by <> all(public.atrasos_excluded_ids()))
      and (p_start is null or (ti.due_at at time zone 'America/Sao_Paulo')::date >= p_start)
      and (p_end   is null or (ti.due_at at time zone 'America/Sao_Paulo')::date <= p_end)
  ),
  flagged as (
    select b.collaborator_id, b.created_by, b.is_expired_raw as is_expired,
      (not b.is_expired_raw and b.done_late_raw) as completed_late,
      (not b.is_expired_raw and b.open_overdue_raw) as open_overdue,
      (not b.is_expired_raw and b.on_time_raw) as on_time,
      b.done_delay_seconds, b.granted_seconds
    from base b
    where (p_company is null or b.company_id = p_company)
      and (p_type is null or b.type_key = p_type)
      and (p_creator is null or b.created_by = p_creator)
      and (p_responsible is null or b.collaborator_id = p_responsible)
      and (p_status is null or p_status = ''
        or (p_status = 'completed_late' and not b.is_expired_raw and b.done_late_raw)
        or (p_status = 'open_overdue'   and not b.is_expired_raw and b.open_overdue_raw)
        or (p_status = 'expired'        and b.is_expired_raw))
      and (v_search = ''
        or lower(extensions.unaccent(coalesce(b.title, '')))        like '%' || v_search || '%'
        or company_search_match(b.company_name, b.company_trade, p_search)
        or lower(extensions.unaccent(public.strip_html(coalesce(b.description, ''))))  like '%' || v_search || '%'
        or lower(extensions.unaccent(coalesce(b.creator_name, '')))  like '%' || v_search || '%')
  )
  select jsonb_build_object(
    'responsibles', coalesce((
      select jsonb_agg(row_to_json(t)::jsonb order by t.late desc, t.total desc)
      from (select collaborator_id as id, count(*) as total,
          count(*) filter (where is_expired or completed_late or open_overdue) as late,
          round(100.0 * count(*) filter (where on_time) / nullif(count(*), 0)) as on_time_pct,
          count(*) filter (where completed_late) as completed_late,
          count(*) filter (where open_overdue) as open_overdue,
          count(*) filter (where is_expired) as expired,
          coalesce(round(percentile_cont(0.5) within group (order by done_delay_seconds) filter (where completed_late)), 0) as median_delay_seconds
        from flagged group by collaborator_id
        having count(*) filter (where is_expired or completed_late or open_overdue) > 0) t
    ), '[]'::jsonb),
    'creators', coalesce((
      select jsonb_agg(row_to_json(t)::jsonb order by t.late desc, t.total desc)
      from (select created_by as id, count(*) as total,
          count(*) filter (where is_expired or completed_late or open_overdue) as late,
          round(100.0 * count(*) filter (where on_time) / nullif(count(*), 0)) as on_time_pct,
          count(*) filter (where completed_late) as completed_late,
          count(*) filter (where open_overdue) as open_overdue,
          count(*) filter (where is_expired) as expired,
          coalesce(round(percentile_cont(0.5) within group (order by done_delay_seconds) filter (where completed_late)), 0) as median_delay_seconds,
          count(*) filter (where (is_expired or completed_late or open_overdue) and granted_seconds is not null and granted_seconds < 86400) as under24_late
        from flagged where created_by is not null group by created_by
        having count(*) filter (where is_expired or completed_late or open_overdue) > 0) t
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$;

create or replace function public.atrasos_cell_tasks(p_start date, p_end date, p_dimension text, p_person uuid, p_metric text, p_include_standard boolean DEFAULT false, p_status text DEFAULT NULL::text, p_creator uuid DEFAULT NULL::uuid, p_responsible uuid DEFAULT NULL::uuid, p_company uuid DEFAULT NULL::uuid, p_type text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, title text, company_id uuid, company_name text, type_key text, type_label text, responsible_id uuid, responsible_name text, responsible_avatar_path text, creator_id uuid, creator_name text, creator_avatar_path text, created_at timestamp with time zone, due_at timestamp with time zone, granted_seconds double precision, finished_at timestamp with time zone, delay_seconds double precision, situation text, total_count bigint)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_search text := lower(extensions.unaccent(coalesce(nullif(btrim(p_search), ''), '')));
begin
  if not (select is_admin()) then
    raise exception 'atrasos_cell_tasks: acesso restrito a administradores.' using errcode = '42501';
  end if;
  return query
  with base as (
    select ti.id, ti.title, ti.company_id, c.name as company_name, c.trade_name as company_trade,
      ti.collaborator_id, rp.full_name as responsible_name, rp.avatar_path as responsible_avatar_path,
      tt.created_by, cp.full_name as creator_name, cp.avatar_path as creator_avatar_path,
      ti.created_at, ti.due_at, ti.finished_at, ti.late_since, ti.status, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text
           when tt.template_type = 'listagem' then 'cat:listagem'
           else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      case when tt.category is not null then tt.category::text
           when tt.template_type = 'listagem' then 'Listagem'
           else coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_label,
      extract(epoch from (ti.due_at - case when tt.kind = 'diaria' then ti.created_at else coalesce(tt.created_at, ti.created_at) end))::double precision as granted_seconds,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and (ti.finished_at > ti.due_at or ti.late_since is not null)) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null)) as open_overdue_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at <= ti.due_at and ti.late_since is null) as on_time_raw,
      (select min(ae.expired_at) from task_auto_expirations ae where ae.task_id = ti.id) as expired_at
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
    left join companies c on c.id = ti.company_id
    left join profiles rp on rp.id = ti.collaborator_id
    left join profiles cp on cp.id = tt.created_by
    where ti.due_at is not null and (p_include_standard or tt.standard_task_id is null)
      and ti.collaborator_id <> all(public.atrasos_excluded_ids())
      and (tt.created_by is null or tt.created_by <> all(public.atrasos_excluded_ids()))
      and (p_start is null or (ti.due_at at time zone 'America/Sao_Paulo')::date >= p_start)
      and (p_end   is null or (ti.due_at at time zone 'America/Sao_Paulo')::date <= p_end)
      and (p_dimension <> 'creator'     or tt.created_by = p_person)
      and (p_dimension <> 'responsible' or ti.collaborator_id = p_person)
      and (p_company is null or ti.company_id = p_company)
      and (p_creator is null or tt.created_by = p_creator)
      and (p_responsible is null or ti.collaborator_id = p_responsible)
  ),
  typed as (
    select b.*,
      (p_type is null or b.type_key = p_type) as type_ok,
      (v_search = ''
        or lower(extensions.unaccent(coalesce(b.title, '')))        like '%' || v_search || '%'
        or company_search_match(b.company_name, b.company_trade, p_search)
        or lower(extensions.unaccent(public.strip_html(coalesce(b.description, ''))))  like '%' || v_search || '%'
        or lower(extensions.unaccent(coalesce(b.creator_name, '')))  like '%' || v_search || '%') as search_ok
    from base b
  ),
  flagged as (
    select t.*, t.is_expired_raw as is_expired,
      (not t.is_expired_raw and t.done_late_raw) as completed_late,
      (not t.is_expired_raw and t.open_overdue_raw) as open_overdue,
      case when t.is_expired_raw then 'expired' when t.done_late_raw then 'completed_late'
           when t.open_overdue_raw then 'open_overdue' when t.on_time_raw then 'on_time'
           else 'pending' end as situation,
      (case when t.is_expired_raw then extract(epoch from (coalesce(t.expired_at, now()) - coalesce(t.late_since, t.due_at)))
            when t.done_late_raw then extract(epoch from (t.finished_at - coalesce(t.late_since, t.due_at)))
            when t.open_overdue_raw then extract(epoch from (now() - coalesce(t.late_since, t.due_at))) end)::double precision as delay_seconds
    from typed t
    where t.type_ok and t.search_ok
      and (p_status is null or p_status = ''
        or (p_status = 'completed_late' and not t.is_expired_raw and t.done_late_raw)
        or (p_status = 'open_overdue'   and not t.is_expired_raw and t.open_overdue_raw)
        or (p_status = 'expired'        and t.is_expired_raw))
  ),
  metric as (
    select f.* from flagged f
    where case p_metric
        when 'total' then true
        when 'completed_late' then f.completed_late
        when 'open_overdue' then f.open_overdue
        when 'expired' then f.is_expired
        when 'under24' then (f.is_expired or f.completed_late or f.open_overdue) and f.granted_seconds is not null and f.granted_seconds < 86400
        else true end
  ),
  ordered as (
    select m.*, count(*) over() as total_count from metric m
    order by m.delay_seconds desc nulls last, m.id desc
    limit greatest(p_limit, 0) offset greatest(p_offset, 0)
  )
  select o.id, o.title, o.company_id, o.company_name, o.type_key, o.type_label,
    o.collaborator_id, o.responsible_name, o.responsible_avatar_path,
    o.created_by, o.creator_name, o.creator_avatar_path,
    o.created_at, o.due_at, o.granted_seconds, o.finished_at, o.delay_seconds, o.situation, o.total_count
  from ordered o order by o.delay_seconds desc nulls last, o.id desc;
end;
$function$;

create or replace function public.collaborator_tasks_page(p_collaborator uuid, p_start date, p_end date, p_status text DEFAULT NULL::text, p_company uuid DEFAULT NULL::uuid, p_type text DEFAULT NULL::text, p_creator uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_order text DEFAULT 'recentes'::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, title text, status task_status, due_at timestamp with time zone, task_date date, finished_at timestamp with time zone, total_seconds integer, company_id uuid, company_name text, type_key text, type_label text, only_by_work boolean, created_by uuid, creator_name text, creator_avatar_path text, from_standard boolean, system_generated boolean, has_origin boolean, adjustment_count integer, adjustments jsonb, total_count bigint)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare
  v_search text := lower(extensions.unaccent(coalesce(nullif(btrim(p_search), ''), '')));
  v_from timestamptz := case when p_start is null then null else (p_start::timestamp at time zone 'America/Sao_Paulo') end;
  v_to   timestamptz := case when p_end is null then null else ((p_end + 1)::timestamp at time zone 'America/Sao_Paulo') end;
begin
  if not (select is_admin()) then
    raise exception 'collaborator_tasks_page: acesso restrito a administradores.' using errcode = '42501';
  end if;
  return query
  with rows as (
    select
      ti.id, ti.title, ti.status, ti.due_at, ti.task_date, ti.finished_at, ti.late_since,
      ti.total_seconds, ti.company_id, c.name as company_name, c.trade_name as company_trade, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text
           when tt.template_type = 'listagem' then 'cat:listagem'
           else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      case when tt.category is not null then tt.category::text
           when tt.template_type = 'listagem' then 'Listagem'
           else coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_label,
      not task_in_period(ti.due_at, ti.status, p_start, p_end) as only_by_work,
      tt.created_by as created_by,
      nullif(btrim(p2.full_name), '') as creator_name,
      p2.avatar_path as creator_avatar_path,
      (tt.standard_task_id is not null) as from_standard,
      (tt.created_at is not null and ti.created_at is not null
         and ti.created_at - tt.created_at > interval '5 minutes') as system_generated,
      (tt.id is not null) as has_origin
    from task_instances ti
    left join companies      c  on c.id  = ti.company_id
    left join task_templates tt on tt.id = ti.template_id
    left join profiles       p2 on p2.id = tt.created_by
    where ti.collaborator_id = p_collaborator
      and (task_in_period(ti.due_at, ti.status, p_start, p_end)
        or exists (select 1 from time_entries te where te.task_id = ti.id
          and (v_from is null or te.started_at >= v_from) and (v_to is null or te.started_at < v_to)))
  ),
  filtered as (
    select r.* from rows r
    where (p_company is null or r.company_id = p_company)
      and (p_type is null or r.type_key = p_type)
      and (p_creator is null or r.created_by = p_creator)
      and (p_status is null or p_status = ''
        or (p_status in ('atrasada','atrasadas') and r.status in ('a_fazer','iniciada') and (r.due_at < now() or r.late_since is not null))
        or (p_status in ('a_fazer','iniciada','finalizada','cancelada') and r.status::text = p_status))
      and (v_search = ''
        or lower(extensions.unaccent(coalesce(r.title,''))) like '%' || v_search || '%'
        or company_search_match(r.company_name, r.company_trade, p_search)
        or lower(extensions.unaccent(public.strip_html(coalesce(r.description,'')))) like '%' || v_search || '%'
        or lower(extensions.unaccent(coalesce(r.creator_name,''))) like '%' || v_search || '%')
  ),
  ordered as (
    select f.*, count(*) over() as total_count from filtered f
    order by case when p_order = 'antigas' then f.due_at end asc nulls last,
      case when p_order = 'proximo' then abs(extract(epoch from (f.due_at - now()))) end asc nulls last,
      case when p_order not in ('antigas','proximo') then f.due_at end desc nulls last, f.id desc
    limit greatest(p_limit, 0) offset greatest(p_offset, 0)
  )
  select
    o.id, o.title, o.status, o.due_at, o.task_date, o.finished_at,
    o.total_seconds, o.company_id, o.company_name, o.type_key, o.type_label, o.only_by_work,
    o.created_by, o.creator_name, o.creator_avatar_path, o.from_standard, o.system_generated, o.has_origin,
    coalesce(adj.cnt, 0), coalesce(adj.items, '[]'::jsonb), o.total_count
  from ordered o
  left join lateral (
    select count(*)::int as cnt,
      jsonb_agg(jsonb_build_object('oldSeconds', ta.old_seconds, 'newSeconds', ta.new_seconds,
        'reason', ta.reason, 'at', ta.created_at, 'by', coalesce(pr.full_name, pr.email, 'admin'))
        order by ta.created_at desc) as items
    from time_adjustments ta left join profiles pr on pr.id = ta.adjusted_by
    where ta.task_id = o.id
  ) adj on true
  order by case when p_order = 'antigas' then o.due_at end asc nulls last,
    case when p_order = 'proximo' then abs(extract(epoch from (o.due_at - now()))) end asc nulls last,
    case when p_order not in ('antigas','proximo') then o.due_at end desc nulls last, o.id desc;
end;
$function$;

-- ===== 0163: detalhe do colaborador =====

create or replace function public.collaborator_pending_tasks(
  p_collaborator uuid,
  p_start        date,
  p_end          date
)
returns table(
  id uuid,
  title text,
  status task_status,
  due_at timestamptz,
  company_name text,
  overdue boolean
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not (select is_admin()) then
    raise exception 'collaborator_pending_tasks: acesso restrito a administradores.'
      using errcode = '42501';
  end if;

  return query
  select
    ti.id, ti.title, ti.status, ti.due_at,
    c.name as company_name,
    (ti.late_since is not null or (ti.due_at is not null and ti.due_at < now())) as overdue
  from task_instances ti
  left join companies c on c.id = ti.company_id
  where ti.collaborator_id = p_collaborator
    and ti.status in ('a_fazer', 'iniciada')
    and task_in_period(ti.due_at, ti.status, p_start, p_end)
  order by
    (ti.late_since is not null or (ti.due_at is not null and ti.due_at < now())) desc,
    ti.due_at asc nulls last,
    ti.id;
end;
$$;
revoke execute on function public.collaborator_pending_tasks(uuid, date, date) from public, anon;
grant  execute on function public.collaborator_pending_tasks(uuid, date, date) to authenticated;

-- ===== 0156: capacidade da equipe (team_capacity.act_overdue) =====
-- Reemite team_capacity inteira com o fold em act_overdue. Resto idêntico.

create or replace function team_capacity(p_start date default null, p_end date default null)
returns table(
  person_id uuid, person_name text, avatar_path text,
  carteira_active integer, carteira_by_group jsonb, carteira_exclusive integer,
  carteira_shared integer, carteira_alerta integer, carteira_stalled integer,
  meeting_seconds bigint, is_executor boolean, act_seconds bigint,
  act_seconds_pontual bigint, act_seconds_diaria bigint, act_pontual_done integer,
  act_overdue integer, act_companies integer, act_has_activity boolean,
  colab_active integer, colab_by_group jsonb, has_colab_carteira boolean,
  colab_out_of_portfolio integer
)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_excluded text[] := capacity_excluded_groups();
  v_start_ts timestamptz := case when p_start is null then null
                                 else p_start::timestamp at time zone 'America/Sao_Paulo' end;
  v_end_ts   timestamptz := case when p_end is null then null
                                 else p_end::timestamp at time zone 'America/Sao_Paulo' end;
  v_red_day  date := followup_last_closed_business_day();
  v_today_ts timestamptz := ((now() at time zone 'America/Sao_Paulo')::date::timestamp
                             at time zone 'America/Sao_Paulo');
begin
  if not is_admin() then
    raise exception 'team_capacity: acesso restrito a administradores' using errcode = '42501';
  end if;

  return query
  with
  people as (
    select consultant_id as id from company_consultants
    union
    select collaborator_id from task_instances where collaborator_id is not null
    union
    select collaborator_id from company_collaborators
  ),
  executors as (
    select distinct collaborator_id as id from task_instances where collaborator_id is not null
  ),
  carteira as (
    select cc.consultant_id as person, cc.company_id,
           coalesce(g.name, 'Sem grupo') as gname,
           coalesce(g.position, 2147483647) as gpos,
           (c.group_id is null or g.name is null or not (g.name = any(v_excluded))) as is_active
      from company_consultants cc
      join companies c on c.id = cc.company_id
      left join company_groups g on g.id = c.group_id
  ),
  active_carteira as ( select person, company_id from carteira where is_active ),
  company_consultant_count as (
    select company_id, count(*) as n from company_consultants group by company_id
  ),
  red_last as (
    select fds.company_id
      from followup_daily_scores fds
      join companies c on c.id = fds.company_id
     where fds.d = v_red_day and fds.color = 'vermelho'
       and exists (select 1 from company_collaborators cc where cc.company_id = fds.company_id)
       and not exists (
         select 1 from digisac_messages dm
          where dm.contact_id = c.whatsapp_contact_id
            and dm.is_from_me and not dm.is_from_bot and not dm.is_comment
            and dm.sent_at >= v_today_ts
       )
  ),
  by_group as (
    select person,
           jsonb_agg(jsonb_build_object('name', gname, 'count', n) order by gpos, gname) as list
      from ( select person, gname, gpos, count(*) as n from carteira group by person, gname, gpos ) q
     group by person
  ),
  cart as (
    select ac.person, count(*) as active,
           count(*) filter (where ccc.n = 1) as exclusive,
           count(*) filter (where ccc.n > 1) as shared,
           count(*) filter (where al.company_id is not null) as alerta,
           count(*) filter (where rl.company_id is not null) as stalled
      from active_carteira ac
      join company_consultant_count ccc on ccc.company_id = ac.company_id
      left join red_last rl on rl.company_id = ac.company_id
      left join lateral (
        select 1 as company_id from company_effective_labels cl
          join labels l on l.id = cl.label_id
         where cl.company_id = ac.company_id and lower(l.name) = 'alerta' limit 1
      ) al on true
     group by ac.person
  ),
  meet as (
    select mtp.user_id as person, sum(eff.secs)::bigint as secs
      from meeting_timer_people mtp
      join (
        select t.id as timer_id,
               coalesce(t.manual_seconds::bigint,
                 coalesce((select sum(extract(epoch from (coalesce(s.ended_at, now()) - s.started_at)))::bigint
                             from meeting_timer_segments s where s.timer_id = t.id), 0)) as secs,
               (select min(s.started_at) from meeting_timer_segments s where s.timer_id = t.id) as first_start
          from meeting_timers t
      ) eff on eff.timer_id = mtp.timer_id
     where (v_start_ts is null or eff.first_start >= v_start_ts)
       and (v_end_ts   is null or eff.first_start <  v_end_ts)
     group by mtp.user_id
  ),
  colab_carteira as (
    select cc.collaborator_id as person,
           coalesce(g.name, 'Sem grupo') as gname,
           coalesce(g.position, 2147483647) as gpos,
           (c.group_id is null or g.name is null or not (g.name = any(v_excluded))) as is_active
      from company_collaborators cc
      join companies c on c.id = cc.company_id
      left join company_groups g on g.id = c.group_id
  ),
  colab_by_group as (
    select person,
           jsonb_agg(jsonb_build_object('name', gname, 'count', n) order by gpos, gname) as list
      from ( select person, gname, gpos, count(*) as n from colab_carteira group by person, gname, gpos ) q
     group by person
  ),
  colab_active as (
    select person, count(*) filter (where is_active) as active from colab_carteira group by person
  ),
  colab_outside as (
    select ti.collaborator_id as person, count(distinct ti.company_id) as n
      from task_instances ti
     where ti.collaborator_id is not null and ti.company_id is not null
       and ti.status in ('a_fazer', 'iniciada')
       and not exists (
         select 1 from company_collaborators cc
          where cc.company_id = ti.company_id and cc.collaborator_id = ti.collaborator_id
       )
     group by ti.collaborator_id
  ),
  act_time as (
    select te.collaborator_id as person,
           sum(entry_seconds(te.seconds, te.started_at, te.ended_at))::bigint as secs,
           (sum(entry_seconds(te.seconds, te.started_at, te.ended_at))
             filter (where tt.kind = 'diaria'))::bigint as secs_diaria,
           (sum(entry_seconds(te.seconds, te.started_at, te.ended_at))
             filter (where tt.kind is distinct from 'diaria'))::bigint as secs_pontual
      from time_entries te
      join task_instances t on t.id = te.task_id
      left join task_templates tt on tt.id = t.template_id
     where (v_start_ts is null or te.started_at >= v_start_ts)
       and (v_end_ts   is null or te.started_at <  v_end_ts)
     group by te.collaborator_id
  ),
  act_done as (
    select ti.collaborator_id as person, count(*) as done
      from task_instances ti
      join task_templates tt on tt.id = ti.template_id
     where ti.status = 'finalizada' and tt.kind = 'unica' and ti.finished_at is not null
       and (v_start_ts is null or ti.finished_at >= v_start_ts)
       and (v_end_ts   is null or ti.finished_at <  v_end_ts)
     group by ti.collaborator_id
  ),
  act_company_pairs as (
    select te.collaborator_id as person, t.company_id
      from time_entries te join task_instances t on t.id = te.task_id
     where (v_start_ts is null or te.started_at >= v_start_ts)
       and (v_end_ts   is null or te.started_at <  v_end_ts)
    union
    select ti.collaborator_id, ti.company_id
      from task_instances ti join task_templates tt on tt.id = ti.template_id
     where ti.status = 'finalizada' and tt.kind = 'unica' and ti.finished_at is not null
       and (v_start_ts is null or ti.finished_at >= v_start_ts)
       and (v_end_ts   is null or ti.finished_at <  v_end_ts)
  ),
  act_companies as (
    select person, count(distinct company_id) as companies
      from act_company_pairs where company_id is not null group by person
  ),
  act_overdue as (
    select ti.collaborator_id as person, count(*) as n
      from task_instances ti
     where ti.status in ('a_fazer', 'iniciada') and (ti.due_at < now() or ti.late_since is not null)
       and (p_start is null or ti.task_date >= p_start)
       and (p_end   is null or ti.task_date <  p_end)
     group by ti.collaborator_id
  )
  select
    pe.id, dp.name, dp.avatar_path,
    coalesce(cart.active, 0)::integer,
    coalesce(bg.list, '[]'::jsonb),
    coalesce(cart.exclusive, 0)::integer,
    coalesce(cart.shared, 0)::integer,
    coalesce(cart.alerta, 0)::integer,
    coalesce(cart.stalled, 0)::integer,
    coalesce(ms.secs, 0)::bigint,
    (ex.id is not null) as is_executor,
    coalesce(at.secs, 0)::bigint,
    coalesce(at.secs_pontual, 0)::bigint,
    coalesce(at.secs_diaria, 0)::bigint,
    coalesce(ad.done, 0)::integer,
    coalesce(ao.n, 0)::integer,
    coalesce(acp.companies, 0)::integer,
    (at.person is not null or ad.person is not null or ao.person is not null) as act_has_activity,
    coalesce(ca.active, 0)::integer,
    coalesce(cbg.list, '[]'::jsonb),
    (cbg.person is not null) as has_colab_carteira,
    coalesce(oop.n, 0)::integer
  from people pe
  left join lateral ( select d.name, d.avatar_path from display_profiles(array[pe.id]::uuid[]) d ) dp on true
  left join executors ex on ex.id = pe.id
  left join cart on cart.person = pe.id
  left join meet ms on ms.person = pe.id
  left join by_group bg on bg.person = pe.id
  left join colab_active ca on ca.person = pe.id
  left join colab_by_group cbg on cbg.person = pe.id
  left join colab_outside oop on oop.person = pe.id
  left join act_time at on at.person = pe.id
  left join act_done ad on ad.person = pe.id
  left join act_companies acp on acp.person = pe.id
  left join act_overdue ao on ao.person = pe.id;
end;
$$;
revoke execute on function team_capacity(date, date) from public, anon;
grant  execute on function team_capacity(date, date) to authenticated;

-- ===== 0094: drill-down de tarefas da capacidade (scope 'atrasadas') =====

create or replace function team_capacity_task_drilldown(
  p_person uuid,
  p_scope  text,
  p_start  date default null,
  p_end    date default null
)
returns table (
  task_id      uuid,
  title        text,
  company_name text,
  status       task_status,
  ref_at       timestamptz,
  seconds      bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_start_ts timestamptz := case when p_start is null then null
                                 else p_start::timestamp at time zone 'America/Sao_Paulo' end;
  v_end_ts   timestamptz := case when p_end is null then null
                                 else p_end::timestamp at time zone 'America/Sao_Paulo' end;
begin
  if not is_admin() then
    raise exception 'team_capacity_task_drilldown: acesso restrito a administradores'
      using errcode = '42501';
  end if;

  return query
  select ti.id,
         coalesce(ti.title, tt.title, '(sem título)'),
         coalesce(c.name, '(sem empresa)'),
         ti.status,
         ti.finished_at,
         null::bigint
    from task_instances ti
    join task_templates tt on tt.id = ti.template_id
    left join companies c on c.id = ti.company_id
   where p_scope = 'pontuais'
     and ti.collaborator_id = p_person
     and ti.status = 'finalizada'
     and tt.kind = 'unica'
     and ti.finished_at is not null
     and (v_start_ts is null or ti.finished_at >= v_start_ts)
     and (v_end_ts   is null or ti.finished_at <  v_end_ts)

  union all
  select ti.id,
         coalesce(ti.title, tt.title, '(sem título)'),
         coalesce(c.name, '(sem empresa)'),
         ti.status,
         ti.due_at,
         null::bigint
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
    left join companies c on c.id = ti.company_id
   where p_scope = 'atrasadas'
     and ti.collaborator_id = p_person
     and ti.status in ('a_fazer', 'iniciada')
     and (ti.due_at < now() or ti.late_since is not null)
     and (p_start is null or ti.task_date >= p_start)
     and (p_end   is null or ti.task_date <  p_end)

  union all
  select ti.id,
         coalesce(ti.title, tt.title, '(sem título)'),
         coalesce(c.name, '(sem empresa)'),
         ti.status,
         max(te.started_at),
         sum(entry_seconds(te.seconds, te.started_at, te.ended_at))::bigint
    from time_entries te
    join task_instances ti on ti.id = te.task_id
    left join task_templates tt on tt.id = ti.template_id
    left join companies c on c.id = ti.company_id
   where p_scope = 'horas'
     and te.collaborator_id = p_person
     and (v_start_ts is null or te.started_at >= v_start_ts)
     and (v_end_ts   is null or te.started_at <  v_end_ts)
   group by ti.id, ti.title, tt.title, c.name, ti.status

  order by 6 desc nulls last, 5 desc nulls last, 2;
end;
$$;
revoke execute on function team_capacity_task_drilldown(uuid, text, date, date) from public, anon;
grant  execute on function team_capacity_task_drilldown(uuid, text, date, date) to authenticated;
