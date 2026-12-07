-- =====================================================================
-- Testes das justificativas de atraso (0190 + 0191) — begin/rollback.
-- =====================================================================
-- COMO RODAR (numa chamada única de SQL):
--   Se 0190/0191 ainda NÃO aplicadas:
--     begin;
--     set local lock_timeout = '3s';
--     set local statement_timeout = '60s';
--     <conteúdo de 0190_late_justifications_core.sql (se faltar)>
--     <conteúdo de 0191_late_enforcement.sql>
--     <este arquivo, a partir do "-- INÍCIO DOS TESTES">
--     rollback;
--   Se já aplicadas: begin; set local lock_timeout = '3s'; <testes>; rollback;.
--   lock_timeout curto: os gatilhos da 0191 tomam lock em task_instances —
--   em horário de uso, aborta e tenta de novo em vez de enfileirar o time.
--
-- Usuários SIMULADOS via request.jwt.claims + set local role authenticated
-- (padrão da casa). Massa de teste criada DENTRO da transação (empresa nova,
-- templates e instâncias) — nada sobrevive ao rollback. Contagens usam DELTA
-- (antes/depois) porque os usuários reais podem ter atrasos próprios.
-- Asserts: raise exception 'Txx FALHOU: ...'.
-- =====================================================================

-- INÍCIO DOS TESTES
do $$
declare
  v_admin uuid; v_collab uuid; v_consultor uuid; v_other_consultor uuid;
  v_company uuid;
  v_tpl uuid; v_task uuid;            -- única, vencida (pendência)
  v_tpl2 uuid; v_task2 uuid;          -- única, vencida (p/ trava de due_at)
  v_tpl_daily uuid; v_task_daily uuid; -- padrão diária, vencida
  v_claims_collab text; v_claims_admin text; v_claims_cons text; v_claims_other text;
  v_j uuid;
  base_p bigint; base_a bigint; base_r bigint; base_c bigint;
  n_p bigint; n_a bigint; n_r bigint; n_c bigint;
  v_old_due timestamptz; v_new_due timestamptz;
  v_n bigint;
  v_ok boolean;
begin
  -- ------------------------------------------------------------------
  -- Setup (como postgres; rollback desfaz tudo)
  -- ------------------------------------------------------------------
  select id into v_admin from profiles where role = 'admin' limit 1;
  select id into v_collab from profiles where role = 'colaborador' limit 1;
  select id into v_consultor from profiles where role = 'consultor' limit 1;
  select id into v_other_consultor from profiles
   where role = 'consultor' and id <> v_consultor limit 1;
  if v_admin is null or v_collab is null or v_consultor is null then
    raise exception 'SETUP FALHOU: faltam perfis (admin/colaborador/consultor).';
  end if;

  insert into companies (name) values ('ZZZ Teste 0190 (rollback)')
    returning id into v_company;
  insert into company_consultants (company_id, consultant_id)
    values (v_company, v_consultor);

  -- Criar o template JÁ GERA a ocorrência de hoje (gatilho da casa) — usamos
  -- a gerada e recuamos o due_at com o GUC de sistema (sem motivo/histórico).
  -- IMPORTANTE: o GUC é desligado logo depois, senão mascara o T9.
  perform set_config('app.due_change_system', 'on', true);

  -- Única vencida há 2 dias (gera pendência).
  insert into task_templates (company_id, collaborator_id, created_by, title, kind)
    values (v_company, v_collab, v_admin, 'T0190 unica', 'unica')
    returning id into v_tpl;
  select id into v_task from task_instances where template_id = v_tpl limit 1;
  if v_task is null then
    insert into task_instances (template_id, company_id, collaborator_id, title, status, task_date, due_at)
      values (v_tpl, v_company, v_collab, 'T0190 unica',
              'a_fazer', (now() at time zone 'America/Sao_Paulo')::date, now() - interval '2 days')
      returning id into v_task;
  else
    update task_instances set due_at = now() - interval '2 days' where id = v_task;
  end if;

  -- Segunda única vencida (para a trava de due_at e o cancelamento).
  insert into task_templates (company_id, collaborator_id, created_by, title, kind)
    values (v_company, v_collab, v_admin, 'T0190 unica B', 'unica')
    returning id into v_tpl2;
  select id into v_task2 from task_instances where template_id = v_tpl2 limit 1;
  if v_task2 is null then
    insert into task_instances (template_id, company_id, collaborator_id, title, status, task_date, due_at)
      values (v_tpl2, v_company, v_collab, 'T0190 unica B',
              'a_fazer', (now() at time zone 'America/Sao_Paulo')::date, now() - interval '1 day')
      returning id into v_task2;
  else
    update task_instances set due_at = now() - interval '1 day' where id = v_task2;
  end if;

  -- Padrão diária vencida: NÃO pede justificativa, mas conta como atraso.
  insert into task_templates (company_id, collaborator_id, created_by, title, kind, from_standard)
    values (v_company, v_collab, v_admin, 'T0190 diaria', 'diaria', true)
    returning id into v_tpl_daily;
  select id into v_task_daily from task_instances where template_id = v_tpl_daily limit 1;
  if v_task_daily is null then
    insert into task_instances (template_id, company_id, collaborator_id, title, status, task_date, due_at)
      values (v_tpl_daily, v_company, v_collab, 'T0190 diaria',
              'a_fazer', (now() at time zone 'America/Sao_Paulo')::date, now() - interval '3 hours')
      returning id into v_task_daily;
  else
    update task_instances set due_at = now() - interval '3 hours' where id = v_task_daily;
  end if;

  -- Desliga o GUC de sistema (o T9 depende disso).
  perform set_config('app.due_change_system', '', true);

  v_claims_collab := json_build_object('sub', v_collab, 'role', 'authenticated')::text;
  v_claims_admin  := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  v_claims_cons   := json_build_object('sub', v_consultor, 'role', 'authenticated')::text;
  v_claims_other  := case when v_other_consultor is null then null
                     else json_build_object('sub', v_other_consultor, 'role', 'authenticated')::text end;

  -- Linha de base ANTES da massa de teste não dá: a massa já foi criada.
  -- Então a base é o estado ATUAL MENOS o que sabemos ter criado (2 pendências
  -- de únicas vencidas; a diária não conta como pendência).
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select pendentes, aguardando, reprogramadas, concluidas
    into base_p, base_a, base_r, base_c from late_counts('mine');
  execute 'reset role';

  -- T1: as duas únicas vencidas são pendência; a diária NÃO.
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select count(*) into v_n from late_list('mine', 'pendentes')
    where id in (v_task, v_task2, v_task_daily);
  execute 'reset role';
  if v_n <> 2 then
    raise exception 'T1 FALHOU: esperava 2 pendencias de teste (unicas), veio %', v_n;
  end if;

  -- T2: outro usuário não justifica (nem admin).
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    perform task_justify_late(v_task, 'tentativa de outro usuario');
    raise exception 'T2 FALHOU: admin conseguiu justificar tarefa de outro responsavel.';
  exception when others then
    if sqlerrm not like '%responsável atual%' then raise; end if;
  end;

  -- T2b: motivo vazio recusado.
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform task_justify_late(v_task, '   ');
    raise exception 'T2b FALHOU: motivo vazio aceito.';
  exception when others then
    if sqlerrm not like '%Informe o motivo do atraso%' then raise; end if;
  end;

  -- T3: responsável justifica; pendência vira "aguardando"; repetir recusa.
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform task_justify_late(v_task, 'cliente pediu para pausar a entrega');
  select pendentes, aguardando into n_p, n_a from late_counts('mine');
  execute 'reset role';
  if n_p <> base_p - 1 then raise exception 'T3 FALHOU: pendentes % (esperava %)', n_p, base_p - 1; end if;
  if n_a <> base_a + 1 then raise exception 'T3 FALHOU: aguardando % (esperava %)', n_a, base_a + 1; end if;
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform task_justify_late(v_task, 'de novo');
    raise exception 'T3 FALHOU: justificativa duplicada aceita.';
  exception when others then
    if sqlerrm not like '%não tem atraso pendente%' then raise; end if;
  end;
  select id into v_j from task_late_justifications
   where task_id = v_task and context = 'pendente';
  if v_j is null then raise exception 'T3 FALHOU: linha da justificativa nao gravada.'; end if;

  -- T4: consultor de OUTRA empresa não marca como vista; o da empresa marca.
  if v_claims_other is not null then
    begin
      perform set_config('request.jwt.claims', v_claims_other, true);
      execute 'set local role authenticated';
      perform task_justification_mark_seen(v_j);
      raise exception 'T4 FALHOU: consultor de outra empresa marcou como vista.';
    exception when others then
      if sqlerrm not like '%marcar como vista%' then raise; end if;
    end;
  end if;
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform task_justification_mark_seen(v_j);
  execute 'reset role';
  select (seen_by = v_consultor and seen_at is not null) into v_ok
    from task_late_justifications where id = v_j;
  if not v_ok then raise exception 'T4 FALHOU: seen_by/seen_at nao gravados.'; end if;

  -- T5: reprogramar depois do atraso — pendência some, vira "reprogramada",
  -- etiqueta de atraso permanece (late_since).
  select due_at into v_old_due from task_instances where id = v_task;
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform set_config('app.due_change_reason', 'teste 0190: reprogramacao', true);
  update task_instances set due_at = now() + interval '2 days' where id = v_task;
  execute 'reset role';
  select late_since is not null into v_ok from task_instances where id = v_task;
  if not v_ok then raise exception 'T5 FALHOU: late_since nao carimbado.'; end if;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select pendentes, reprogramadas into n_p, n_r from late_counts('mine');
  execute 'reset role';
  -- A justificada ja nao contava em pendentes (saiu no T3); reprogramar vira
  -- "reprogramada em andamento" e nao mexe em pendentes.
  if n_p <> base_p - 1 then raise exception 'T5 FALHOU: pendentes % (esperava %)', n_p, base_p - 1; end if;
  if n_r <> base_r + 1 then raise exception 'T5 FALHOU: reprogramadas % (esperava %)', n_r, base_r + 1; end if;

  -- T6: o novo prazo vence de novo → NOVA pendência (novo missed_due_at).
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform set_config('app.due_change_reason', 'teste 0190: antecipando p/ vencer', true);
  update task_instances set due_at = now() - interval '1 hour' where id = v_task;
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select pendentes into n_p from late_counts('mine');
  execute 'reset role';
  -- O novo prazo venceu: nasce OUTRA pendencia (missed_due_at novo) e a
  -- contagem volta ao patamar inicial.
  if n_p <> base_p then raise exception 'T6 FALHOU: nova pendencia nao nasceu (pendentes %, esperava %)', n_p, base_p; end if;

  -- T7 (0191): finalizar atrasada SEM justificativa do prazo atual é recusado;
  -- com p_late_reason, finaliza e grava context 'ao_finalizar'.
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform timer_finish(v_task, 'resumo de teste', false, 'resumo de teste', '[]'::jsonb);
    raise exception 'T7 FALHOU: finalizou atrasada sem motivo do atraso.';
  exception when others then
    if sqlerrm not like '%motivo do atraso%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform timer_finish(v_task, 'resumo de teste', false, 'resumo de teste', '[]'::jsonb,
                       'imprevisto com o cliente');
  execute 'reset role';
  select count(*) into v_n from task_late_justifications
   where task_id = v_task and context = 'ao_finalizar';
  if v_n <> 1 then raise exception 'T7 FALHOU: justificativa ao_finalizar nao gravada (%)', v_n; end if;
  select status = 'finalizada' into v_ok from task_instances where id = v_task;
  if not v_ok then raise exception 'T7 FALHOU: tarefa nao finalizada.'; end if;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select concluidas into n_c from late_counts('mine');
  execute 'reset role';
  if n_c <> base_c + 1 then raise exception 'T7 FALHOU: concluidas com atraso % (esperava %)', n_c, base_c + 1; end if;

  -- T8: padrão diária vencida finaliza SEM motivo (não pede justificativa).
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform timer_finish(v_task_daily, 'bom dia feito', false, 'bom dia feito', '[]'::jsonb);
  execute 'reset role';
  select status = 'finalizada' into v_ok from task_instances where id = v_task_daily;
  if not v_ok then raise exception 'T8 FALHOU: diaria nao finalizou sem motivo.'; end if;

  -- T9 (0191): colaborador NÃO muda o próprio due_at (mesmo com motivo);
  -- consultor da empresa muda.
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform set_config('app.due_change_reason', 'tentativa do colaborador', true);
    update task_instances set due_at = now() + interval '5 days' where id = v_task2;
    raise exception 'T9 FALHOU: colaborador alterou o proprio due_at.';
  exception when others then
    if sqlerrm not like '%Apenas admin ou consultor%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform set_config('app.due_change_reason', 'consultor reprogramando', true);
  update task_instances set due_at = now() + interval '5 days' where id = v_task2;
  execute 'reset role';
  select due_at > now() into v_ok from task_instances where id = v_task2;
  if not v_ok then raise exception 'T9 FALHOU: consultor nao conseguiu reprogramar.'; end if;
  -- Reprogramar COM pendencia aberta elimina a pendencia (vale so para o
  -- due_at atual): v_task finalizada (T7) + v_task2 reprogramada = 0 de teste.
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select pendentes into n_p from late_counts('mine');
  execute 'reset role';
  if n_p <> base_p - 2 then raise exception 'T9 FALHOU: pendencia nao sumiu ao reprogramar (pendentes %, esperava %)', n_p, base_p - 2; end if;

  -- T10: leitura das justificativas segue a visibilidade da tarefa.
  if v_claims_other is not null then
    perform set_config('request.jwt.claims', v_claims_other, true);
    execute 'set local role authenticated';
    select count(*) into v_n from task_late_justifications where task_id = v_task;
    execute 'reset role';
    if v_n <> 0 then raise exception 'T10 FALHOU: consultor de outra empresa leu justificativas (%).', v_n; end if;
  end if;
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from task_late_justifications where task_id = v_task;
  execute 'reset role';
  if v_n < 2 then raise exception 'T10 FALHOU: consultor da empresa nao leu as justificativas (%).', v_n; end if;

  -- T11: escopo 'team' recusado para colaborador.
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    select pendentes into v_n from late_counts('team');
    raise exception 'T11 FALHOU: colaborador acessou contagens do time.';
  exception when others then
    if sqlerrm not like '%restrito a admin e consultor%' then raise; end if;
  end;

  -- T12: cancelar tarefa (task_cancel). Colaborador não pode; sem motivo
  -- recusa; consultor cancela com motivo e o evento do histórico carrega o
  -- motivo e quem cancelou.
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform task_cancel(v_task2, 'tentativa do colaborador');
    raise exception 'T12 FALHOU: colaborador cancelou tarefa.';
  exception when others then
    if sqlerrm not like '%podem cancelar%' then raise; end if;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    perform task_cancel(v_task2, '   ');
    raise exception 'T12 FALHOU: cancelamento sem motivo aceito.';
  exception when others then
    if sqlerrm not like '%motivo do cancelamento%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform task_cancel(v_task2, 'cliente desistiu da entrega');
  execute 'reset role';
  select status = 'cancelada' into v_ok from task_instances where id = v_task2;
  if not v_ok then raise exception 'T12 FALHOU: tarefa nao cancelada.'; end if;
  select count(*) into v_n from company_events
   where company_id = v_company and event_type = 'tarefa_cancelada'
     and details->>'reason' = 'cliente desistiu da entrega'
     and details->>'by' = v_consultor::text
     and summary like '%cliente desistiu da entrega%';
  if v_n <> 1 then
    raise exception 'T12 FALHOU: evento tarefa_cancelada sem motivo/autor (%).', v_n;
  end if;

  raise notice 'TODOS OS TESTES (T1 a T12) PASSARAM.';
end $$;
