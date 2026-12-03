-- =====================================================================
-- 0183 — Cargo "Sucesso do Cliente" (cs), PASSO 2: acessos.
-- =====================================================================
-- Pré-requisito: 0182 (alter type user_role add value 'cs') já COMMITADA —
-- o Postgres não deixa usar o valor novo na mesma transação em que nasce.
--
-- O que o CS ganha (lista FECHADA; o que não está aqui continua negado):
--   LÊ, em TODAS as empresas: companies, tarefas (instâncias/moldes/tempo),
--     Atualizações (notas + respostas + áreas), Faturamento (lançamentos,
--     observações e auditoria), Histórico COMO O ADMIN (company_events todos os
--     tipos + activity_log + client_portal_audit), canais contratados,
--     etiquetas, grupos, responsáveis, pausas de contrato, listagens,
--     company_meeting_hours e perfis internos.
--   EDITA: companies (name, trade_name, cnpj, whatsapp_*, group_id — id,
--     created_by e created_at são congelados por trigger p/ não-admin),
--     Informações do cliente (company_details, SEM tocar nos canais
--     contratados), canais de venda (company_sales_channels), valores do
--     contrato, quadro CS inteiro (status/NPS/data reunião/notas CS/etiquetas
--     ALERTA-RISCO), Controle de Churn, criar reuniões e ocultar/mostrar
--     reunião ao cliente em qualquer empresa.
--   NÃO: criar/excluir empresa, trocar responsáveis, gerir grupos/etiquetas
--     (catálogo), canais contratados, Ver como cliente, exportações, escrever
--     em tarefas/Atualizações/Faturamento. is_admin() NÃO muda.
--
-- REVERSÃO: supabase/migrations/reversao/0183_reversao.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Helper: cs_can_manage() = admin OU cs (espelho de dev_can_manage).
-- ---------------------------------------------------------------------
create or replace function public.cs_can_manage()
returns boolean
language sql stable
set search_path = public
as $$
  select (select is_admin()) or (select auth_role()) = 'cs';
$$;
revoke all on function public.cs_can_manage() from public, anon;
grant execute on function public.cs_can_manage() to authenticated;

-- ---------------------------------------------------------------------
-- 2) companies: CS lê todas e pode UPDATE (colunas sensíveis congeladas
--    pelo trigger abaixo). INSERT/DELETE seguem só do admin.
-- ---------------------------------------------------------------------
alter policy companies_select on public.companies using (
  (select is_admin())
  or (id in (select my_consultant_companies()))
  or (id in (select my_collaborator_companies()))
  or (id in (select my_traffic_companies()))
  or (id in (select my_dev_companies()))
  or ((select auth_role()) = 'cs'::user_role)
);

create policy companies_cs_update on public.companies
  for update
  using ((select auth_role()) = 'cs'::user_role)
  with check ((select auth_role()) = 'cs'::user_role);

-- Congela id/created_by/created_at para QUALQUER não-admin (hoje só o CS
-- consegue UPDATE além do admin; o trigger vale para o futuro também).
create or replace function public.companies_identity_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if (select is_admin()) then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Só o administrador altera a identidade da empresa (id, criador e data de criação).'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.companies_identity_guard() from public, anon;

drop trigger if exists trg_companies_identity_guard on public.companies;
create trigger trg_companies_identity_guard
  before update on public.companies
  for each row execute function public.companies_identity_guard();

-- ---------------------------------------------------------------------
-- 3) Leituras globais do CS (policies NOVAS de SELECT — as existentes não
--    mudam; policies compõem por OR). Nada aqui dá escrita.
-- ---------------------------------------------------------------------
create policy cn_select_cs on public.company_notes
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cnr_select_cs on public.company_note_replies
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cna_select_cs on public.company_note_areas
  for select using ((select auth_role()) = 'cs'::user_role);

create policy crev_select_cs on public.company_revenues
  for select using ((select auth_role()) = 'cs'::user_role);
create policy crn_select_cs on public.company_revenue_notes
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cra_select_cs on public.company_revenue_audit
  for select using ((select auth_role()) = 'cs'::user_role);

-- Histórico igual ao admin: TODOS os tipos de evento (inclusive os 'admin':
-- valor_contrato_alterado, cs_alterado, churn_registrado, churn_editado).
create policy ce_select_cs on public.company_events
  for select using ((select auth_role()) = 'cs'::user_role);
create policy al_select_cs on public.activity_log
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cpa_select_cs on public.client_portal_audit
  for select using ((select auth_role()) = 'cs'::user_role);

-- Canais contratados: SÓ LEITURA (ccc_insert/ccc_delete continuam is_admin).
create policy ccc_select_cs on public.company_contracted_channels
  for select using ((select auth_role()) = 'cs'::user_role);

create policy cd_select_cs on public.company_details
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cl_select_cs on public.company_labels
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cg_select_cs on public.company_groups
  for select using ((select auth_role()) = 'cs'::user_role);

create policy ti_select_cs on public.task_instances
  for select using ((select auth_role()) = 'cs'::user_role);
create policy tt_select_cs on public.task_templates
  for select using ((select auth_role()) = 'cs'::user_role);
create policy te_select_cs on public.time_entries
  for select using ((select auth_role()) = 'cs'::user_role);

create policy cc_select_cs on public.company_consultants
  for select using ((select auth_role()) = 'cs'::user_role);
create policy ccol_select_cs on public.company_collaborators
  for select using ((select auth_role()) = 'cs'::user_role);
create policy cpp_select_cs on public.company_pause_periods
  for select using ((select auth_role()) = 'cs'::user_role);
-- Linha do tempo de responsáveis no Histórico (company_responsible_timeline).
create policy crp_select_cs on public.company_responsible_periods
  for select using ((select auth_role()) = 'cs'::user_role);

-- Aba "Minhas Listagens" da central (só leitura; sem policies de escrita).
create policy lb_select_cs on public.listing_brands
  for select using ((select auth_role()) = 'cs'::user_role);
create policy lr_select_cs on public.listing_results
  for select using ((select auth_role()) = 'cs'::user_role);
create policy lv_select_cs on public.listing_validations
  for select using ((select auth_role()) = 'cs'::user_role);

-- Perfis: CS enxerga os cargos internos (nomes/avatares nos quadros CS/Churn,
-- seletor de responsáveis etc.). 'pending' fica de fora.
alter policy profiles_select on public.profiles using (
  (id = (select auth.uid()))
  or (select is_admin())
  or (((select auth_role()) = 'consultor'::user_role)
      and (role = any (array['colaborador'::user_role, 'admin'::user_role])))
  or (((select auth_role()) = 'cs'::user_role)
      and (role = any (array['admin'::user_role, 'consultor'::user_role,
                             'colaborador'::user_role, 'gestor_trafego'::user_role,
                             'desenvolvedor'::user_role, 'cs'::user_role])))
);

-- ---------------------------------------------------------------------
-- 4) Escritas do CS.
-- ---------------------------------------------------------------------
-- Canais de VENDA do cliente (marketplaces do faturamento): CS edita.
alter policy csc_rw on public.company_sales_channels
  using (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
    or (company_id in (select my_collaborator_companies()))
    or ((select auth_role()) = 'cs'::user_role)
  )
  with check (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
    or (company_id in (select my_collaborator_companies()))
    or ((select auth_role()) = 'cs'::user_role)
  );

-- Etiquetas: CS APLICA/REMOVE etiquetas existentes nas empresas (tela Editar
-- empresa e cs_set_company_label). O catálogo (labels_admin_all) segue só admin.
alter policy cl_manage on public.company_labels
  using (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
    or ((select auth_role()) = 'cs'::user_role)
  )
  with check (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
    or ((select auth_role()) = 'cs'::user_role)
  );

-- Informações do cliente (company_details): CS grava (a RPC abaixo impede
-- que ele toque nos canais contratados). DELETE segue só do admin.
alter policy cd_insert on public.company_details with check ((select cs_can_manage()));
alter policy cd_update on public.company_details
  using ((select cs_can_manage()))
  with check ((select cs_can_manage()));

-- Valores do contrato: CS lê e edita (evento valor_contrato_alterado é dele).
alter policy ccv_admin_all on public.company_contract_values
  using ((select cs_can_manage()))
  with check ((select cs_can_manage()));

-- Quadro CS: status/NPS/data reunião/auditoria/notas (+ bucket de anexos).
alter policy cs_company_status_all on public.cs_company_status
  using ((select cs_can_manage())) with check ((select cs_can_manage()));
alter policy cs_person_nps_all on public.cs_person_nps
  using ((select cs_can_manage())) with check ((select cs_can_manage()));
alter policy cs_audit_select on public.cs_audit
  using ((select cs_can_manage()));
alter policy cs_notes_select on public.cs_notes
  using ((select cs_can_manage()));
alter policy cs_notes_insert on public.cs_notes
  with check ((select cs_can_manage()) and (author_id = (select auth.uid())));
alter policy cs_notes_update on public.cs_notes
  using ((select cs_can_manage())) with check ((select cs_can_manage()));
alter policy cs_notes_delete on public.cs_notes
  using ((select cs_can_manage()));
alter policy cs_note_replies_select on public.cs_note_replies
  using ((select cs_can_manage()));
alter policy cs_note_replies_insert on public.cs_note_replies
  with check ((select cs_can_manage()) and (author_id = (select auth.uid()))
              and (exists (select 1 from cs_notes n where n.id = note_id)));
alter policy cs_note_replies_update on public.cs_note_replies
  using ((select cs_can_manage()) and (author_id = (select auth.uid())))
  with check ((select cs_can_manage()) and (author_id = (select auth.uid())));
alter policy cs_note_files_admin_all on storage.objects
  using ((bucket_id = 'cs-note-files'::text) and (select cs_can_manage()))
  with check ((bucket_id = 'cs-note-files'::text) and (select cs_can_manage()));

-- Controle de Churn: leitura da foto (edição é pelas RPCs DEFINER abaixo).
alter policy company_churns_select on public.company_churns
  using ((select cs_can_manage()));

-- Chamados de suporte: CS participa como os demais cargos internos.
alter policy st_select on public.support_tickets using (
  (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role,
    'desenvolvedor'::user_role, 'cs'::user_role])
);
alter policy st_insert on public.support_tickets with check (
  (created_by = (select auth.uid()))
  and ((select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role,
    'desenvolvedor'::user_role, 'cs'::user_role]))
  and (company_id in (select companies.id from companies))
);
alter policy st_update on public.support_tickets
  using (
    (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
      'colaborador'::user_role, 'gestor_trafego'::user_role,
      'desenvolvedor'::user_role, 'cs'::user_role])
  )
  with check (
    (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
      'colaborador'::user_role, 'gestor_trafego'::user_role,
      'desenvolvedor'::user_role, 'cs'::user_role])
  );
alter policy str_select on public.support_ticket_replies using (
  (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role,
    'desenvolvedor'::user_role, 'cs'::user_role])
);
alter policy str_insert on public.support_ticket_replies with check (
  (author_id = (select auth.uid()))
  and ((select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role,
    'desenvolvedor'::user_role, 'cs'::user_role]))
);

-- Reuniões: CS cria para qualquer empresa (edição/exclusão seguem do criador).
create policy meetings_insert_cs on public.meetings
  for insert
  with check ((created_by = (select auth.uid()))
              and ((select auth_role()) = 'cs'::user_role));

-- ---------------------------------------------------------------------
-- 5) Funções: gates admin -> cs_can_manage e listas de cargos ganham 'cs'.
--    Corpos copiados da versão vigente em produção (conferida), mudando
--    SÓ o gating/mensagem indicados.
-- ---------------------------------------------------------------------

-- 5a) Cargos internos (chamados/menções) passam a incluir o cs.
create or replace function public.is_internal_user(p_user uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles where id = p_user
      and role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor', 'cs')
  );
$$;

-- 5b) Diretório de reuniões lista o cs.
create or replace function public.meeting_directory()
returns table(id uuid, full_name text, email text, avatar_path text, role text)
language sql stable security definer
set search_path = public
as $$
  select p.id, p.full_name, p.email, p.avatar_path, p.role
  from profiles p
  where p.role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor', 'cs')
  order by p.full_name;
$$;

-- 5c) Mencionáveis: chamados ganham o cs; notas do CS aceitam admin + cs.
create or replace function public.mentionable_users(p_source_type text, p_company uuid)
returns table(id uuid, full_name text, avatar_path text)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if p_source_type in ('chamado', 'chamado_resposta') then
    if not is_internal_user(auth.uid()) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor', 'cs') order by p.full_name;
  elsif p_source_type in ('atualizacao', 'atualizacao_resposta') then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role = 'admin'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type = 'atualizacao_trafego' then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role = 'admin' or p.role = 'gestor_trafego'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type = 'atualizacao_site' then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role = 'admin' or p.role = 'desenvolvedor'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type in ('cs_note', 'cs_note_reply') then
    if not cs_can_manage() then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'cs') order by p.full_name;
  end if;
end;
$$;

-- 5d) Gravação das menções: contexto CS aceita cs; marcados em nota CS podem
--     ser admin OU cs; chamados seguem is_internal_user (que já inclui cs).
create or replace function public.sync_content_mentions(p_source_type text, p_source_id uuid, p_user_ids uuid[])
returns void
language plpgsql security definer
set search_path = public
as $$
declare v_caller uuid := auth.uid(); v_company uuid; v_valid uuid[]; v_is_cs boolean := false; v_note uuid;
begin
  if p_source_type = 'atualizacao' then
    select company_id into v_company from company_notes where id = p_source_id;
    if v_company is null then return; end if;
    v_note := p_source_id;
  elsif p_source_type = 'atualizacao_resposta' then
    select n.company_id, n.id into v_company, v_note from company_note_replies r join company_notes n on n.id = r.note_id where r.id = p_source_id;
    if v_company is null then return; end if;
  elsif p_source_type = 'cs_note' then
    v_is_cs := true; select company_id into v_company from cs_notes where id = p_source_id;
    if v_company is null then return; end if;
  elsif p_source_type = 'cs_note_reply' then
    v_is_cs := true; select n.company_id into v_company from cs_note_replies r join cs_notes n on n.id = r.note_id where r.id = p_source_id;
    if v_company is null then return; end if;
  elsif p_source_type in ('chamado', 'chamado_resposta') then
    v_company := null;
  else
    raise exception 'source_type invalido: %', p_source_type;
  end if;

  if v_is_cs then
    if not cs_can_manage() then raise exception 'sem acesso ao contexto'; end if;
  elsif p_source_type in ('chamado', 'chamado_resposta') then
    if not is_internal_user(v_caller) then raise exception 'sem acesso ao contexto'; end if;
  else
    if not user_reaches_company(v_caller, v_company) then raise exception 'sem acesso ao contexto'; end if;
  end if;

  select coalesce(array_agg(distinct u), '{}'::uuid[]) into v_valid
  from unnest(coalesce(p_user_ids, '{}'::uuid[])) as u
  where case
    when v_is_cs then (select role from profiles where id = u) in ('admin', 'cs')
    when p_source_type in ('chamado', 'chamado_resposta') then is_internal_user(u)
    when board_area_for_role((select role from profiles where id = u)) is not null then
      exists (select 1 from company_note_areas a
               where a.note_id = v_note
                 and a.area = board_area_for_role((select role from profiles where id = u)))
    else user_reaches_company(u, v_company)
  end;

  delete from content_mentions where source_type = p_source_type and source_id = p_source_id and not (mentioned_user_id = any (v_valid));
  insert into content_mentions (mentioned_user_id, author_id, source_type, source_id, company_id)
  select u, v_caller, p_source_type, p_source_id, v_company from unnest(v_valid) as u
  on conflict (source_type, source_id, mentioned_user_id) do nothing;
end;
$$;

-- 5e) Ocultar/mostrar reunião ao cliente: CS em qualquer empresa.
create or replace function public.set_meeting_client_hidden(p_meeting uuid, p_hidden boolean)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_creator uuid;
begin
  if auth.uid() is null then
    raise exception 'não autenticado' using errcode = '42501';
  end if;

  select company_id, created_by into v_company, v_creator
    from meetings where id = p_meeting;
  if v_company is null then
    raise exception 'reunião inexistente';
  end if;

  if not (v_creator = auth.uid()
          or is_admin()
          or (select auth_role()) = 'cs'
          or v_company in (select my_consultant_companies())) then
    raise exception
      'apenas o criador, admin, CS ou consultor da empresa podem ocultar/mostrar ao cliente'
      using errcode = '42501';
  end if;

  update meetings
     set client_hidden = p_hidden,
         updated_at = now()
   where id = p_meeting;
end;
$$;

-- 5f) Horas em reunião da empresa: CS lê em todas.
create or replace function public.company_meeting_hours(p_company uuid, p_start date default null::date, p_end date default null::date)
returns table(user_id uuid, user_name text, avatar_path text, base_seconds bigint, open_starts jsonb, server_now timestamp with time zone)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not ((select is_admin())
          or (select auth_role()) = 'cs'
          or p_company in (select my_consultant_companies())) then
    raise exception 'company_meeting_hours: acesso restrito.' using errcode = '42501';
  end if;
  return query
  with eff as (
    select t.id as timer_id, t.company_id,
           coalesce(t.manual_seconds::bigint,
             coalesce((select sum(extract(epoch from (s.ended_at - s.started_at)))::bigint
                         from meeting_timer_segments s
                        where s.timer_id = t.id and s.ended_at is not null), 0)) as base_secs,
           (select s.started_at from meeting_timer_segments s
              where s.timer_id = t.id and s.ended_at is null order by s.started_at desc limit 1) as open_start,
           (select min(s.started_at) from meeting_timer_segments s where s.timer_id = t.id) as first_start
      from meeting_timers t
  ),
  scoped as (
    select timer_id, base_secs, open_start from eff
     where company_id = p_company
       and (p_start is null or first_start >= (p_start::timestamp at time zone 'America/Sao_Paulo'))
       and (p_end   is null or first_start <  (p_end::timestamp   at time zone 'America/Sao_Paulo'))
  )
  select mtp.user_id, pr.full_name, pr.avatar_path,
         sum(sc.base_secs)::bigint,
         coalesce(jsonb_agg(sc.open_start) filter (where sc.open_start is not null), '[]'::jsonb),
         now()
    from scoped sc
    join meeting_timer_people mtp on mtp.timer_id = sc.timer_id
    join profiles pr on pr.id = mtp.user_id
   group by mtp.user_id, pr.full_name, pr.avatar_path
   order by pr.full_name;
end;
$$;

-- 5g) Responsáveis em lote (chips): CS alcança todas as empresas.
create or replace function public.company_responsibles(p_company_ids uuid[])
returns table(company_id uuid, consultants jsonb, collaborators jsonb)
language plpgsql stable security definer
set search_path = public
as $$
begin
  return query
  with reachable as (
    select c.id
      from companies c
     where c.id = any(p_company_ids)
       and ((select is_admin())
         or (select auth_role()) = 'cs'
         or c.id in (select my_consultant_companies())
         or c.id in (select my_collaborator_companies()))
  ),
  cons as (
    select cc.company_id,
           jsonb_agg(jsonb_build_object('id', cc.consultant_id, 'name', d.name, 'avatar_path', d.avatar_path)
                     order by d.name) as list
      from company_consultants cc
      join reachable r on r.id = cc.company_id
      left join lateral (
        select dp.name, dp.avatar_path
          from display_profiles(array[cc.consultant_id]::uuid[]) dp
      ) d on true
     group by cc.company_id
  ),
  colabs as (
    select cc.company_id,
           jsonb_agg(jsonb_build_object('id', cc.collaborator_id, 'name', d.name, 'avatar_path', d.avatar_path)
                     order by d.name) as list
      from company_collaborators cc
      join reachable r on r.id = cc.company_id
      left join lateral (
        select dp.name, dp.avatar_path
          from display_profiles(array[cc.collaborator_id]::uuid[]) dp
      ) d on true
     group by cc.company_id
  )
  select r.id, coalesce(cons.list, '[]'::jsonb), coalesce(colabs.list, '[]'::jsonb)
    from reachable r
    left join cons   on cons.company_id = r.id
    left join colabs on colabs.company_id = r.id;
end;
$$;

-- 5h) Quadro CS e Churn: gates admin -> cs_can_manage (corpos intactos).
create or replace function public.cs_board()
returns table(id uuid, name text, group_id uuid, started_on text, monthly_value text, project_value text, installments integer, months_total integer, period_days integer, nps_status text, meeting_on text, responsibles jsonb, cs_note_count integer, effective_end text, paused_days integer, pause_no_date boolean)
language plpgsql
set search_path = public
as $$
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente acessam o quadro de Sucesso do Cliente.'
      using errcode = 'insufficient_privilege';
  end if;
  return query
  with resp as (
    select company_id, consultant_id as user_id, true as is_cons, false as is_colab from company_consultants
    union all
    select company_id, collaborator_id as user_id, false, true from company_collaborators
  ),
  resp_roles as (
    select r.company_id, r.user_id, bool_or(r.is_cons) as is_cons, bool_or(r.is_colab) as is_colab
    from resp r group by r.company_id, r.user_id
  ),
  resp_json as (
    select rr.company_id,
      jsonb_agg(
        jsonb_build_object('id', p.id, 'name', coalesce(nullif(p.full_name, ''), p.email),
          'role', case when rr.is_cons and rr.is_colab then 'ambos' when rr.is_cons then 'consultor' else 'colaborador' end,
          'status', pn.status)
        order by (case when rr.is_cons then 0 else 1 end), coalesce(nullif(p.full_name, ''), p.email)
      ) as items
    from resp_roles rr join profiles p on p.id = rr.user_id
    left join cs_person_nps pn on pn.company_id = rr.company_id and pn.user_id = rr.user_id
    group by rr.company_id
  ),
  notes as (select company_id, count(*)::int as n from cs_notes group by company_id)
  select c.id, c.name, c.group_id,
    to_char(d.started_on, 'YYYY-MM-DD'),
    case when v.project_value is not null and v.installments is not null and v.installments <> 0 then round(v.project_value / v.installments, 2)::text else null end,
    v.project_value::text, v.installments,
    cd.months_total, cd.period_days,
    s.nps_status::text, to_char(s.meeting_on, 'YYYY-MM-DD'),
    coalesce(rj.items, '[]'::jsonb), coalesce(csn.n, 0),
    to_char(public.effective_contract_end(c.id), 'YYYY-MM-DD'),
    public.paused_days(c.id, (now() at time zone 'America/Sao_Paulo')::date),
    exists (select 1 from company_pause_periods pp
             where pp.company_id = c.id and pp.ended_on is null and pp.started_on is null)
  from companies c
  left join company_details d on d.company_id = c.id
  left join lateral contract_duration(d.started_on, d.ends_on) cd on true
  left join company_contract_values v on v.company_id = c.id
  left join cs_company_status s on s.company_id = c.id
  left join resp_json rj on rj.company_id = c.id
  left join notes csn on csn.company_id = c.id
  order by c.name;
end;
$$;

create or replace function public.cs_set_company_nps(p_company_id uuid, p_status cs_nps_status)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente alteram o NPS.' using errcode = 'insufficient_privilege';
  end if;
  insert into cs_company_status (company_id, nps_status, updated_at, updated_by)
  values (p_company_id, p_status, now(), auth.uid())
  on conflict (company_id) do update
    set nps_status = excluded.nps_status, updated_at = now(), updated_by = auth.uid();
end;
$$;

create or replace function public.cs_set_meeting_on(p_company_id uuid, p_date date)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente alteram a data da reunião.' using errcode = 'insufficient_privilege';
  end if;
  insert into cs_company_status (company_id, meeting_on, updated_at, updated_by)
  values (p_company_id, p_date, now(), auth.uid())
  on conflict (company_id) do update
    set meeting_on = excluded.meeting_on, updated_at = now(), updated_by = auth.uid();
end;
$$;

create or replace function public.cs_set_person_nps(p_company_id uuid, p_user_id uuid, p_status cs_nps_status)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente alteram o NPS.' using errcode = 'insufficient_privilege';
  end if;
  if p_status is null then
    delete from cs_person_nps where company_id = p_company_id and user_id = p_user_id;
    return;
  end if;
  if not exists (
    select 1 from company_consultants where company_id = p_company_id and consultant_id = p_user_id
    union all
    select 1 from company_collaborators where company_id = p_company_id and collaborator_id = p_user_id
  ) then
    raise exception 'Só é possível avaliar quem é consultor ou colaborador atual da empresa.'
      using errcode = 'check_violation';
  end if;
  insert into cs_person_nps (company_id, user_id, status, updated_at, updated_by)
  values (p_company_id, p_user_id, p_status, now(), auth.uid())
  on conflict (company_id, user_id) do update
    set status = excluded.status, updated_at = now(), updated_by = auth.uid();
end;
$$;

create or replace function public.cs_set_contract_values(p_company_id uuid, p_installments integer, p_total text, p_monthly text)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_project numeric(14,2);
  v_monthly numeric(14,2);
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente alteram os valores do contrato.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_installments is null and p_total is null and p_monthly is null then
    delete from company_contract_values where company_id = p_company_id;
    return;
  end if;
  if p_installments is null or p_installments <= 0 then
    raise exception 'Informe o número de parcelas (inteiro maior que zero).'
      using errcode = 'check_violation';
  end if;
  if (p_total is not null) = (p_monthly is not null) then
    raise exception 'Informe exatamente um valor: o total do projeto OU o valor mensal.'
      using errcode = 'check_violation';
  end if;
  if p_total is not null then
    if btrim(p_total) !~ '^\d+(\.\d{1,2})?$' then
      raise exception 'Valor total inválido.' using errcode = 'check_violation';
    end if;
    v_project := btrim(p_total)::numeric(14,2);
  else
    if btrim(p_monthly) !~ '^\d+(\.\d{1,2})?$' then
      raise exception 'Valor mensal inválido.' using errcode = 'check_violation';
    end if;
    v_monthly := btrim(p_monthly)::numeric(14,2);
    v_project := (v_monthly * p_installments)::numeric(14,2);
  end if;
  if v_project < 0 then
    raise exception 'O valor não pode ser negativo.' using errcode = 'check_violation';
  end if;
  insert into company_contract_values (company_id, project_value, installments)
  values (p_company_id, v_project, p_installments)
  on conflict (company_id) do update
    set project_value = excluded.project_value, installments = excluded.installments;
end;
$$;

create or replace function public.cs_set_company_label(p_company_id uuid, p_label_id uuid, p_on boolean)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_name   text;
  v_exists boolean;
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente alteram etiquetas no quadro de Sucesso do Cliente.'
      using errcode = 'insufficient_privilege';
  end if;

  select l.name into v_name
    from labels l
   where l.id = p_label_id
     and l.derived_kind is null
     and upper(l.name) in ('ALERTA', 'RISCO');
  if v_name is null then
    raise exception 'So as etiquetas ALERTA e RISCO podem ser alteradas por aqui.'
      using errcode = 'check_violation';
  end if;

  select exists(
    select 1 from company_labels
     where company_id = p_company_id and label_id = p_label_id
  ) into v_exists;

  if p_on and not v_exists then
    insert into company_labels (company_id, label_id)
    values (p_company_id, p_label_id)
    on conflict (company_id, label_id) do nothing;
    insert into cs_audit (company_id, field, old_value, new_value, changed_by)
    values (p_company_id, 'etiqueta', null, v_name, auth.uid());
  elsif (not p_on) and v_exists then
    delete from company_labels
     where company_id = p_company_id and label_id = p_label_id;
    insert into cs_audit (company_id, field, old_value, new_value, changed_by)
    values (p_company_id, 'etiqueta', v_name, null, auth.uid());
  end if;
end;
$$;

create or replace function public.churn_board(p_start date default null::date, p_end date default null::date)
returns table(id uuid, company_id uuid, company_name text, churn_type text, churned_on text, reason text, seller_name text, consultants jsonb, mrr text, months_contracted integer, months_stayed integer, paused_days integer, lost_revenue text, cs_note_count integer)
language plpgsql
set search_path = public
as $$
begin
  if not (select cs_can_manage()) then raise exception 'Apenas administradores e Sucesso do Cliente acessam o Controle de Churn.' using errcode = 'insufficient_privilege'; end if;
  return query
  select r.id, r.company_id, r.company_name, r.churn_type, to_char(r.churned_on, 'YYYY-MM-DD'), r.reason::text, r.seller_name, r.consultants, r.mrr::text, r.months_contracted, r.months_stayed, r.paused_days, r.lost::text, coalesce(n.cnt, 0)
  from churn_rows(p_start, p_end) r
  left join (select cs.company_id as cid, count(*)::int as cnt from cs_notes cs group by cs.company_id) n on n.cid = r.company_id
  order by r.churned_on desc nulls last, r.company_name;
end;
$$;

create or replace function public.churn_summary(p_start date default null::date, p_end date default null::date)
returns table(total integer, cancelados integer, finalizados integer, mrr_total text, mrr_cancelados text, mrr_finalizados text, lost_revenue_total text, reasons jsonb, n_sem_mrr integer, n_sem_periodo integer, n_motivo_nao_informado integer, n_sem_data integer)
language plpgsql
set search_path = public
as $$
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente acessam o Controle de Churn.'
      using errcode = 'insufficient_privilege';
  end if;

  return query
  with r as (select * from churn_rows(p_start, p_end))
  select
    count(*)::int,
    count(*) filter (where churn_type = 'cancelado')::int,
    count(*) filter (where churn_type = 'finalizado')::int,
    coalesce(sum(mrr), 0)::numeric(14,2)::text,
    coalesce(sum(mrr) filter (where churn_type = 'cancelado'), 0)::numeric(14,2)::text,
    coalesce(sum(mrr) filter (where churn_type = 'finalizado'), 0)::numeric(14,2)::text,
    coalesce(sum(lost), 0)::numeric(14,2)::text,
    coalesce(
      (select jsonb_object_agg(reason::text, c)
         from (select reason, count(*)::int as c from r group by reason) q),
      '{}'::jsonb),
    count(*) filter (where mrr is null)::int,
    count(*) filter (where months_contracted is null)::int,
    count(*) filter (where reason = 'nao_informado')::int,
    count(*) filter (where churned_on is null)::int
  from r;
end;
$$;

create or replace function public.churn_set_date(p_id uuid, p_date date)
returns void
language plpgsql security definer
set search_path = public
as $$
declare v_n integer;
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente editam o Controle de Churn.'
      using errcode = 'insufficient_privilege';
  end if;
  update company_churns
     set churned_on = p_date, updated_at = now(), updated_by = auth.uid()
   where id = p_id and reverted_at is null;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    if exists (select 1 from company_churns where id = p_id) then
      raise exception 'Registro de churn já revertido.' using errcode = 'P0001';
    else
      raise exception 'Registro de churn não encontrado.' using errcode = 'P0001';
    end if;
  end if;
end;
$$;

create or replace function public.churn_set_seller(p_id uuid, p_text text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_clean text;
  v_n     integer;
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente editam o Controle de Churn.'
      using errcode = 'insufficient_privilege';
  end if;
  v_clean := nullif(btrim(coalesce(p_text, '')), '');
  if v_clean is not null and length(v_clean) > 200 then
    raise exception 'O nome do vendedor deve ter no máximo 200 caracteres.'
      using errcode = 'check_violation';
  end if;
  update company_churns
     set seller_name = v_clean, updated_at = now(), updated_by = auth.uid()
   where id = p_id and reverted_at is null;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    if exists (select 1 from company_churns where id = p_id) then
      raise exception 'Registro de churn já revertido.' using errcode = 'P0001';
    else
      raise exception 'Registro de churn não encontrado.' using errcode = 'P0001';
    end if;
  end if;
end;
$$;

create or replace function public.churn_set_mrr(p_id uuid, p_text text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_clean text;
  v_mrr   numeric(14,2);
  v_n     integer;
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente editam o Controle de Churn.'
      using errcode = 'insufficient_privilege';
  end if;
  v_clean := nullif(btrim(coalesce(p_text, '')), '');
  if v_clean is null then
    v_mrr := null;
  elsif v_clean !~ '^\d+(\.\d{1,2})?$' then
    raise exception 'Valor de MRR inválido.' using errcode = 'check_violation';
  else
    v_mrr := v_clean::numeric(14,2);
  end if;
  update company_churns
     set mrr = v_mrr, updated_at = now(), updated_by = auth.uid()
   where id = p_id and reverted_at is null;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    if exists (select 1 from company_churns where id = p_id) then
      raise exception 'Registro de churn já revertido.' using errcode = 'P0001';
    else
      raise exception 'Registro de churn não encontrado.' using errcode = 'P0001';
    end if;
  end if;
end;
$$;

create or replace function public.churn_set_reason(p_id uuid, p_reason churn_reason)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_type     text;
  v_reverted boolean;
  v_n        integer;
begin
  if not (select cs_can_manage()) then
    raise exception 'Apenas administradores e Sucesso do Cliente editam o Controle de Churn.'
      using errcode = 'insufficient_privilege';
  end if;

  select churn_type, (reverted_at is not null)
    into v_type, v_reverted
    from company_churns where id = p_id;
  if v_type is null then
    raise exception 'Registro de churn não encontrado.' using errcode = 'P0001';
  end if;
  if v_reverted then
    raise exception 'Registro de churn já revertido.' using errcode = 'P0001';
  end if;
  if v_type = 'finalizado' then
    raise exception 'Projetos finalizados têm o motivo travado.'
      using errcode = 'check_violation';
  end if;

  update company_churns
     set reason = p_reason, updated_at = now(), updated_by = auth.uid()
   where id = p_id and reverted_at is null;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'Registro de churn já revertido.' using errcode = 'P0001';
  end if;
end;
$$;

-- 5i) Informações do cliente: não-admin NÃO toca nos canais contratados.
--     p_channels null (ou igual ao gravado) = salva o resto; diferente = recusa.
--     Para o ADMIN, p_channels null agora significa "não mexer nos canais"
--     (o front sempre envia a lista completa, então nada muda na prática).
create or replace function public.company_details_save(p_company uuid, p_project_model text, p_started_on date, p_ends_on date, p_cadence text, p_system_used text, p_main_pain text, p_about text, p_channels text[], p_closer_name text)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_model   project_model    := nullif(btrim(coalesce(p_project_model, '')), '')::project_model;
  v_cadence contract_cadence := nullif(btrim(coalesce(p_cadence, '')), '')::contract_cadence;
  v_system  text := nullif(btrim(coalesce(p_system_used, '')), '');
  v_pain    text := nullif(btrim(coalesce(p_main_pain, '')), '');
  v_about   text := nullif(btrim(coalesce(p_about, '')), '');
  v_closer  text := nullif(btrim(coalesce(p_closer_name, '')), '');
  v_is_admin boolean := (select is_admin());
begin
  if not v_is_admin and p_channels is not null then
    if exists (
      select channel::text from company_contracted_channels where company_id = p_company
      except
      select distinct c from unnest(p_channels) as c
    ) or exists (
      select distinct c from unnest(p_channels) as c
      except
      select channel::text from company_contracted_channels where company_id = p_company
    ) then
      raise exception 'Só o administrador altera os canais contratados.'
        using errcode = '42501';
    end if;
  end if;

  insert into company_details
    (company_id, project_model, started_on, ends_on, cadence,
     system_used, main_pain, about, closer_name)
  values
    (p_company, v_model, p_started_on, p_ends_on, v_cadence,
     v_system, v_pain, v_about, v_closer)
  on conflict (company_id) do update set
    project_model = excluded.project_model,
    started_on    = excluded.started_on,
    ends_on       = excluded.ends_on,
    cadence       = excluded.cadence,
    system_used   = excluded.system_used,
    main_pain     = excluded.main_pain,
    about         = excluded.about,
    closer_name   = excluded.closer_name;

  if v_is_admin and p_channels is not null then
    delete from company_contracted_channels
     where company_id = p_company
       and channel <> all (
         select c::contracted_service
           from unnest(p_channels) as c
       );

    insert into company_contracted_channels (company_id, channel)
    select p_company, c::contracted_service
      from unnest(p_channels) as c
    on conflict (company_id, channel) do nothing;
  end if;
end;
$$;

-- A sobrecarga antiga de 9 args (mantida de propósito na 0144) ganha a MESMA
-- guarda, para nenhum caminho antigo contornar a regra dos canais.
create or replace function public.company_details_save(p_company uuid, p_project_model text, p_started_on date, p_ends_on date, p_cadence text, p_system_used text, p_main_pain text, p_about text, p_channels text[])
returns void
language plpgsql
set search_path = public
as $$
declare
  v_model   project_model    := nullif(btrim(coalesce(p_project_model, '')), '')::project_model;
  v_cadence contract_cadence := nullif(btrim(coalesce(p_cadence, '')), '')::contract_cadence;
  v_system  text := nullif(btrim(coalesce(p_system_used, '')), '');
  v_pain    text := nullif(btrim(coalesce(p_main_pain, '')), '');
  v_about   text := nullif(btrim(coalesce(p_about, '')), '');
  v_is_admin boolean := (select is_admin());
begin
  if not v_is_admin and p_channels is not null then
    if exists (
      select channel::text from company_contracted_channels where company_id = p_company
      except
      select distinct c from unnest(p_channels) as c
    ) or exists (
      select distinct c from unnest(p_channels) as c
      except
      select channel::text from company_contracted_channels where company_id = p_company
    ) then
      raise exception 'Só o administrador altera os canais contratados.'
        using errcode = '42501';
    end if;
  end if;

  insert into company_details
    (company_id, project_model, started_on, ends_on, cadence,
     system_used, main_pain, about)
  values
    (p_company, v_model, p_started_on, p_ends_on, v_cadence,
     v_system, v_pain, v_about)
  on conflict (company_id) do update set
    project_model = excluded.project_model,
    started_on    = excluded.started_on,
    ends_on       = excluded.ends_on,
    cadence       = excluded.cadence,
    system_used   = excluded.system_used,
    main_pain     = excluded.main_pain,
    about         = excluded.about;

  if v_is_admin and p_channels is not null then
    delete from company_contracted_channels
     where company_id = p_company
       and channel <> all (
         select c::contracted_service
           from unnest(p_channels) as c
       );

    insert into company_contracted_channels (company_id, channel)
    select p_company, c::contracted_service
      from unnest(p_channels) as c
    on conflict (company_id, channel) do nothing;
  end if;
end;
$$;

-- notify_cs_note_reply NÃO muda: ele já notifica o AUTOR da nota, seja admin
-- ou cs (não filtra por cargo). set_companies_group NÃO muda: é SECURITY
-- INVOKER e a porta passa a ser a RLS (companies_cs_update) + o gatilho de
-- motivo de churn, que seguem valendo.
