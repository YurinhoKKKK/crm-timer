-- =====================================================================
-- Testes do cargo CS (0182+0183) — begin/rollback, NADA é gravado.
-- =====================================================================
-- COMO RODAR (numa chamada única de SQL):
--   Pré-requisito: 0182 aplicada (o valor 'cs' precisa estar COMMITADO no
--   enum — regra do Postgres). A 0183 NÃO precisa estar aplicada: rode
--     begin;
--     <conteúdo de 0183_cs_role_access.sql>
--     <este arquivo, a partir do "-- INÍCIO DOS TESTES">
--     rollback;
--   Se a 0183 já estiver aplicada, rode só begin; <testes>; rollback;.
--
-- O usuário CS é SIMULADO: um colaborador existente vira 'cs' DENTRO da
-- transação (desfeito no rollback). Asserts: raise exception 'Txx FALHOU'.
-- =====================================================================

-- INÍCIO DOS TESTES
do $$
declare
  v_cs       uuid;  -- usuário que vira CS na transação
  v_admin    uuid;
  v_company  uuid;
  v_grp_canc uuid;
  v_about    text := 'teste CS 0183 (rollback)';
  v_stored   text[];
  v_other    text;
  v_meeting  uuid;
  v_event    uuid;
  v_n        bigint;
  v_m        bigint;
  v_claims   text;
  v_ok       boolean;
begin
  -- Atores e massa de apoio (como postgres; nada disso sobrevive ao rollback).
  select id into v_admin from profiles where role = 'admin' limit 1;
  select id into v_cs from profiles where role = 'colaborador' limit 1;
  if v_cs is null then
    select id into v_cs from profiles where role = 'consultor' limit 1;
  end if;
  if v_cs is null or v_admin is null then
    raise exception 'SETUP FALHOU: faltam perfis (admin/colaborador) para o teste.';
  end if;
  update profiles set role = 'cs' where id = v_cs;

  select c.id into v_company from companies c order by c.created_at limit 1;
  if v_company is null then
    raise exception 'SETUP FALHOU: nenhuma empresa.';
  end if;
  select array_agg(channel::text order by channel::text) into v_stored
    from company_contracted_channels where company_id = v_company;
  v_stored := coalesce(v_stored, '{}');
  -- Um canal que NÃO está gravado (para o teste de recusa).
  select e.enumlabel into v_other
    from pg_enum e
   where e.enumtypid = 'public.contracted_service'::regtype
     and e.enumlabel <> all (v_stored)
   order by e.enumsortorder limit 1;

  select id into v_grp_canc from company_groups where churn_type = 'cancelado' limit 1;
  if v_grp_canc is null then
    insert into company_groups (name, color, churn_type)
    values ('TESTE Cancelados', '#999999', 'cancelado')
    returning id into v_grp_canc;
  end if;

  select id into v_meeting from meetings order by created_at desc limit 1;

  insert into company_events (company_id, event_type, summary, actor_id, details)
  values (v_company, 'valor_contrato_alterado', 'TESTE evento admin 0183', v_admin, '{}'::jsonb)
  returning id into v_event;

  v_claims := json_build_object('sub', v_cs::text, 'role', 'authenticated')::text;

  -- ===== vira o usuário CS =====
  perform set_config('request.jwt.claims', v_claims, true);
  execute 'set local role authenticated';

  -- T01: CS lê todas as empresas.
  select count(*) into v_n from companies;
  execute 'reset role';
  select count(*) into v_m from companies;
  execute 'set local role authenticated';
  if v_n <> v_m then raise exception 'T01 FALHOU: CS vê % empresas, banco tem %.', v_n, v_m; end if;
  raise notice 'T01 OK: CS lê todas as % empresas.', v_n;

  -- T02: CS salva Informações SEM mudar canais contratados.
  perform company_details_save(v_company, null, null, null, null, null, null,
                               v_about, v_stored, null);
  select count(*) into v_n from company_details
   where company_id = v_company and about = v_about;
  if v_n <> 1 then raise exception 'T02 FALHOU: about não gravado pelo CS.'; end if;
  raise notice 'T02 OK: CS salvou Informações com canais iguais.';

  -- T02b: canais ausentes (null) também salva.
  perform company_details_save(v_company, null, null, null, null, null, null,
                               v_about || ' b', null, null);
  raise notice 'T02b OK: CS salvou Informações com canais ausentes.';

  -- T03: CS tenta MUDAR canais contratados: recusa e nada muda.
  if v_other is null then
    raise notice 'T03 PULADO: empresa já tem todos os canais possíveis.';
  else
    v_ok := false;
    begin
      perform company_details_save(v_company, null, null, null, null, null, null,
                                   v_about, v_stored || v_other, null);
    exception when others then
      if sqlerrm like '%administrador altera os canais contratados%' then v_ok := true;
      else raise; end if;
    end;
    if not v_ok then raise exception 'T03 FALHOU: mudança de canais não foi recusada.'; end if;
    select count(*) into v_n from company_contracted_channels
     where company_id = v_company and channel::text = v_other;
    if v_n <> 0 then raise exception 'T03 FALHOU: canal foi gravado apesar da recusa.'; end if;
    raise notice 'T03 OK: canais contratados recusados para o CS.';
  end if;

  -- T04: CS edita colunas livres de companies; created_by é congelado.
  update companies
     set trade_name = 'TESTE CS fantasia',
         name = name || ' (CS)',
         whatsapp_group_name = 'TESTE CS grupo zap'
   where id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'T04 FALHOU: CS não conseguiu editar nome/fantasia/grupo zap.'; end if;
  select count(*) into v_n from companies
   where id = v_company and whatsapp_group_name = 'TESTE CS grupo zap' and name like '%(CS)';
  if v_n <> 1 then raise exception 'T04 FALHOU: nome/grupo zap não gravados.'; end if;
  v_ok := false;
  begin
    update companies set created_by = v_cs where id = v_company;
  exception when others then
    if sqlerrm like '%identidade da empresa%' then v_ok := true; else raise; end if;
  end;
  if not v_ok then raise exception 'T04 FALHOU: created_by não foi congelado.'; end if;
  raise notice 'T04 OK: nome, fantasia e grupo zap editáveis; created_by congelado.';

  -- T04b: CS aplica e remove uma etiqueta EXISTENTE (cl_manage + cs); o
  -- catálogo (labels) segue fechado.
  declare v_label uuid;
  begin
    select l.id into v_label from labels l
     where l.derived_kind is null
       and not exists (select 1 from company_labels cl
                        where cl.company_id = v_company and cl.label_id = l.id)
     limit 1;
    if v_label is null then
      raise notice 'T04b PULADO: nenhuma etiqueta manual livre no catálogo.';
    else
      insert into company_labels (company_id, label_id) values (v_company, v_label);
      select count(*) into v_n from company_labels
       where company_id = v_company and label_id = v_label;
      if v_n <> 1 then raise exception 'T04b FALHOU: etiqueta não aplicada.'; end if;
      delete from company_labels where company_id = v_company and label_id = v_label;
      get diagnostics v_n = row_count;
      if v_n <> 1 then raise exception 'T04b FALHOU: etiqueta não removida.'; end if;
      v_ok := false;
      begin
        insert into labels (name, bg_color, text_color) values ('TESTE CS CAT', '#000000', '#ffffff');
      exception when others then v_ok := true;
      end;
      if not v_ok then raise exception 'T04b FALHOU: CS criou etiqueta no catálogo.'; end if;
      raise notice 'T04b OK: etiqueta existente aplicada e removida; catálogo fechado.';
    end if;
  end;

  -- T05: CS move empresa para grupo de CANCELAMENTO sem motivo: gatilho recusa.
  v_ok := false;
  begin
    perform set_companies_group(v_grp_canc,
      json_build_array(json_build_object('company_id', v_company))::jsonb);
  exception when others then
    if sqlerrm like '%motivo do cancelamento%' then v_ok := true; else raise; end if;
  end;
  if not v_ok then raise exception 'T05 FALHOU: mover p/ cancelado sem motivo não foi recusado.'; end if;
  raise notice 'T05 OK: churn sem motivo recusado para o CS.';

  -- T06: Atualizações: CS lê TUDO e não escreve nada.
  select count(*) into v_n from company_notes;
  execute 'reset role';
  select count(*) into v_m from company_notes;
  execute 'set local role authenticated';
  if v_n <> v_m then raise exception 'T06 FALHOU: CS vê % notas de %.', v_n, v_m; end if;
  v_ok := false;
  begin
    insert into company_notes (company_id, author_id, content_html)
    values (v_company, v_cs, '<p>x</p>');
  exception when insufficient_privilege or sqlstate '42501' then v_ok := true;
  end;
  if not v_ok then raise exception 'T06 FALHOU: CS conseguiu CRIAR atualização.'; end if;
  update company_notes set content_html = '<p>hack</p>' where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T06 FALHOU: CS editou % atualização(ões).', v_n; end if;
  delete from company_notes where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T06 FALHOU: CS excluiu % atualização(ões).', v_n; end if;
  v_ok := false;
  begin
    insert into company_note_replies (note_id, author_id, body_html)
    select id, v_cs, '<p>x</p>' from company_notes limit 1;
  exception when insufficient_privilege or sqlstate '42501' then v_ok := true;
  end;
  if not v_ok and exists (select 1 from company_notes) then
    raise exception 'T06 FALHOU: CS conseguiu responder atualização.';
  end if;
  raise notice 'T06 OK: Atualizações só leitura para o CS (% notas visíveis).', v_m;

  -- T07: Faturamento: CS lê TUDO e não escreve nada.
  select count(*) into v_n from company_revenues;
  execute 'reset role';
  select count(*) into v_m from company_revenues;
  execute 'set local role authenticated';
  if v_n <> v_m then raise exception 'T07 FALHOU: CS vê % lançamentos de %.', v_n, v_m; end if;
  v_ok := false;
  begin
    insert into company_revenues (company_id, reference_month, channel, amount)
    values (v_company, date_trunc('month', now())::date, 'mercado_livre', 10);
  exception when others then v_ok := true;
  end;
  if not v_ok then raise exception 'T07 FALHOU: CS conseguiu LANÇAR faturamento.'; end if;
  update company_revenues set amount = amount + 1 where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T07 FALHOU: CS corrigiu % lançamento(s).', v_n; end if;
  delete from company_revenues where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T07 FALHOU: CS excluiu % lançamento(s).', v_n; end if;
  update company_revenue_notes set note = 'hack' where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T07 FALHOU: CS editou observação do faturamento.'; end if;
  raise notice 'T07 OK: Faturamento só leitura para o CS (% lançamentos visíveis).', v_m;

  -- T07b: canais de VENDA o CS edita (csc_rw).
  insert into company_sales_channels (company_id, channel, active)
  values (v_company, 'shopee', true)
  on conflict (company_id, channel) do update set active = true;
  raise notice 'T07b OK: CS editou canais de venda.';

  -- T08: CS vê os eventos ADMIN do histórico.
  select count(*) into v_n from company_events
   where id = v_event;
  if v_n <> 1 then raise exception 'T08 FALHOU: CS não vê evento valor_contrato_alterado.'; end if;
  raise notice 'T08 OK: CS vê eventos admin do histórico.';

  -- T09: CS oculta reunião do cliente (qualquer empresa).
  if v_meeting is null then
    raise notice 'T09 PULADO: nenhuma reunião no banco.';
  else
    perform set_meeting_client_hidden(v_meeting, true);
    execute 'reset role';
    select client_hidden into v_ok from meetings where id = v_meeting;
    execute 'set local role authenticated';
    if not v_ok then raise exception 'T09 FALHOU: reunião não foi ocultada.'; end if;
    raise notice 'T09 OK: CS ocultou reunião do cliente.';
  end if;

  -- T10: quadro CS e Churn funcionam para o CS.
  select count(*) into v_n from cs_board();
  if v_n = 0 then raise exception 'T10 FALHOU: cs_board vazio para o CS.'; end if;
  perform cs_set_company_nps(v_company, 'promotor');
  perform cs_set_contract_values(v_company, 10, '1000.00', null);
  perform * from churn_board(null, null);
  perform * from churn_summary(null, null);
  raise notice 'T10 OK: cs_board (% linhas), NPS, valores e churn para o CS.', v_n;

  -- T11: diretório de reuniões e mencionáveis de chamado incluem o CS.
  select count(*) into v_n from meeting_directory() d where d.id = v_cs;
  if v_n <> 1 then raise exception 'T11 FALHOU: CS fora do diretório de reuniões.'; end if;
  select count(*) into v_n from mentionable_users('chamado', null) m where m.id = v_cs;
  if v_n <> 1 then raise exception 'T11 FALHOU: CS não é mencionável em chamados.'; end if;
  select count(*) into v_n from mentionable_users('cs_note', v_company) m where m.id = v_cs;
  if v_n <> 1 then raise exception 'T11 FALHOU: CS não é mencionável em notas do CS.'; end if;
  raise notice 'T11 OK: diretório e menções incluem o CS.';

  -- T12: horas de reunião e tarefas legíveis.
  perform * from company_meeting_hours(v_company, null, null);
  select count(*) into v_n from task_instances;
  execute 'reset role';
  select count(*) into v_m from task_instances;
  execute 'set local role authenticated';
  if v_n <> v_m then raise exception 'T12 FALHOU: CS vê % tarefas de %.', v_n, v_m; end if;
  -- ... e NÃO cria tarefa.
  v_ok := false;
  begin
    insert into task_instances (company_id, collaborator_id, title, status, task_date)
    values (v_company, v_cs, 'hack', 'a_fazer', current_date);
  exception when others then v_ok := true;
  end;
  if not v_ok then raise exception 'T12 FALHOU: CS criou tarefa.'; end if;
  raise notice 'T12 OK: tarefas e horas de reunião legíveis; escrita negada.';

  -- T13: o que segue SÓ do admin continua negado ao CS.
  v_ok := false;
  begin
    insert into companies (name) values ('TESTE CS não pode criar');
  exception when others then v_ok := true;
  end;
  if not v_ok then raise exception 'T13 FALHOU: CS criou empresa.'; end if;
  delete from companies where id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T13 FALHOU: CS excluiu empresa.'; end if;
  v_ok := false;
  begin
    insert into company_consultants (company_id, consultant_id)
    values (v_company, v_admin)
    on conflict do nothing;
    -- Com RLS, o with check levanta exceção; se já existia, o do nothing passa
    -- sem inserir e o delete abaixo confirma que CS não remove vínculo.
    v_ok := true;
  exception when others then v_ok := true;
  end;
  delete from company_consultants where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T13 FALHOU: CS removeu responsáveis.'; end if;
  update company_groups set name = name where id = v_grp_canc;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T13 FALHOU: CS editou grupo.'; end if;
  v_ok := false;
  begin
    insert into company_contracted_channels (company_id, channel)
    values (v_company, coalesce(v_other, 'trafego'));
  exception when others then v_ok := true;
  end;
  if not (v_ok or v_other is null) then
    raise exception 'T13 FALHOU: CS inseriu canal contratado direto.';
  end if;
  delete from company_contracted_channels where company_id = v_company;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T13 FALHOU: CS removeu canal contratado direto.'; end if;
  raise notice 'T13 OK: criar/excluir empresa, responsáveis, grupos e canais contratados seguem só do admin.';

  execute 'reset role';
  raise notice '===== TODOS OS TESTES DO CS PASSARAM =====';
end;
$$;

-- =====================================================================
-- REGRESSÃO RÁPIDA DOS OUTROS CARGOS (mesma transação; a suíte completa de
-- agenda 0177/0178/0179 roda à parte, bloco a bloco).
-- =====================================================================
do $$
declare
  v_user uuid;
  v_n bigint; v_m bigint;
  v_claims text;
  v_ok boolean;
begin
  -- Colaborador: nada novo apareceu para ele.
  select id into v_user from profiles where role = 'colaborador' limit 1;
  if v_user is null then
    raise notice 'R01 PULADO: sem colaborador.';
  else
    v_claims := json_build_object('sub', v_user::text, 'role', 'authenticated')::text;
    perform set_config('request.jwt.claims', v_claims, true);
    execute 'set local role authenticated';
    select count(*) into v_n from cs_notes;
    if v_n <> 0 then raise exception 'R01 FALHOU: colaborador vê notas do CS.'; end if;
    select count(*) into v_n from company_churns;
    if v_n <> 0 then raise exception 'R01 FALHOU: colaborador vê churn.'; end if;
    select count(*) into v_n from company_contract_values;
    if v_n <> 0 then raise exception 'R01 FALHOU: colaborador vê valores de contrato.'; end if;
    select count(*) into v_n from company_events
     where activity_event_visibility(event_type) = 'admin';
    if v_n <> 0 then raise exception 'R01 FALHOU: colaborador vê eventos admin.'; end if;
    update companies set trade_name = trade_name;
    get diagnostics v_n = row_count;
    if v_n <> 0 then raise exception 'R01 FALHOU: colaborador editou companies.'; end if;
    v_ok := false;
    begin
      perform cs_board();
    exception when others then v_ok := true;
    end;
    if not v_ok then raise exception 'R01 FALHOU: colaborador abriu cs_board.'; end if;
    execute 'reset role';
    raise notice 'R01 OK: colaborador segue igual.';
  end if;

  -- Consultor: segue sem valores de contrato, sem churn, sem eventos admin.
  select id into v_user from profiles where role = 'consultor' limit 1;
  if v_user is null then
    raise notice 'R02 PULADO: sem consultor.';
  else
    v_claims := json_build_object('sub', v_user::text, 'role', 'authenticated')::text;
    perform set_config('request.jwt.claims', v_claims, true);
    execute 'set local role authenticated';
    select count(*) into v_n from company_contract_values;
    if v_n <> 0 then raise exception 'R02 FALHOU: consultor vê valores de contrato.'; end if;
    select count(*) into v_n from company_churns;
    if v_n <> 0 then raise exception 'R02 FALHOU: consultor vê churn.'; end if;
    select count(*) into v_n from company_events
     where activity_event_visibility(event_type) = 'admin';
    if v_n <> 0 then raise exception 'R02 FALHOU: consultor vê eventos admin.'; end if;
    v_ok := false;
    begin
      perform * from churn_board(null, null);
    exception when others then v_ok := true;
    end;
    if not v_ok then raise exception 'R02 FALHOU: consultor abriu churn_board.'; end if;
    execute 'reset role';
    raise notice 'R02 OK: consultor segue igual.';
  end if;

  -- Gestor de Tráfego e Desenvolvedor: alcance de empresas inalterado e CS fora.
  for v_user in
    select id from profiles where role in ('gestor_trafego', 'desenvolvedor')
  loop
    v_claims := json_build_object('sub', v_user::text, 'role', 'authenticated')::text;
    perform set_config('request.jwt.claims', v_claims, true);
    execute 'set local role authenticated';
    select count(*) into v_n from companies;
    execute 'reset role';
    select count(*) into v_m from companies c
     where c.id in (select company_id from company_contracted_channels
                     where channel in ('trafego', 'gestao_site', 'desenvolvimento_site'));
    execute 'set local role authenticated';
    if v_n > v_m then
      raise exception 'R03 FALHOU: cargo de quadro vê % empresas (máximo esperado %).', v_n, v_m;
    end if;
    select count(*) into v_n from cs_notes;
    if v_n <> 0 then raise exception 'R03 FALHOU: cargo de quadro vê notas do CS.'; end if;
    select count(*) into v_n from company_revenues;
    if v_n <> 0 then raise exception 'R03 FALHOU: cargo de quadro vê faturamento.'; end if;
    execute 'reset role';
  end loop;
  raise notice 'R03 OK: gestor de tráfego e desenvolvedor seguem iguais.';

  execute 'reset role';
  raise notice '===== REGRESSÃO DOS OUTROS CARGOS PASSOU =====';
end;
$$;
