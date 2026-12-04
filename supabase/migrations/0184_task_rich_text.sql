-- =====================================================================
-- CRM/Timer - Monvatti :: 0184 — Fotos e arquivos nas tarefas (rich text)
-- =====================================================================
-- A descrição da tarefa (molde e ocorrência) e o resumo de finalização passam
-- a aceitar o MESMO editor rich text das Atualizações: HTML sanitizado no app
-- (DOMPurify) + anexos num bucket PRIVADO "task-files" (URL assinada), caminho
-- {company_id}/{uuid}/{arquivo}. Conteúdo antigo em texto puro NÃO é migrado —
-- o app o exibe como sempre exibiu.
--
-- O que esta migração faz:
--   1) Colunas jsonb de anexos: task_templates.description_attachments,
--      task_instances.description_attachments e completion_attachments.
--   2) user_reaches_company ganha o ramo do cargo cs (ele lê tudo desde a
--      0183, mas o alcance de empresa não tinha o ramo — pendência daquele
--      levantamento). Em seguida, bucket privado task-files + policies:
--      ler/enviar quem alcança a empresa (user_reaches_company, agora
--      cobrindo cs); apagar só quem enviou (owner) ou admin.
--   3) strip_html(): tira as tags para a BUSCA não casar com "<strong>" etc.
--      Reemite atrasos_list/summary/cell_tasks e collaborator_tasks_page com a
--      busca por descrição passando pelo strip_html (resto intacto).
--   4) timer_finish / timer_finish_listing: ganham p_note_plain (texto plano
--      para o activity_log — o feed segue em texto) e p_attachments (anexos do
--      resumo). DROP+CREATE com defaults: chamadas antigas continuam válidas.
--   5) Reemite os geradores/propagadores de instância copiando também
--      description_attachments do molde (sync_template_instances,
--      generate_daily_tasks, handle_unique_template, generate_template_today,
--      generate_template_today_edit). Nada mais muda nessas funções.
-- Reversão: supabase/migrations/reversao/0184_reversao.sql
-- =====================================================================

-- -----------------------------------------------------------------------
-- 1) Colunas de anexos (metadados jsonb; arquivos no Storage)
-- -----------------------------------------------------------------------

alter table task_templates
  add column if not exists description_attachments jsonb not null default '[]'::jsonb;
alter table task_instances
  add column if not exists description_attachments jsonb not null default '[]'::jsonb;
alter table task_instances
  add column if not exists completion_attachments jsonb not null default '[]'::jsonb;

-- -----------------------------------------------------------------------
-- 2) user_reaches_company: ramo do cargo cs + bucket privado task-files
-- -----------------------------------------------------------------------

-- Base 0119, mudança ÚNICA: o cargo cs alcança todas as empresas (ele lê tudo
-- desde a 0183; o ramo tinha ficado de fora). Os demais ramos seguem idênticos.
create or replace function user_reaches_company(p_user uuid, p_company uuid)
returns boolean
language sql
stable security definer
set search_path = public
as $$
  select p_company is not null and exists (
    select 1 from profiles pr
     where pr.id = p_user and (
       pr.role = 'admin'::user_role
       or pr.role = 'cs'::user_role
       or (pr.role in ('admin'::user_role, 'consultor'::user_role)
           and exists (select 1 from company_consultants cc
                        where cc.company_id = p_company and cc.consultant_id = p_user))
       or (pr.role in ('admin'::user_role, 'consultor'::user_role, 'colaborador'::user_role)
           and exists (select 1 from task_instances ti
                        where ti.company_id = p_company and ti.collaborator_id = p_user))
       or (pr.role = 'gestor_trafego'::user_role
           and exists (select 1 from company_contracted_channels ccc
                        where ccc.company_id = p_company and ccc.channel = 'trafego'))
       or (pr.role = 'desenvolvedor'::user_role and dev_on_board(p_company))
     )
  );
$$;

insert into storage.buckets (id, name, public)
values ('task-files', 'task-files', false)
on conflict (id) do nothing;

-- O caminho é sempre {company_id}/{uuid}/{arquivo}; o primeiro segmento tem de
-- ser um uuid (o regex barra nomes fora do padrão antes do cast). Leitura e
-- upload: quem ALCANÇA a empresa via user_reaches_company (admin, consultor
-- dela, colaborador com tarefa nela, gestor/dev conforme quadro e cs — ramo
-- acima).
create policy task_files_select on storage.objects
  for select using (
    bucket_id = 'task-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and user_reaches_company((select auth.uid()), ((storage.foldername(name))[1])::uuid)
  );

create policy task_files_insert on storage.objects
  for insert with check (
    bucket_id = 'task-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and user_reaches_company((select auth.uid()), ((storage.foldername(name))[1])::uuid)
  );

-- Apagar: só quem enviou (owner_id) ou admin — vale para o descarte de uploads
-- cancelados (quem subiu apaga o próprio arquivo) e para a faxina do admin.
create policy task_files_delete on storage.objects
  for delete using (
    bucket_id = 'task-files'
    and (owner_id = (select auth.uid()::text) or (select is_admin()))
  );

-- -----------------------------------------------------------------------
-- 3) strip_html + busca por descrição sem tags
-- -----------------------------------------------------------------------

-- Tira tags e entidades comuns de um HTML de editor, para BUSCA. Texto puro
-- (conteúdo antigo) passa direto. Imutável de propósito (só string).
create or replace function public.strip_html(t text)
returns text
language sql immutable parallel safe
as $$
  select case
    when t is null then null
    when t !~ '^\s*<' then t
    else replace(replace(replace(replace(replace(replace(
           regexp_replace(
             regexp_replace(t, '<br\s*/?>', ' ', 'gi'),
             '<[^>]*>', ' ', 'g'),
           '&nbsp;', ' '), '&amp;', '&'), '&lt;', '<'), '&gt;', '>'),
           '&quot;', '"'), '&#39;', '''')
  end;
$$;
revoke all on function public.strip_html(text) from public, anon;
grant execute on function public.strip_html(text) to authenticated, service_role;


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
      ti.created_at, ti.due_at, ti.finished_at, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text
           when tt.template_type = 'listagem' then 'cat:listagem'
           else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      case when tt.category is not null then tt.category::text
           when tt.template_type = 'listagem' then 'Listagem'
           else coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_label,
      extract(epoch from (ti.due_at - case when tt.kind = 'diaria' then ti.created_at else coalesce(tt.created_at, ti.created_at) end))::double precision as granted_seconds,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at > ti.due_at) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and ti.due_at < now()) as open_overdue_raw,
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
      (case when b.is_expired_raw then extract(epoch from (coalesce(b.expired_at, now()) - b.due_at))
            when b.done_late_raw then extract(epoch from (b.finished_at - b.due_at))
            when b.open_overdue_raw then extract(epoch from (now() - b.due_at)) end)::double precision as delay_seconds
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
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at > ti.due_at) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and ti.due_at < now()) as open_overdue_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at <= ti.due_at) as on_time_raw,
      extract(epoch from (ti.finished_at - ti.due_at)) as done_delay_seconds,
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
      ti.created_at, ti.due_at, ti.finished_at, ti.status, ti.description,
      case when tt.category is not null then 'cat:' || tt.category::text
           when tt.template_type = 'listagem' then 'cat:listagem'
           else 'title:' || coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_key,
      case when tt.category is not null then tt.category::text
           when tt.template_type = 'listagem' then 'Listagem'
           else coalesce(nullif(btrim(tt.title), ''), ti.title) end as type_label,
      extract(epoch from (ti.due_at - case when tt.kind = 'diaria' then ti.created_at else coalesce(tt.created_at, ti.created_at) end))::double precision as granted_seconds,
      exists (select 1 from task_auto_expirations ae where ae.task_id = ti.id) as is_expired_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at > ti.due_at) as done_late_raw,
      (ti.status in ('a_fazer','iniciada') and ti.due_at < now()) as open_overdue_raw,
      (ti.status = 'finalizada' and ti.finished_at is not null and ti.finished_at <= ti.due_at) as on_time_raw,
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
      (case when t.is_expired_raw then extract(epoch from (coalesce(t.expired_at, now()) - t.due_at))
            when t.done_late_raw then extract(epoch from (t.finished_at - t.due_at))
            when t.open_overdue_raw then extract(epoch from (now() - t.due_at)) end)::double precision as delay_seconds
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
      ti.id, ti.title, ti.status, ti.due_at, ti.task_date, ti.finished_at,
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
        or (p_status in ('atrasada','atrasadas') and r.status in ('a_fazer','iniciada') and r.due_at < now())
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


-- -----------------------------------------------------------------------
-- 4) timer_finish / timer_finish_listing com texto plano + anexos
-- -----------------------------------------------------------------------

-- DROP para não criar OVERLOAD ambíguo no PostgREST; os novos parâmetros têm
-- default, então a chamada antiga (sem eles) continua resolvendo.
drop function if exists public.timer_finish(uuid, text, boolean);

create or replace function timer_finish(
  p_task uuid, p_note text, p_send boolean,
  p_note_plain text default null,
  p_attachments jsonb default '[]'::jsonb
)
returns integer
language plpgsql
as $$
declare
  v_collab uuid := auth.uid();
  v_total integer;
  v_company uuid;
begin
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'resumo obrigatorio';
  end if;

  update time_entries
    set ended_at = now(),
        seconds = greatest(0, floor(extract(epoch from (now() - started_at)))::int)
    where task_id = p_task and collaborator_id = v_collab and ended_at is null;

  select coalesce(sum(seconds), 0) into v_total from time_entries
    where task_id = p_task and collaborator_id = v_collab and seconds is not null;

  update task_instances
    set status = 'finalizada',
        total_seconds = v_total,
        completion_note = p_note,
        completion_attachments = coalesce(p_attachments, '[]'::jsonb),
        finished_at = now(),
        note_sent_whatsapp = p_send
    where id = p_task and collaborator_id = v_collab
    returning company_id into v_company;

  if v_company is null then
    raise exception 'tarefa nao encontrada';
  end if;

  -- O feed/histórico guarda o TEXTO PLANO do resumo (p_note agora pode ser
  -- HTML); chamadas antigas sem p_note_plain mantêm o comportamento de sempre.
  insert into activity_log
    (company_id, task_id, collaborator_id, message, seconds_spent, sent_whatsapp)
  values
    (v_company, p_task, v_collab,
     coalesce(nullif(btrim(p_note_plain), ''), p_note), v_total, p_send);

  return v_total;
end;
$$;

revoke execute on function timer_finish(uuid, text, boolean, text, jsonb) from public, anon;
grant execute on function timer_finish(uuid, text, boolean, text, jsonb) to authenticated, service_role;

drop function if exists public.timer_finish_listing(uuid, text, boolean, jsonb);

create or replace function timer_finish_listing(
  p_task uuid, p_note text, p_send boolean, p_results jsonb,
  p_note_plain text default null,
  p_attachments jsonb default '[]'::jsonb
)
returns integer
language plpgsql
as $$
declare
  v_collab  uuid := auth.uid();
  v_total   integer;
  v_company uuid;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_plain   text := nullif(btrim(coalesce(p_note_plain, '')), '');
begin
  update time_entries
    set ended_at = now(),
        seconds = greatest(0, floor(extract(epoch from (now() - started_at)))::int)
    where task_id = p_task and collaborator_id = v_collab and ended_at is null;

  select coalesce(sum(seconds), 0) into v_total from time_entries
    where task_id = p_task and collaborator_id = v_collab and seconds is not null;

  update task_instances
    set status = 'finalizada',
        total_seconds = v_total,
        completion_note = v_note,
        completion_attachments = coalesce(p_attachments, '[]'::jsonb),
        finished_at = now(),
        note_sent_whatsapp = (p_send and v_note is not null)
    where id = p_task and collaborator_id = v_collab
    returning company_id into v_company;

  if v_company is null then
    raise exception 'tarefa nao encontrada';
  end if;

  -- Substitui os resultados desta tarefa pelos informados, num único comando.
  delete from listing_results where task_id = p_task;
  insert into listing_results (task_id, brand_id, marketplace, link, not_done_reason)
  select p_task,
         (x->>'brand_id')::uuid,
         (x->>'marketplace')::listing_marketplace,
         nullif(btrim(coalesce(x->>'link', '')), ''),
         nullif(btrim(coalesce(x->>'reason', '')), '')
  from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) as x;

  -- Resumo em texto é opcional: só vira histórico/WhatsApp se preenchido. O
  -- feed guarda o TEXTO PLANO (v_note pode ser HTML); chamadas antigas sem
  -- p_note_plain mantêm o comportamento de sempre.
  if v_note is not null then
    insert into activity_log
      (company_id, task_id, collaborator_id, message, seconds_spent, sent_whatsapp)
    values
      (v_company, p_task, v_collab, coalesce(v_plain, v_note), v_total, p_send);
  end if;

  return v_total;
end;
$$;

revoke execute on function timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb) from public, anon;
grant execute on function timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb) to authenticated, service_role;

-- -----------------------------------------------------------------------
-- 5) Geração/propagação de instâncias copia description_attachments
-- -----------------------------------------------------------------------

create or replace function sync_template_instances(p_template uuid)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  tmpl record;
  updated_count integer := 0;
begin
  select * into tmpl from task_templates where id = p_template;
  if not found then
    return 0;
  end if;

  if not (is_admin() or tmpl.company_id in (select my_consultant_companies())) then
    raise exception 'not authorized';
  end if;

  perform set_config('app.suppress_resp_event', 'on', true);
  perform set_config('app.suppress_prazo_event', 'on', true);

  update task_instances ti
  set collaborator_id = tmpl.collaborator_id,
      company_id      = tmpl.company_id,
      title           = tmpl.title,
      description     = tmpl.description,
      description_attachments = tmpl.description_attachments,
      instructions    = tmpl.instructions,
      task_date       = case when tmpl.kind = 'unica' then tmpl.start_date else ti.task_date end,
      due_at          = (
        ((case when tmpl.kind = 'unica' then tmpl.start_date else ti.task_date end)::text
          || ' ' || coalesce(tmpl.due_time, '23:59')::text)::timestamp
          at time zone 'America/Sao_Paulo'
      )
  where ti.template_id = p_template
    and ti.status in ('a_fazer', 'iniciada');

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;


create or replace function generate_daily_tasks(
  target_date date default current_date,
  p_force boolean default false
)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  tmpl record;
  created_count integer := 0;
  dow smallint := extract(dow from target_date);
  due timestamptz;
begin
  -- Feriado nacional: ignora a geração (sábado/domingo NÃO bloqueiam aqui).
  if is_national_holiday(target_date) and not p_force then
    raise notice 'Feriado nacional: geração ignorada para %', target_date;
    return 0;
  end if;

  for tmpl in
    select * from task_templates
    where active = true
      and paused_by_group = false
      and kind = 'diaria'
      and start_date <= target_date
      and (end_date is null or end_date >= target_date)
      and dow = any(weekdays)
  loop
    due := (
      (target_date::text || ' ' || coalesce(tmpl.due_time, '23:59')::text)::timestamp
        at time zone 'America/Sao_Paulo'
    );

    insert into task_instances (
      template_id, company_id, collaborator_id, title, description, description_attachments,
      instructions, due_at, task_date
    )
    values (
      tmpl.id, tmpl.company_id, tmpl.collaborator_id, tmpl.title,
      tmpl.description, tmpl.description_attachments, tmpl.instructions, due, target_date
    )
    on conflict (template_id, task_date) do nothing;

    if found then
      created_count := created_count + 1;
    end if;
  end loop;

  return created_count;
end;
$$;


create or replace function handle_unique_template()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  due timestamptz;
begin
  if new.kind = 'unica' then
    due := (
      (new.start_date::text || ' ' || coalesce(new.due_time, '23:59')::text)::timestamp
        at time zone 'America/Sao_Paulo'
    );
    insert into task_instances (
      template_id, company_id, collaborator_id, title, description, description_attachments,
      instructions, due_at, task_date
    )
    values (
      new.id, new.company_id, new.collaborator_id, new.title,
      new.description, new.description_attachments, new.instructions, due, new.start_date
    )
    on conflict (template_id, task_date) do nothing;
  end if;
  return new;
end;
$$;


create or replace function public.generate_template_today(p_template uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  tmpl        record;
  brt_now     timestamp := timezone('America/Sao_Paulo', now());
  today       date       := (timezone('America/Sao_Paulo', now()))::date;
  dow         smallint   := extract(dow from (timezone('America/Sao_Paulo', now()))::date);
  due         timestamptz;
  inserted    integer := 0;
begin
  select * into tmpl
    from task_templates
   where id = p_template
     and active = true
     and paused_by_group = false           -- grupo PARADO não gera
     and kind = 'diaria';
  if not found then
    return false;
  end if;

  if not (dow = any(tmpl.weekdays)) then
    return false;
  end if;

  if tmpl.start_date > today
     or (tmpl.end_date is not null and tmpl.end_date < today) then
    return false;
  end if;

  if brt_now::time > coalesce(tmpl.due_time, time '23:59:59') then
    return false;
  end if;

  due := (
    (today::text || ' ' || coalesce(tmpl.due_time, '23:59')::text)::timestamp
      at time zone 'America/Sao_Paulo'
  );

  insert into task_instances (
    template_id, company_id, collaborator_id, title, description, description_attachments,
    instructions, due_at, task_date
  )
  values (
    tmpl.id, tmpl.company_id, tmpl.collaborator_id, tmpl.title,
    tmpl.description, tmpl.description_attachments, tmpl.instructions, due, today
  )
  on conflict (template_id, task_date) do nothing;

  get diagnostics inserted = row_count;
  return inserted > 0;
end;
$function$;


create or replace function generate_template_today_edit(p_template uuid)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  tmpl     record;
  today    date     := (timezone('America/Sao_Paulo', now()))::date;
  dow      smallint := extract(dow from (timezone('America/Sao_Paulo', now()))::date);
  due      timestamptz;
  inserted integer := 0;
begin
  select * into tmpl
    from task_templates
   where id = p_template
     and kind = 'diaria';
  if not found then
    return 'nao_aplica';
  end if;

  -- GATE (0173): mesma autorização do UPDATE da tarefa (policy tt_update). Sem
  -- isso, qualquer autenticado forçaria a ocorrência de hoje de qualquer diária.
  if not ((select is_admin()) or tmpl.company_id in (select my_consultant_companies())) then
    raise exception 'Sem permissão para gerar a ocorrência desta tarefa.' using errcode = '42501';
  end if;

  if not tmpl.active then
    return 'inativa';
  end if;

  if tmpl.paused_by_group then
    return 'pausada_grupo';
  end if;

  if not (dow = any(tmpl.weekdays)) then
    return 'nao_e_dia';
  end if;

  if tmpl.start_date > today
     or (tmpl.end_date is not null and tmpl.end_date < today) then
    return 'fora_do_periodo';
  end if;

  due := (today::text || ' ' || coalesce(tmpl.due_time, '23:59')::text)::timestamptz;

  insert into task_instances (
    template_id, company_id, collaborator_id, title, description, description_attachments,
    instructions, due_at, task_date
  )
  values (
    tmpl.id, tmpl.company_id, tmpl.collaborator_id, tmpl.title,
    tmpl.description, tmpl.description_attachments, tmpl.instructions, due, today
  )
  on conflict (template_id, task_date) do nothing;

  get diagnostics inserted = row_count;
  return case when inserted > 0 then 'gerada' else 'ja_existia' end;
end;
$function$;

