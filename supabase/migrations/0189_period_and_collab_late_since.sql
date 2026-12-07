-- =====================================================================
-- CRM/Timer - Monvatti :: 0189 — late_since/finished_at nos drill-downs de lista
-- =====================================================================
-- As telas de lista que leem por RPC precisam do late_since (atraso permanente,
-- 0186) e do finished_at para marcar "Atrasada" pela regra unica no front, sem
-- nunca exibir como em dia uma tarefa que ja atrasou.
--   - tasks_in_period (0098/0187): ganha finished_at e late_since no retorno.
--   - collaborator_tasks_page (0184/0187): ganha late_since no retorno.
-- Acrescimo de colunas no fim do retorno = retrocompativel (o front antigo
-- ignora o extra). Nenhuma assinatura de parametro muda. Gates/filtros iguais.
-- Reversão: supabase/migrations/reversao/0189_reversao.sql
-- Nota: mudar o tipo de retorno de funcao table exige DROP antes do CREATE.
-- =====================================================================

drop function if exists public.tasks_in_period(text, date, date, uuid, uuid, integer);
create function tasks_in_period(
  p_filter text, p_start date, p_end date default null, p_collaborator uuid default null,
  p_company uuid default null, p_limit int default 301
) returns table(
  id uuid, title text, status task_status, due_at timestamptz, task_date date, template_id uuid,
  total_seconds integer, company_id uuid, company_name text, collaborator_full_name text,
  collaborator_email text, collaborator_avatar_path text,
  finished_at timestamptz, late_since timestamptz
) language sql stable set search_path to 'public' as $$
  select ti.id, ti.title, ti.status, ti.due_at, ti.task_date, ti.template_id,
         ti.total_seconds, ti.company_id, c.name, p.full_name, p.email, p.avatar_path,
         ti.finished_at, ti.late_since
    from task_instances ti
    left join companies c on c.id = ti.company_id
    left join profiles  p on p.id = ti.collaborator_id
   where task_in_period(ti.due_at, ti.status, p_start, p_end)
     and (p_collaborator is null or ti.collaborator_id = p_collaborator)
     and (p_company is null or ti.company_id = p_company)
     and (p_filter is null
       or (p_filter = 'atrasadas' and ti.status in ('a_fazer','iniciada') and (ti.due_at < now() or ti.late_since is not null))
       or (p_filter in ('a_fazer','iniciada','finalizada','cancelada') and ti.status::text = p_filter))
   order by ti.due_at asc nulls last
   limit greatest(p_limit, 0);
$$;

drop function if exists public.collaborator_tasks_page(uuid, date, date, text, uuid, text, uuid, text, text, integer, integer);
create function public.collaborator_tasks_page(p_collaborator uuid, p_start date, p_end date, p_status text DEFAULT NULL::text, p_company uuid DEFAULT NULL::uuid, p_type text DEFAULT NULL::text, p_creator uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_order text DEFAULT 'recentes'::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, title text, status task_status, due_at timestamp with time zone, task_date date, finished_at timestamp with time zone, total_seconds integer, company_id uuid, company_name text, type_key text, type_label text, only_by_work boolean, created_by uuid, creator_name text, creator_avatar_path text, from_standard boolean, system_generated boolean, has_origin boolean, adjustment_count integer, adjustments jsonb, total_count bigint, late_since timestamp with time zone)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare
  v_search text := lower(extensions.unaccent(coalesce(nullif(btrim(p_search), ''), '')));
  v_from timestamptz := case when p_start is null then null else (p_start::timestamp at time zone 'America/Sao_Paulo') end;
  v_to   timestamptz := case when p_end is null then null else ((p_end + 1)::timestamp at time zone 'America/Sao_Paulo') end;
begin
  if not (select is_admin()) then raise exception 'collaborator_tasks_page: acesso restrito a administradores.' using errcode = '42501'; end if;
  return query
  with rows as (
    select ti.id, ti.title, ti.status, ti.due_at, ti.task_date, ti.finished_at, ti.late_since,
      ti.total_seconds, ti.company_id, c.name as company_name, c.trade_name as company_trade, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text when tt.template_type = 'listagem' then 'cat:listagem' else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      case when tt.category is not null then tt.category::text when tt.template_type = 'listagem' then 'Listagem' else coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_label,
      not task_in_period(ti.due_at, ti.status, p_start, p_end) as only_by_work,
      tt.created_by as created_by,
      nullif(btrim(p2.full_name), '') as creator_name,
      p2.avatar_path as creator_avatar_path,
      (tt.standard_task_id is not null) as from_standard,
      (tt.created_at is not null and ti.created_at is not null and ti.created_at - tt.created_at > interval '5 minutes') as system_generated,
      (tt.id is not null) as has_origin
    from task_instances ti
    left join companies      c  on c.id  = ti.company_id
    left join task_templates tt on tt.id = ti.template_id
    left join profiles       p2 on p2.id = tt.created_by
    where ti.collaborator_id = p_collaborator
      and (task_in_period(ti.due_at, ti.status, p_start, p_end)
        or exists (select 1 from time_entries te where te.task_id = ti.id and (v_from is null or te.started_at >= v_from) and (v_to is null or te.started_at < v_to)))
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
  select o.id, o.title, o.status, o.due_at, o.task_date, o.finished_at,
    o.total_seconds, o.company_id, o.company_name, o.type_key, o.type_label, o.only_by_work,
    o.created_by, o.creator_name, o.creator_avatar_path, o.from_standard, o.system_generated, o.has_origin,
    coalesce(adj.cnt, 0), coalesce(adj.items, '[]'::jsonb), o.total_count, o.late_since
  from ordered o
  left join lateral (
    select count(*)::int as cnt,
      jsonb_agg(jsonb_build_object('oldSeconds', ta.old_seconds, 'newSeconds', ta.new_seconds, 'reason', ta.reason, 'at', ta.created_at, 'by', coalesce(pr.full_name, pr.email, 'admin')) order by ta.created_at desc) as items
    from time_adjustments ta left join profiles pr on pr.id = ta.adjusted_by
    where ta.task_id = o.id
  ) adj on true
  order by case when p_order = 'antigas' then o.due_at end asc nulls last,
    case when p_order = 'proximo' then abs(extract(epoch from (o.due_at - now()))) end asc nulls last,
    case when p_order not in ('antigas','proximo') then o.due_at end desc nulls last, o.id desc;
end;
$function$;
revoke execute on function public.collaborator_tasks_page(uuid, date, date, text, uuid, text, uuid, text, text, integer, integer) from public, anon;
grant  execute on function public.collaborator_tasks_page(uuid, date, date, text, uuid, text, uuid, text, text, integer, integer) to authenticated, service_role;
