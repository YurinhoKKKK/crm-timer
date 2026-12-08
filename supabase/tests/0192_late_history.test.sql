-- =====================================================================
-- Testes do histórico de atrasos (0192) — begin/rollback, NADA é gravado.
-- =====================================================================
-- COMO RODAR (numa chamada única):
--   begin;
--   set local lock_timeout = '3s';
--   set local statement_timeout = '120s';
--   <conteúdo de 0192_late_history_core.sql, se ainda não aplicada>
--   <este arquivo, a partir do "-- INÍCIO DOS TESTES">
--   rollback;
-- Usuários simulados via request.jwt.claims (padrão da casa). Massa criada
-- na transação (empresa nova); contagens por DELTA quando o usuário real
-- pode ter dados próprios. Asserts: raise exception 'Sxx FALHOU: ...'.
-- =====================================================================

-- INÍCIO DOS TESTES
do $$
declare
  v_admin uuid; v_collab uuid; v_consultor uuid; v_other_consultor uuid;
  v_company uuid; v_other_company uuid;
  v_tpl uuid; v_t_just uuid; v_t_resch uuid; v_t_cancel uuid; v_t_fin uuid; v_t_daily uuid;
  v_claims_collab text; v_claims_admin text; v_claims_cons text; v_claims_other text;
  v_n bigint; v_ok boolean; v_res text; v_eid uuid;
  old_p bigint; old_a bigint; new_p bigint; new_a bigint; n_c bigint;
begin
  -- ------------------------------------------------------------------
  -- Setup
  -- ------------------------------------------------------------------
  select id into v_admin from profiles where role = 'admin' limit 1;
  select id into v_collab from profiles where role = 'colaborador' limit 1;
  select id into v_consultor from profiles where role = 'consultor' limit 1;
  select id into v_other_consultor from profiles
   where role = 'consultor' and id <> v_consultor limit 1;
  if v_admin is null or v_collab is null or v_consultor is null then
    raise exception 'SETUP FALHOU: faltam perfis.';
  end if;

  insert into companies (name) values ('ZZZ Teste 0192 (rollback)') returning id into v_company;
  insert into company_consultants (company_id, consultant_id) values (v_company, v_consultor);
  insert into companies (name) values ('ZZZ Teste 0192 B (rollback)') returning id into v_other_company;

  perform set_config('app.due_change_system', 'on', true);
  -- 5 tarefas: justificar / reprogramar / cancelar / finalizar / diária padrão.
  insert into task_templates (company_id, collaborator_id, created_by, title, kind)
    values (v_company, v_collab, v_admin, 'S0192 justificar', 'unica') returning id into v_tpl;
  select id into v_t_just from task_instances where template_id = v_tpl;
  update task_instances set due_at = now() - interval '1 day' where id = v_t_just;

  insert into task_templates (company_id, collaborator_id, created_by, title, kind)
    values (v_company, v_collab, v_admin, 'S0192 reprogramar', 'unica') returning id into v_tpl;
  select id into v_t_resch from task_instances where template_id = v_tpl;
  update task_instances set due_at = now() - interval '2 days' where id = v_t_resch;

  insert into task_templates (company_id, collaborator_id, created_by, title, kind)
    values (v_company, v_collab, v_admin, 'S0192 cancelar', 'unica') returning id into v_tpl;
  select id into v_t_cancel from task_instances where template_id = v_tpl;
  update task_instances set due_at = now() - interval '3 days' where id = v_t_cancel;

  insert into task_templates (company_id, collaborator_id, created_by, title, kind)
    values (v_company, v_collab, v_admin, 'S0192 finalizar', 'unica') returning id into v_tpl;
  select id into v_t_fin from task_instances where template_id = v_tpl;
  update task_instances set due_at = now() - interval '6 hours' where id = v_t_fin;

  insert into task_templates (company_id, collaborator_id, created_by, title, kind, from_standard)
    values (v_company, v_collab, v_admin, 'S0192 diaria', 'diaria', true) returning id into v_tpl;
  select id into v_t_daily from task_instances where template_id = v_tpl;
  if v_t_daily is null then
    insert into task_instances (template_id, company_id, collaborator_id, title, status, task_date, due_at)
      values (v_tpl, v_company, v_collab, 'S0192 diaria', 'a_fazer',
              (now() at time zone 'America/Sao_Paulo')::date, now() - interval '2 hours')
      returning id into v_t_daily;
  else
    update task_instances set due_at = now() - interval '2 hours' where id = v_t_daily;
  end if;
  perform set_config('app.due_change_system', '', true);

  v_claims_collab := json_build_object('sub', v_collab, 'role', 'authenticated')::text;
  v_claims_admin  := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  v_claims_cons   := json_build_object('sub', v_consultor, 'role', 'authenticated')::text;
  v_claims_other  := case when v_other_consultor is null then null
                     else json_build_object('sub', v_other_consultor, 'role', 'authenticated')::text end;

  -- ------------------------------------------------------------------
  -- S1: contagens novas (episódios) batem com a derivação antiga; a diária
  -- entra no episódio (marcada) mas fica fora de pendentes/aguardando.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select pendentes, aguardando into new_p, new_a from late_counts('mine');
  execute 'reset role';
  -- Derivação antiga, no mesmo escopo:
  select count(*) into old_p from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
   where ti.collaborator_id = v_collab and ti.status in ('a_fazer','iniciada')
     and ti.due_at is not null and ti.due_at < now()
     and not (coalesce(tt.from_standard,false) and tt.kind='diaria')
     and not exists (select 1 from task_late_justifications j
                      where j.task_id = ti.id and j.missed_due_at = ti.due_at);
  select count(*) into old_a from task_instances ti
   where ti.collaborator_id = v_collab and ti.status in ('a_fazer','iniciada')
     and ti.due_at is not null and ti.due_at < now()
     and exists (select 1 from task_late_justifications j
                  where j.task_id = ti.id and j.missed_due_at = ti.due_at);
  if new_p <> old_p then raise exception 'S1 FALHOU: pendentes novo % vs antigo %', new_p, old_p; end if;
  if new_a <> old_a then raise exception 'S1 FALHOU: aguardando novo % vs antigo %', new_a, old_a; end if;
  select count(*) into v_n from task_late_episodes where task_id = v_t_daily and is_daily_standard;
  if v_n <> 1 then raise exception 'S1 FALHOU: diaria sem episodio marcado (%).', v_n; end if;

  -- S1b: justificar liga o episódio e move pendente -> aguardando.
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform task_justify_late(v_t_just, 'cliente mudou o escopo');
  select pendentes, aguardando into v_n, n_c from late_counts('mine');
  execute 'reset role';
  if v_n <> new_p - 1 or n_c <> new_a + 1 then
    raise exception 'S1b FALHOU: justificar nao moveu (p=% a=%).', v_n, n_c;
  end if;
  select (justification_id is not null) into v_ok from task_late_episodes
   where task_id = v_t_just and resolution is null;
  if not v_ok then raise exception 'S1b FALHOU: episodio sem justification_id.'; end if;

  -- ------------------------------------------------------------------
  -- S2: task_reschedule (consultor) resolve 'reprogramada'; colaborador 42501.
  -- ------------------------------------------------------------------
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform task_reschedule(v_t_resch, now() + interval '2 days', 'tentativa');
    raise exception 'S2 FALHOU: colaborador reprogramou.';
  exception when others then
    if sqlerrm not like '%Apenas admin ou consultor%' then raise; end if;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    perform task_reschedule(v_t_resch, now() + interval '2 days', '   ');
    raise exception 'S2 FALHOU: reprogramou sem motivo.';
  exception when others then
    if sqlerrm not like '%motivo da alteração de prazo%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform task_reschedule(v_t_resch, now() + interval '2 days', 'alinhado com o cliente');
  execute 'reset role';
  select resolution, resolved_by is not null and resolution_reason = 'alinhado com o cliente'
         and new_due_at > now()
    into v_res, v_ok from task_late_episodes
   where task_id = v_t_resch order by missed_due_at desc limit 1;
  if v_res is distinct from 'reprogramada' or not v_ok then
    raise exception 'S2 FALHOU: episodio nao resolvido como reprogramada (%).', v_res;
  end if;
  -- Gravou no histórico de prazos (mesmo caminho da 0186):
  select count(*) into v_n from task_due_changes where task_id = v_t_resch
    and reason = 'alinhado com o cliente' and source = 'usuario';
  if v_n <> 1 then raise exception 'S2 FALHOU: task_due_changes sem a linha (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S3: cancelar (task_cancel) resolve 'cancelada' + task_cancellations.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform task_cancel(v_t_cancel, 'cliente desistiu');
  execute 'reset role';
  select resolution into v_res from task_late_episodes where task_id = v_t_cancel;
  if v_res is distinct from 'cancelada' then
    raise exception 'S3 FALHOU: episodio % (esperava cancelada).', v_res;
  end if;
  select count(*) into v_n from task_cancellations
   where task_id = v_t_cancel and source = 'consultor' and reason = 'cliente desistiu'
     and cancelled_by = v_consultor and was_late and previous_status = 'a_fazer';
  if v_n <> 1 then raise exception 'S3 FALHOU: task_cancellations sem a linha (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S4: finalizar atrasada com motivo resolve 'concluida'.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform timer_finish(v_t_fin, 'feito', false, 'feito', '[]'::jsonb, 'imprevisto');
  execute 'reset role';
  select resolution into v_res from task_late_episodes where task_id = v_t_fin;
  if v_res is distinct from 'concluida' then
    raise exception 'S4 FALHOU: episodio % (esperava concluida).', v_res;
  end if;

  -- ------------------------------------------------------------------
  -- S5: expiração automática -> episódio 'expirada' + cancellation automática.
  -- (simula o caminho da rotina: GUC de supressão + status cancelada)
  -- ------------------------------------------------------------------
  perform set_config('app.suppress_cancel_event', 'on', true);
  update task_instances set status = 'cancelada' where id = v_t_daily;
  perform set_config('app.suppress_cancel_event', '', true);
  select resolution into v_res from task_late_episodes where task_id = v_t_daily;
  if v_res is distinct from 'expirada' then
    raise exception 'S5 FALHOU: episodio % (esperava expirada).', v_res;
  end if;
  select count(*) into v_n from task_cancellations
   where task_id = v_t_daily and source = 'expiracao_automatica';
  if v_n <> 1 then raise exception 'S5 FALHOU: cancellation automatica ausente (%).', v_n; end if;

  -- S5b: card "canceladas no mês" soma manual + expirada (escopo do colaborador).
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select canceladas into v_n from late_counts('mine');
  execute 'reset role';
  if v_n < 2 then raise exception 'S5b FALHOU: canceladas % (esperava >= 2).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S6: exclusão da tarefa preserva o histórico (task_id nulo; só admin lê).
  -- ------------------------------------------------------------------
  delete from task_instances where id = v_t_cancel;
  select count(*) into v_n from task_cancellations where task_id is null and task_title = 'S0192 cancelar';
  if v_n <> 1 then raise exception 'S6 FALHOU: cancellation nao sobreviveu (%).', v_n; end if;
  select count(*) into v_n from task_late_episodes where task_id is null and task_title = 'S0192 cancelar';
  if v_n <> 1 then raise exception 'S6 FALHOU: episodio nao sobreviveu (%).', v_n; end if;
  -- Consultor não lê a linha órfã; admin lê.
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from task_cancellations where task_title = 'S0192 cancelar';
  execute 'reset role';
  if v_n <> 0 then raise exception 'S6 FALHOU: consultor leu linha orfa (%).', v_n; end if;
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  select count(*) into v_n from task_cancellations where task_title = 'S0192 cancelar';
  execute 'reset role';
  if v_n <> 1 then raise exception 'S6 FALHOU: admin nao leu linha orfa (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S7: sem escrita direta (grants) para authenticated.
  -- ------------------------------------------------------------------
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    delete from task_cancellations where true;
    raise exception 'S7 FALHOU: authenticated deletou task_cancellations.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    delete from task_late_episodes where true;
    raise exception 'S7 FALHOU: authenticated deletou task_late_episodes.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    delete from task_due_changes where true;
    raise exception 'S7 FALHOU: authenticated deletou task_due_changes.';
  exception when insufficient_privilege then null;
  end;

  -- ------------------------------------------------------------------
  -- S8: filtros fora do alcance do consultor devolvem vazio.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select pendentes + aguardando + reprogramadas + concluidas + canceladas into v_n
    from late_counts('team', null, v_other_company);
  if v_n <> 0 then raise exception 'S8 FALHOU: empresa fora do alcance devolveu % linhas.', v_n; end if;
  select count(*) into v_n from late_list('team', 'pendentes', null, v_other_company);
  if v_n <> 0 then raise exception 'S8 FALHOU: lista com empresa fora do alcance (%).', v_n; end if;
  select pendentes + aguardando + reprogramadas + concluidas + canceladas into v_n
    from late_counts('team', gen_random_uuid(), null);
  execute 'reset role';
  if v_n <> 0 then raise exception 'S8 FALHOU: responsavel fora do alcance devolveu %.', v_n; end if;

  -- ------------------------------------------------------------------
  -- S9: late_filter_options escopado; colaborador recusado.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from late_filter_options() f where f.id = v_collab;
  select count(*) into n_c from late_filter_options() f
   where f.id not in (select ti.collaborator_id from task_instances ti
                       where ti.company_id in (select company_id from company_consultants
                                                where consultant_id = v_consultor));
  execute 'reset role';
  if v_n <> 1 then raise exception 'S9 FALHOU: responsavel das empresas do consultor ausente.'; end if;
  if n_c <> 0 then raise exception 'S9 FALHOU: consultor viu % responsaveis fora do alcance.', n_c; end if;
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    select count(*) into v_n from late_filter_options();
    raise exception 'S9 FALHOU: colaborador listou os filtros.';
  exception when others then
    if sqlerrm not like '%restrito a admin e consultor%' then raise; end if;
  end;

  -- ------------------------------------------------------------------
  -- S10: lista de canceladas traz a origem (manual com autor/motivo e
  -- expirada automática), no escopo do colaborador.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select count(*) into v_n from late_list('mine', 'canceladas') l
   where l.c_source = 'expiracao_automatica' and l.title = 'S0192 diaria';
  execute 'reset role';
  if v_n <> 1 then raise exception 'S10 FALHOU: expirada automatica ausente da lista (%).', v_n; end if;

  raise notice 'TODOS OS TESTES (S1 a S10) PASSARAM.';
end $$;
