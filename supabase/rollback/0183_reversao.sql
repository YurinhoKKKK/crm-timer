-- =====================================================================
-- REVERSÃO da 0183 (acessos do cargo cs).
-- =====================================================================
-- Devolve cada objeto EXATAMENTE ao estado vigente antes da 0183 (conferido
-- em produção na preparação da migração). Depois desta reversão, a 0182 pode
-- ser revertida por supabase/rollback/0182_reversao.sql (se desejado).

-- 1) Policies NOVAS: somem.
drop policy if exists companies_cs_update on public.companies;
drop policy if exists cn_select_cs on public.company_notes;
drop policy if exists cnr_select_cs on public.company_note_replies;
drop policy if exists cna_select_cs on public.company_note_areas;
drop policy if exists crev_select_cs on public.company_revenues;
drop policy if exists crn_select_cs on public.company_revenue_notes;
drop policy if exists cra_select_cs on public.company_revenue_audit;
drop policy if exists ce_select_cs on public.company_events;
drop policy if exists al_select_cs on public.activity_log;
drop policy if exists cpa_select_cs on public.client_portal_audit;
drop policy if exists ccc_select_cs on public.company_contracted_channels;
drop policy if exists cd_select_cs on public.company_details;
drop policy if exists cl_select_cs on public.company_labels;
drop policy if exists cg_select_cs on public.company_groups;
drop policy if exists ti_select_cs on public.task_instances;
drop policy if exists tt_select_cs on public.task_templates;
drop policy if exists te_select_cs on public.time_entries;
drop policy if exists cc_select_cs on public.company_consultants;
drop policy if exists ccol_select_cs on public.company_collaborators;
drop policy if exists cpp_select_cs on public.company_pause_periods;
drop policy if exists crp_select_cs on public.company_responsible_periods;
drop policy if exists lb_select_cs on public.listing_brands;
drop policy if exists lr_select_cs on public.listing_results;
drop policy if exists lv_select_cs on public.listing_validations;
drop policy if exists meetings_insert_cs on public.meetings;

-- 2) Trigger de colunas congeladas: some.
drop trigger if exists trg_companies_identity_guard on public.companies;
drop function if exists public.companies_identity_guard();

-- 3) Policies ALTERADAS: voltam ao texto anterior.
alter policy companies_select on public.companies using (
  (select is_admin())
  or (id in (select my_consultant_companies()))
  or (id in (select my_collaborator_companies()))
  or (id in (select my_traffic_companies()))
  or (id in (select my_dev_companies()))
);

alter policy profiles_select on public.profiles using (
  (id = (select auth.uid()))
  or (select is_admin())
  or (((select auth_role()) = 'consultor'::user_role)
      and (role = any (array['colaborador'::user_role, 'admin'::user_role])))
);

alter policy csc_rw on public.company_sales_channels
  using (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
    or (company_id in (select my_collaborator_companies()))
  )
  with check (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
    or (company_id in (select my_collaborator_companies()))
  );

alter policy cl_manage on public.company_labels
  using (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
  )
  with check (
    (select is_admin())
    or (company_id in (select my_consultant_companies()))
  );

alter policy cd_insert on public.company_details with check ((select is_admin()));
alter policy cd_update on public.company_details
  using ((select is_admin())) with check ((select is_admin()));

alter policy ccv_admin_all on public.company_contract_values
  using ((select is_admin())) with check ((select is_admin()));

alter policy cs_company_status_all on public.cs_company_status
  using ((select is_admin())) with check ((select is_admin()));
alter policy cs_person_nps_all on public.cs_person_nps
  using ((select is_admin())) with check ((select is_admin()));
alter policy cs_audit_select on public.cs_audit using ((select is_admin()));
alter policy cs_notes_select on public.cs_notes using ((select is_admin()));
alter policy cs_notes_insert on public.cs_notes
  with check ((select is_admin()) and (author_id = (select auth.uid())));
alter policy cs_notes_update on public.cs_notes
  using ((select is_admin())) with check ((select is_admin()));
alter policy cs_notes_delete on public.cs_notes using ((select is_admin()));
alter policy cs_note_replies_select on public.cs_note_replies using ((select is_admin()));
alter policy cs_note_replies_insert on public.cs_note_replies
  with check ((select is_admin()) and (author_id = (select auth.uid()))
              and (exists (select 1 from cs_notes n where n.id = note_id)));
alter policy cs_note_replies_update on public.cs_note_replies
  using ((select is_admin()) and (author_id = (select auth.uid())))
  with check ((select is_admin()) and (author_id = (select auth.uid())));
alter policy cs_note_files_admin_all on storage.objects
  using ((bucket_id = 'cs-note-files'::text) and (select is_admin()))
  with check ((bucket_id = 'cs-note-files'::text) and (select is_admin()));

alter policy company_churns_select on public.company_churns
  using ((select is_admin()));

alter policy st_select on public.support_tickets using (
  (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role, 'desenvolvedor'::user_role])
);
alter policy st_insert on public.support_tickets with check (
  (created_by = (select auth.uid()))
  and ((select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role, 'desenvolvedor'::user_role]))
  and (company_id in (select companies.id from companies))
);
alter policy st_update on public.support_tickets
  using (
    (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
      'colaborador'::user_role, 'gestor_trafego'::user_role, 'desenvolvedor'::user_role])
  )
  with check (
    (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
      'colaborador'::user_role, 'gestor_trafego'::user_role, 'desenvolvedor'::user_role])
  );
alter policy str_select on public.support_ticket_replies using (
  (select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role, 'desenvolvedor'::user_role])
);
alter policy str_insert on public.support_ticket_replies with check (
  (author_id = (select auth.uid()))
  and ((select auth_role()) = any (array['admin'::user_role, 'consultor'::user_role,
    'colaborador'::user_role, 'gestor_trafego'::user_role, 'desenvolvedor'::user_role]))
);

-- 4) Funções: voltam ao corpo vigente antes da 0183.
create or replace function public.is_internal_user(p_user uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles where id = p_user
      and role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor')
  );
$$;

create or replace function public.meeting_directory()
returns table(id uuid, full_name text, email text, avatar_path text, role text)
language sql stable security definer
set search_path = public
as $$
  select p.id, p.full_name, p.email, p.avatar_path, p.role
  from profiles p
  where p.role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor')
  order by p.full_name;
$$;

create or replace function public.mentionable_users(p_source_type text, p_company uuid)
returns table(id uuid, full_name text, avatar_path text)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if p_source_type in ('chamado', 'chamado_resposta') then
    if not is_internal_user(auth.uid()) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor') order by p.full_name;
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
    if not is_admin() then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p where p.role = 'admin' order by p.full_name;
  end if;
end;
$$;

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
    if not is_admin() then raise exception 'sem acesso ao contexto'; end if;
  elsif p_source_type in ('chamado', 'chamado_resposta') then
    if not is_internal_user(v_caller) then raise exception 'sem acesso ao contexto'; end if;
  else
    if not user_reaches_company(v_caller, v_company) then raise exception 'sem acesso ao contexto'; end if;
  end if;

  select coalesce(array_agg(distinct u), '{}'::uuid[]) into v_valid
  from unnest(coalesce(p_user_ids, '{}'::uuid[])) as u
  where case
    when v_is_cs then (select role from profiles where id = u) = 'admin'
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
          or v_company in (select my_consultant_companies())) then
    raise exception
      'apenas o criador ou admin/consultor da empresa podem ocultar/mostrar ao cliente'
      using errcode = '42501';
  end if;

  update meetings
     set client_hidden = p_hidden,
         updated_at = now()
   where id = p_meeting;
end;
$$;

create or replace function public.company_meeting_hours(p_company uuid, p_start date default null::date, p_end date default null::date)
returns table(user_id uuid, user_name text, avatar_path text, base_seconds bigint, open_starts jsonb, server_now timestamp with time zone)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not ((select is_admin()) or p_company in (select my_consultant_companies())) then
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

create or replace function public.cs_board()
returns table(id uuid, name text, group_id uuid, started_on text, monthly_value text, project_value text, installments integer, months_total integer, period_days integer, nps_status text, meeting_on text, responsibles jsonb, cs_note_count integer, effective_end text, paused_days integer, pause_no_date boolean)
language plpgsql
set search_path = public
as $$
begin
  if not (select is_admin()) then
    raise exception 'Apenas administradores acessam o quadro de Sucesso do Cliente.'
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores alteram o NPS.' using errcode = 'insufficient_privilege';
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores alteram a data da reunião.' using errcode = 'insufficient_privilege';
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores alteram o NPS.' using errcode = 'insufficient_privilege';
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores alteram os valores do contrato.'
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores alteram etiquetas no quadro de Sucesso do Cliente.'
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
  if not (select is_admin()) then raise exception 'Apenas administradores acessam o Controle de Churn.' using errcode = 'insufficient_privilege'; end if;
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores acessam o Controle de Churn.'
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores editam o Controle de Churn.'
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores editam o Controle de Churn.'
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores editam o Controle de Churn.'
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
  if not (select is_admin()) then
    raise exception 'Apenas administradores editam o Controle de Churn.'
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
begin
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

  delete from company_contracted_channels
   where company_id = p_company
     and channel <> all (
       select c::contracted_service
         from unnest(coalesce(p_channels, '{}')) as c
     );

  insert into company_contracted_channels (company_id, channel)
  select p_company, c::contracted_service
    from unnest(coalesce(p_channels, '{}')) as c
  on conflict (company_id, channel) do nothing;
end;
$$;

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
begin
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

  delete from company_contracted_channels
   where company_id = p_company
     and channel <> all (
       select c::contracted_service
         from unnest(coalesce(p_channels, '{}')) as c
     );

  insert into company_contracted_channels (company_id, channel)
  select p_company, c::contracted_service
    from unnest(coalesce(p_channels, '{}')) as c
  on conflict (company_id, channel) do nothing;
end;
$$;

-- 5) Helper novo: some por último (nada mais o referencia).
drop function if exists public.cs_can_manage();
