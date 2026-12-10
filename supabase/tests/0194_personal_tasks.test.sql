-- =====================================================================
-- Testes do espaço pessoal (0194) — begin/rollback, NADA é gravado.
-- =====================================================================
-- COMO RODAR (numa chamada única):
--   begin;
--   set local lock_timeout = '3s';
--   set local statement_timeout = '120s';
--   <conteúdo de 0194_personal_tasks.sql, se ainda não aplicada>
--   <este arquivo, a partir do "-- INÍCIO DOS TESTES">
--   rollback;
-- Usuários simulados via request.jwt.claims (padrão da casa). Contagens por
-- DELTA quando o usuário real pode ter dados. Asserts: raise exception.
-- =====================================================================

-- INÍCIO DOS TESTES
do $$
declare
  v_admin uuid; v_collab uuid; v_consultor uuid;
  v_company uuid;
  v_t1 uuid; v_t2 uuid; v_t3 uuid; v_lem uuid;
  v_i1 uuid; v_i2 uuid; v_i3 uuid;
  v_claims_collab text; v_claims_admin text; v_claims_cons text;
  v_n bigint; v_res text; v_ok boolean;
  -- 0196: reabrir, closed_at, pessoal_alterada, storage {dono}/{criador}/…
  v_other uuid; v_obj uuid; v_uuid text; v_claims_other text; v_due timestamptz;
begin
  -- ------------------------------------------------------------------
  -- Setup
  -- ------------------------------------------------------------------
  select id into v_admin from profiles where role = 'admin' limit 1;
  select id into v_collab from profiles where role = 'colaborador' limit 1;
  select id into v_consultor from profiles where role = 'consultor' limit 1;
  if v_admin is null or v_collab is null or v_consultor is null then
    raise exception 'SETUP FALHOU: faltam perfis.';
  end if;
  insert into companies (name) values ('ZZZ Teste 0194 (rollback)') returning id into v_company;

  v_claims_collab := json_build_object('sub', v_collab, 'role', 'authenticated')::text;
  v_claims_admin  := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  v_claims_cons   := json_build_object('sub', v_consultor, 'role', 'authenticated')::text;

  -- ------------------------------------------------------------------
  -- S1: consultor cria para si com checklist; progresso; conclui.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  v_t1 := personal_task_create('tarefa', v_consultor, 'P0194 minha tarefa',
            '<p>desc</p>', '[]'::jsonb, v_company, 'alta', now() + interval '1 day',
            null, array['item a','item b',' ']);
  select count(*) into v_n from personal_task_items where task_id = v_t1;
  if v_n <> 2 then raise exception 'S1 FALHOU: checklist com % itens (esperava 2, vazio fora).', v_n; end if;
  select id into v_i1 from personal_task_items where task_id = v_t1 and position = 1;
  perform personal_item_toggle(v_i1, true);
  select count(*) into v_n from personal_task_items
   where task_id = v_t1 and done_at is not null and done_by = v_consultor;
  if v_n <> 1 then raise exception 'S1 FALHOU: item marcado nao registrou done (%).', v_n; end if;
  perform personal_task_conclude(v_t1);
  execute 'reset role';
  select status, concluded_at is not null into v_res, v_ok from personal_tasks where id = v_t1;
  if v_res <> 'concluida' or not v_ok then raise exception 'S1 FALHOU: conclusao (% / %).', v_res, v_ok; end if;
  -- criar para si NAO gera notificacao
  select count(*) into v_n from notifications
   where type = 'pessoal_atribuida' and source_id = v_t1;
  if v_n <> 0 then raise exception 'S1 FALHOU: criar para si notificou (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S2: colaborador cria para o consultor -> sino; visibilidade (RLS).
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t2 := personal_task_create('tarefa', v_consultor, 'P0194 atribuida',
            null, '[]'::jsonb, null, 'media', now() + interval '2 days', null, null);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type = 'pessoal_atribuida' and user_id = v_consultor
     and source_type = 'personal_task' and source_id = v_t2 and actor_id = v_collab;
  if v_n <> 1 then raise exception 'S2 FALHOU: sino da atribuicao ausente (%).', v_n; end if;
  -- dono ve
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id = v_t2;
  execute 'reset role';
  if v_n <> 1 then raise exception 'S2 FALHOU: dono nao ve.'; end if;
  -- criador ve
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id = v_t2;
  execute 'reset role';
  if v_n <> 1 then raise exception 'S2 FALHOU: criador nao ve.'; end if;

  -- ------------------------------------------------------------------
  -- S3: terceiro interno NAO ve nem mexe (consultor cria para si; o
  -- colaborador fica de fora).
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_consultor, 'P0194 privada',
            null, '[]'::jsonb, null, 'baixa', null, null, array['x']);
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id = v_t3;
  if v_n <> 0 then raise exception 'S3 FALHOU: terceiro viu a tarefa (%).', v_n; end if;
  select count(*) into v_n from personal_task_items where task_id = v_t3;
  if v_n <> 0 then raise exception 'S3 FALHOU: terceiro viu a checklist (%).', v_n; end if;
  begin
    perform personal_task_update(v_t3, 'invasao', null, '[]'::jsonb, null, 'media', null, null);
    raise exception 'S3 FALHOU: terceiro editou.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  execute 'reset role';

  -- ------------------------------------------------------------------
  -- S4: papeis da permissao: criador nao conclui; dono nao cancela;
  -- criador cancela; dono conclui; admin tudo.
  -- ------------------------------------------------------------------
  -- v_t2: criador = colaborador, dono = consultor
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform personal_task_conclude(v_t2);
    raise exception 'S4 FALHOU: criador concluiu.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    perform personal_task_cancel(v_t2, 'tentativa');
    raise exception 'S4 FALHOU: dono cancelou.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  -- dono edita e conclui
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform personal_task_update(v_t2, 'P0194 atribuida v2', null, '[]'::jsonb,
            v_company, 'alta', now() + interval '3 days', null);
  perform personal_task_conclude(v_t2);
  execute 'reset role';
  select status into v_res from personal_tasks where id = v_t2;
  if v_res <> 'concluida' then raise exception 'S4 FALHOU: dono nao concluiu (%).', v_res; end if;
  -- criador cancela a dele propria (t3 e do consultor; cria outra p/ cancelar)
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_n := 0;
  v_t3 := personal_task_create('tarefa', v_consultor, 'P0194 para cancelar',
            null, '[]'::jsonb, null, 'media', null, null, null);
  perform personal_task_cancel(v_t3, 'mudou a prioridade');
  execute 'reset role';
  select status into v_res from personal_tasks where id = v_t3;
  if v_res <> 'cancelada' then raise exception 'S4 FALHOU: criador nao cancelou (%).', v_res; end if;
  select (cancel_reason = 'mudou a prioridade') into v_ok from personal_tasks where id = v_t3;
  if not v_ok then raise exception 'S4 FALHOU: motivo do cancelamento nao gravou.'; end if;
  -- item fechado nao edita mais
  begin
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    perform personal_task_update(v_t2, 'nao pode', null, '[]'::jsonb, null, 'media', null, null);
    raise exception 'S4 FALHOU: editou tarefa concluida.';
  exception when others then
    if sqlerrm not like '%Só itens abertos%' then raise; end if;
  end;
  -- admin conclui/cancela/edita qualquer: cria uma do colaborador p/ si
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_collab, 'P0194 admin manda',
            null, '[]'::jsonb, null, 'media', null, null, null);
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_update(v_t3, 'P0194 admin mandou', null, '[]'::jsonb, null, 'baixa', null, null);
  perform personal_task_conclude(v_t3);
  select count(*) into v_n from personal_tasks where id = v_t3; -- admin ve tudo
  execute 'reset role';
  if v_n <> 1 then raise exception 'S4 FALHOU: admin nao viu.'; end if;
  select status into v_res from personal_tasks where id = v_t3;
  if v_res <> 'concluida' then raise exception 'S4 FALHOU: admin nao concluiu (%).', v_res; end if;

  -- ------------------------------------------------------------------
  -- S5: lembrete: exige data/hora; sem checklist; rotina avisa UMA vez.
  -- ------------------------------------------------------------------
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    v_lem := personal_task_create('lembrete', v_collab, 'P0194 sem hora',
              null, '[]'::jsonb, null, 'media', null, null, null);
    raise exception 'S5 FALHOU: lembrete sem hora passou.';
  exception when others then
    if sqlerrm not like '%data e a hora do lembrete%' then raise; end if;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    v_lem := personal_task_create('lembrete', v_collab, 'P0194 com itens',
              null, '[]'::jsonb, null, 'media', null, now(), array['a']);
    raise exception 'S5 FALHOU: lembrete com checklist passou.';
  exception when others then
    if sqlerrm not like '%não tem checklist%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_lem := personal_task_create('lembrete', v_collab, 'P0194 lembrete',
            null, '[]'::jsonb, null, 'media', null, now() - interval '1 minute', null);
  begin
    v_i1 := personal_item_add(v_lem, 'nao pode');
    raise exception 'S5 FALHOU: item em lembrete passou.';
  exception when others then
    if sqlerrm not like '%não tem checklist%' then raise; end if;
  end;
  execute 'reset role';
  select personal_reminders_scan() into v_n;
  if v_n < 1 then raise exception 'S5 FALHOU: rotina nao pegou o lembrete (%).', v_n; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_lembrete' and user_id = v_collab and source_id = v_lem;
  if v_n <> 1 then raise exception 'S5 FALHOU: sino do lembrete (%).', v_n; end if;
  select personal_reminders_scan() into v_n; -- nao repete
  select count(*) into v_n from notifications
   where type = 'pessoal_lembrete' and user_id = v_collab and source_id = v_lem;
  if v_n <> 1 then raise exception 'S5 FALHOU: lembrete repetiu (%).', v_n; end if;
  -- remarcar o lembrete re-arma o aviso
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_update(v_lem, 'P0194 lembrete', null, '[]'::jsonb, null,
            'media', null, now() - interval '30 seconds');
  execute 'reset role';
  select personal_reminders_scan() into v_n;
  select count(*) into v_n from notifications
   where type = 'pessoal_lembrete' and user_id = v_collab and source_id = v_lem;
  if v_n <> 2 then raise exception 'S5 FALHOU: remarcado nao avisou de novo (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S6: checklist completa: add/update/reorder/delete por dono e criador.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_consultor, 'P0194 checklist',
            null, '[]'::jsonb, null, 'media', null, null, array['um','dois']);
  v_i3 := personal_item_add(v_t3, 'tres'); -- criador acrescenta
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select id into v_i1 from personal_task_items where task_id = v_t3 and position = 1;
  select id into v_i2 from personal_task_items where task_id = v_t3 and position = 2;
  perform personal_item_update(v_i1, 'um editado');      -- dono edita
  perform personal_item_reorder(v_t3, array[v_i3, v_i1, v_i2]); -- dono reordena
  perform personal_item_delete(v_i2);                     -- dono apaga
  execute 'reset role';
  select count(*) into v_n from personal_task_items where task_id = v_t3;
  if v_n <> 2 then raise exception 'S6 FALHOU: delete nao saiu (%).', v_n; end if;
  select position into v_n from personal_task_items where id = v_i3;
  if v_n <> 1 then raise exception 'S6 FALHOU: reorder nao valeu (pos %).', v_n; end if;
  select (content = 'um editado') into v_ok from personal_task_items where id = v_i1;
  if not v_ok then raise exception 'S6 FALHOU: edicao de item nao valeu.'; end if;

  -- ------------------------------------------------------------------
  -- S7: sem escrita direta nas tabelas para authenticated.
  -- ------------------------------------------------------------------
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    insert into personal_tasks (kind, owner_id, created_by, title)
    values ('tarefa', v_admin, v_admin, 'direto');
    raise exception 'S7 FALHOU: authenticated inseriu direto.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    delete from personal_task_items where true;
    raise exception 'S7 FALHOU: authenticated deletou itens direto.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    update personal_tasks set title = 'x' where true;
    raise exception 'S7 FALHOU: authenticated atualizou direto.';
  exception when insufficient_privilege then null;
  end;

  -- ------------------------------------------------------------------
  -- S8: validações de entrada.
  -- ------------------------------------------------------------------
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    v_t3 := personal_task_create('tarefa', v_collab, '   ', null, '[]'::jsonb,
              null, 'media', null, null, null);
    raise exception 'S8 FALHOU: titulo vazio passou.';
  exception when others then
    if sqlerrm not like '%Informe o título%' then raise; end if;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    v_t3 := personal_task_create('tarefa', v_collab, 'x', null, '[]'::jsonb,
              gen_random_uuid(), 'media', null, null, null);
    raise exception 'S8 FALHOU: empresa inexistente passou.';
  exception when others then
    if sqlerrm not like '%Empresa não encontrada%' then raise; end if;
  end;
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    v_t3 := personal_task_create('tarefa', gen_random_uuid(), 'x', null, '[]'::jsonb,
              null, 'media', null, null, null);
    raise exception 'S8 FALHOU: dono inexistente passou.';
  exception when others then
    if sqlerrm not like '%responsável interno%' then raise; end if;
  end;

  -- ------------------------------------------------------------------
  -- S9 (0195): qualquer interno lista as pessoas internas; sem 'pending'.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_people_options();
  if v_n < 3 then raise exception 'S9 FALHOU: lista com % pessoas (esperava >= 3).', v_n; end if;
  select count(*) into v_n from personal_people_options() o where o.role = 'pending';
  execute 'reset role';
  if v_n <> 0 then raise exception 'S9 FALHOU: pending na lista (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S10 (0196): reabrir. Dono reabre o que concluiu; criador reabre o que
  -- cancelou; o avesso falha; aberta não reabre; admin reabre tudo.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t2 := personal_task_create('tarefa', v_consultor, 'P0196 reabrir concluida',
            null, '[]'::jsonb, null, 'media', now() + interval '1 day', null, null);
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform personal_task_conclude(v_t2);
  execute 'reset role';
  begin
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    perform personal_task_reopen(v_t2);
    raise exception 'S10 FALHOU: criador reabriu concluída.';
  exception when others then
    if sqlerrm not like '%Sem permissão para reabrir%' then raise; end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform personal_task_reopen(v_t2);
  execute 'reset role';
  select status, (concluded_at is null) into v_res, v_ok from personal_tasks where id = v_t2;
  if v_res <> 'aberta' or not v_ok then
    raise exception 'S10 FALHOU: dono nao reabriu concluida (% / concluded_null=%).', v_res, v_ok;
  end if;
  begin
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    perform personal_task_reopen(v_t2);
    raise exception 'S10 FALHOU: reabriu item ja aberto.';
  exception when others then
    if sqlerrm not like '%já está aberto%' then raise; end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_consultor, 'P0196 reabrir cancelada',
            null, '[]'::jsonb, null, 'media', null, null, null);
  perform personal_task_cancel(v_t3, 'engano');
  execute 'reset role';
  begin
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    perform personal_task_reopen(v_t3);
    raise exception 'S10 FALHOU: dono reabriu cancelada.';
  exception when others then
    if sqlerrm not like '%Sem permissão para reabrir%' then raise; end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_reopen(v_t3);
  execute 'reset role';
  select status, (cancel_reason is null and cancelled_at is null) into v_res, v_ok
    from personal_tasks where id = v_t3;
  if v_res <> 'aberta' or not v_ok then
    raise exception 'S10 FALHOU: criador nao reabriu cancelada (% / limpo=%).', v_res, v_ok;
  end if;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_cancel(v_t3, 'de novo');
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_reopen(v_t3);
  execute 'reset role';
  select status into v_res from personal_tasks where id = v_t3;
  if v_res <> 'aberta' then raise exception 'S10 FALHOU: admin nao reabriu (%).', v_res; end if;

  -- ------------------------------------------------------------------
  -- S11 (0196): closed_at = coalesce(concluded_at, cancelled_at); null se aberta.
  -- ------------------------------------------------------------------
  -- v_t1 foi concluida na S1.
  select (closed_at is not distinct from concluded_at and closed_at is not null)
    into v_ok from personal_tasks where id = v_t1;
  if not v_ok then raise exception 'S11 FALHOU: closed_at da concluida.'; end if;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_collab, 'P0196 closed cancel',
            null, '[]'::jsonb, null, 'media', null, null, null);
  perform personal_task_cancel(v_t3, null);
  execute 'reset role';
  select (closed_at is not distinct from cancelled_at and closed_at is not null)
    into v_ok from personal_tasks where id = v_t3;
  if not v_ok then raise exception 'S11 FALHOU: closed_at da cancelada.'; end if;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_collab, 'P0196 closed open',
            null, '[]'::jsonb, null, 'media', null, null, null);
  execute 'reset role';
  select (closed_at is null) into v_ok from personal_tasks where id = v_t3;
  if not v_ok then raise exception 'S11 FALHOU: aberta com closed_at.'; end if;

  -- ------------------------------------------------------------------
  -- S12 (0196): aviso ao dono quando OUTRO muda prazo/lembrete ou cancela;
  -- edicao do proprio dono nao avisa; mudar so o titulo nao avisa.
  -- ------------------------------------------------------------------
  v_due := now() + interval '2 days';
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t2 := personal_task_create('tarefa', v_consultor, 'P0196 aviso',
            null, '[]'::jsonb, null, 'media', now() + interval '1 day', null, null);
  -- criador muda o PRAZO -> dono avisado
  perform personal_task_update(v_t2, 'P0196 aviso', null, '[]'::jsonb, null, 'media', v_due, null);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_consultor
     and source_id = v_t2 and actor_id = v_collab;
  if v_n <> 1 then raise exception 'S12 FALHOU: prazo mudado nao avisou o dono (%).', v_n; end if;
  -- criador muda SO o titulo (mesmo prazo) -> nao avisa de novo
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_update(v_t2, 'P0196 aviso titulo', null, '[]'::jsonb, null, 'media', v_due, null);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_consultor and source_id = v_t2;
  if v_n <> 1 then raise exception 'S12 FALHOU: mudar so o titulo avisou (%).', v_n; end if;
  -- DONO muda o proprio prazo -> nao avisa ninguem
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform personal_task_update(v_t2, 'P0196 aviso titulo', null, '[]'::jsonb, null, 'media',
            now() + interval '5 days', null);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and source_id = v_t2;
  if v_n <> 1 then raise exception 'S12 FALHOU: dono editando avisou (%).', v_n; end if;
  -- criador CANCELA -> dono avisado (agora 2)
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_cancel(v_t2, 'nao vai mais');
  execute 'reset role';
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_consultor and source_id = v_t2;
  if v_n <> 2 then raise exception 'S12 FALHOU: cancelamento por outro nao avisou (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S13 (0196): arquivo em {dono}/{criador}/{uuid}/f — dono, criador e admin
  -- veem; um terceiro nao. (storage.objects, com RLS; inserimos a linha como
  -- role privilegiado e consultamos sob cada claim.)
  -- ------------------------------------------------------------------
  select id into v_other from profiles
   where role <> 'pending' and id not in (v_admin, v_collab, v_consultor) limit 1;
  if v_other is null then
    raise notice 'S13/S14 PULADOS: sem 4o perfil interno para o teste de terceiro.';
  else
    v_claims_other := json_build_object('sub', v_other, 'role', 'authenticated')::text;
    v_uuid := gen_random_uuid()::text;
    insert into storage.objects (bucket_id, name, owner_id)
    values ('personal-files',
            v_consultor::text || '/' || v_collab::text || '/' || v_uuid || '/f.png',
            v_collab::text)
    returning id into v_obj;
    perform set_config('request.jwt.claims', v_claims_cons, true);
    execute 'set local role authenticated';
    select count(*) into v_n from storage.objects where id = v_obj;
    execute 'reset role';
    if v_n <> 1 then raise exception 'S13 FALHOU: dono nao ve o arquivo.'; end if;
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    select count(*) into v_n from storage.objects where id = v_obj;
    execute 'reset role';
    if v_n <> 1 then raise exception 'S13 FALHOU: criador nao ve o arquivo do dono.'; end if;
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    select count(*) into v_n from storage.objects where id = v_obj;
    execute 'reset role';
    if v_n <> 1 then raise exception 'S13 FALHOU: admin nao ve o arquivo.'; end if;
    perform set_config('request.jwt.claims', v_claims_other, true);
    execute 'set local role authenticated';
    select count(*) into v_n from storage.objects where id = v_obj;
    execute 'reset role';
    if v_n <> 0 then raise exception 'S13 FALHOU: terceiro viu o arquivo (%).', v_n; end if;

    -- ----------------------------------------------------------------
    -- S14 (0196): upload restrito. Criador sobe em {dono}/{criador}/…; nao
    -- sobe mascarando outro no 2o segmento; terceiro nao sobe.
    -- ----------------------------------------------------------------
    perform set_config('request.jwt.claims', v_claims_collab, true);
    execute 'set local role authenticated';
    insert into storage.objects (bucket_id, name, owner_id)
    values ('personal-files',
            v_consultor::text || '/' || v_collab::text || '/' || gen_random_uuid()::text || '/ok.png',
            v_collab::text);
    execute 'reset role';
    begin
      perform set_config('request.jwt.claims', v_claims_collab, true);
      execute 'set local role authenticated';
      insert into storage.objects (bucket_id, name, owner_id)
      values ('personal-files',
              v_consultor::text || '/' || v_admin::text || '/' || gen_random_uuid()::text || '/x.png',
              v_collab::text);
      raise exception 'S14 FALHOU: subiu mascarando outro criador.';
    exception when insufficient_privilege then null;
    end;
    execute 'reset role';
    begin
      perform set_config('request.jwt.claims', v_claims_other, true);
      execute 'set local role authenticated';
      insert into storage.objects (bucket_id, name, owner_id)
      values ('personal-files',
              v_consultor::text || '/' || v_collab::text || '/' || gen_random_uuid()::text || '/x.png',
              v_other::text);
      raise exception 'S14 FALHOU: terceiro subiu na pasta alheia.';
    exception when insufficient_privilege then null;
    end;
    execute 'reset role';
  end if;

  -- ------------------------------------------------------------------
  -- S15 (0197): reabrir avisa o DONO quando quem reabre não é ele;
  -- reabertura do próprio dono não avisa. (Isola o aviso por titulo
  -- 'Item reaberto%' — cancelar gera 'Item cancelado%' na mesma fonte.)
  -- ------------------------------------------------------------------
  -- criador reabre um cancelado do dono -> dono avisado
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t2 := personal_task_create('tarefa', v_consultor, 'P0197 reabrir aviso',
            null, '[]'::jsonb, null, 'media', null, null, null);
  perform personal_task_cancel(v_t2, 'engano');
  perform personal_task_reopen(v_t2);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type='pessoal_alterada' and user_id=v_consultor and source_id=v_t2
     and actor_id=v_collab and title like 'Item reaberto%';
  if v_n <> 1 then raise exception 'S15 FALHOU: criador reabrindo nao avisou o dono (%).', v_n; end if;
  -- dono reabre o proprio concluido -> nao avisa
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_consultor, 'P0197 dono reabre',
            null, '[]'::jsonb, null, 'media', null, null, null);
  perform personal_task_conclude(v_t3);
  perform personal_task_reopen(v_t3);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type='pessoal_alterada' and source_id=v_t3 and title like 'Item reaberto%';
  if v_n <> 0 then raise exception 'S15 FALHOU: dono reabrindo o proprio avisou (%).', v_n; end if;
  -- admin reabre um concluido de outro -> dono avisado
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t3 := personal_task_create('tarefa', v_collab, 'P0197 admin reabre',
            null, '[]'::jsonb, null, 'media', null, null, null);
  perform personal_task_conclude(v_t3);
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_reopen(v_t3);
  execute 'reset role';
  select count(*) into v_n from notifications
   where type='pessoal_alterada' and user_id=v_collab and source_id=v_t3
     and actor_id=v_admin and title like 'Item reaberto%';
  if v_n <> 1 then raise exception 'S15 FALHOU: admin reabrindo nao avisou o dono (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S16 (0198): ordem manual. Reorder grava 1..N na ordem recebida; id de
  -- item alheio é IGNORADO (não estoura nem muda); item fechado é ignorado.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t1 := personal_task_create('tarefa', v_collab, 'P0198 ordem A',
            null, '[]'::jsonb, null, 'media', null, null, null);
  v_t2 := personal_task_create('tarefa', v_collab, 'P0198 ordem B',
            null, '[]'::jsonb, null, 'media', null, null, null);
  v_t3 := personal_task_create('tarefa', v_collab, 'P0198 ordem C',
            null, '[]'::jsonb, null, 'media', null, null, null);
  -- nova ordem: C, A, B
  perform personal_task_reorder(array[v_t3, v_t1, v_t2]);
  execute 'reset role';
  select sort_order into v_n from personal_tasks where id = v_t3;
  if v_n <> 1 then raise exception 'S16 FALHOU: C deveria ser 1 (%).', v_n; end if;
  select sort_order into v_n from personal_tasks where id = v_t1;
  if v_n <> 2 then raise exception 'S16 FALHOU: A deveria ser 2 (%).', v_n; end if;
  select sort_order into v_n from personal_tasks where id = v_t2;
  if v_n <> 3 then raise exception 'S16 FALHOU: B deveria ser 3 (%).', v_n; end if;
  -- item de OUTRA pessoa no meio da lista: ignorado (a ordem dele não muda)
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  v_lem := personal_task_create('tarefa', v_consultor, 'P0198 alheia',
            null, '[]'::jsonb, null, 'media', null, null, null);
  execute 'reset role';
  select sort_order into v_n from personal_tasks where id = v_lem;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_reorder(array[v_t1, v_lem, v_t2, v_t3]);
  execute 'reset role';
  select (sort_order = v_n) into v_ok from personal_tasks where id = v_lem;
  if not v_ok then raise exception 'S16 FALHOU: reorder mexeu em item alheio.'; end if;
  select sort_order into v_n from personal_tasks where id = v_t1;
  if v_n <> 1 then raise exception 'S16 FALHOU: A deveria ser 1 (%).', v_n; end if;
  select sort_order into v_n from personal_tasks where id = v_t3;
  if v_n <> 4 then raise exception 'S16 FALHOU: C deveria ser 4 (%).', v_n; end if;
  -- item FECHADO é ignorado (a ordem gravada dele fica como estava)
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_conclude(v_t3);
  perform personal_task_reorder(array[v_t3, v_t2, v_t1]);
  execute 'reset role';
  select sort_order into v_n from personal_tasks where id = v_t3;
  if v_n <> 4 then raise exception 'S16 FALHOU: fechada mudou de ordem (%).', v_n; end if;
  select sort_order into v_n from personal_tasks where id = v_t2;
  if v_n <> 2 then raise exception 'S16 FALHOU: B deveria ser 2 (%).', v_n; end if;
  select sort_order into v_n from personal_tasks where id = v_t1;
  if v_n <> 3 then raise exception 'S16 FALHOU: A deveria ser 3 (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- S17 (0199): três criações seguidas NÃO empatam; cada nova entra no
  -- topo do espaço do dono (sort_order estritamente menor que a anterior).
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t1 := personal_task_create('tarefa', v_collab, 'P0199 primeira',
            null, '[]'::jsonb, null, 'media', null, null, null);
  v_t2 := personal_task_create('tarefa', v_collab, 'P0199 segunda',
            null, '[]'::jsonb, null, 'media', null, null, null);
  v_t3 := personal_task_create('tarefa', v_collab, 'P0199 terceira',
            null, '[]'::jsonb, null, 'media', null, null, null);
  execute 'reset role';
  select count(distinct sort_order) into v_n
    from personal_tasks where id in (v_t1, v_t2, v_t3);
  if v_n <> 3 then raise exception 'S17 FALHOU: criações empataram (% distintos).', v_n; end if;
  select ((select sort_order from personal_tasks where id = v_t3)
        < (select sort_order from personal_tasks where id = v_t2)
    and (select sort_order from personal_tasks where id = v_t2)
        < (select sort_order from personal_tasks where id = v_t1))
    into v_ok;
  if not v_ok then raise exception 'S17 FALHOU: nova criação não entrou no topo.'; end if;

  raise notice 'TODOS OS TESTES (S1 a S17) PASSARAM.';
end $$;
