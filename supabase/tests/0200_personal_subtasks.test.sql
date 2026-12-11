-- =====================================================================
-- Testes de subtarefas do Pessoal (0200+0201+0202) — begin/rollback,
-- NADA gravado.
-- =====================================================================
-- COMO RODAR (numa chamada única):
--   begin;
--   set local lock_timeout = '3s';
--   set local statement_timeout = '120s';
--   <0200_personal_subtasks_core.sql, se ainda não aplicada>
--   <0202_personal_reopen_subtasks.sql, se ainda não aplicada>  -- T14
--   <0201_personal_visibility_swap.sql>  -- T8/T12 PRECISAM dela; no ensaio
--                                        -- ela entra e sai com o rollback
--   <este arquivo, a partir do "-- INÍCIO DOS TESTES">
--   rollback;
-- Usuários simulados via request.jwt.claims (padrão da casa). Asserts:
-- raise exception. Papéis: admin, colaborador (participante), consultor
-- (time da empresa via company_consultants) e um 4º interno (terceiro).
-- =====================================================================

-- INÍCIO DOS TESTES
do $$
declare
  v_admin uuid; v_collab uuid; v_cons uuid; v_other uuid;
  v_claims_admin text; v_claims_collab text; v_claims_cons text; v_claims_other text;
  v_company uuid; v_company2 uuid;
  m1 uuid; s1 uuid; l1 uuid;
  m2 uuid; s2a uuid; s2b uuid;
  m3 uuid; s3 uuid;
  m4 uuid; s4 uuid;
  m8 uuid; s8a uuid; s8b uuid; s8c uuid; m9 uuid; v_item uuid;
  m8b uuid; s8d uuid;
  m14 uuid; s14a uuid; s14b uuid;
  v_n bigint; v_res text; v_ok boolean;
  v_uuid text; v_obj uuid; v_obj2 uuid; v_path text; v_path2 text;
  v_paths text[];
  r record;
  v_t0 timestamptz;
begin
  -- ------------------------------------------------------------------
  -- Setup: perfis, empresas de teste, consultor vinculado à empresa.
  -- ------------------------------------------------------------------
  select id into v_admin from profiles where role = 'admin' limit 1;
  select id into v_collab from profiles where role = 'colaborador' limit 1;
  select id into v_cons from profiles where role = 'consultor' limit 1;
  select id into v_other from profiles
   where role <> 'pending' and id not in (v_admin, v_collab, v_cons) limit 1;
  if v_admin is null or v_collab is null or v_cons is null or v_other is null then
    raise exception 'SETUP FALHOU: faltam perfis (admin/colaborador/consultor/4º interno).';
  end if;
  insert into companies (name) values ('ZZZ Teste 0200 (rollback)') returning id into v_company;
  insert into companies (name) values ('ZZZ Teste 0200 B (rollback)') returning id into v_company2;
  -- consultor é TIME da empresa (sem ser dono nem criador de nada)
  insert into company_consultants (company_id, consultant_id) values (v_company, v_cons);
  -- garantia: o 4º perfil NÃO pode ser do time (empresas recém-criadas não
  -- têm vínculos nem tarefas; nada a fazer).

  v_claims_admin  := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  v_claims_collab := json_build_object('sub', v_collab, 'role', 'authenticated')::text;
  v_claims_cons   := json_build_object('sub', v_cons, 'role', 'authenticated')::text;
  v_claims_other  := json_build_object('sub', v_other, 'role', 'authenticated')::text;

  -- ------------------------------------------------------------------
  -- T1: um nível só — subtarefa não tem subtarefas.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  m1 := personal_task_create('tarefa', v_admin, 'T0200 mae 1',
          null, '[]'::jsonb, v_company, 'media', null, null, null);
  s1 := personal_subtask_create(m1, v_admin, 'T0200 sub 1');
  begin
    perform personal_subtask_create(s1, v_admin, 'T0200 sub de sub');
    raise exception 'T1 FALHOU: criou subtarefa de subtarefa.';
  exception when others then
    if sqlerrm not like '%não tem subtarefas%' then raise; end if;
  end;
  execute 'reset role';
  select (parent_id = m1 and company_id = v_company and status = 'aberta')
    into v_ok from personal_tasks where id = s1;
  if not v_ok then raise exception 'T1 FALHOU: subtarefa sem mae/empresa/aberta.'; end if;

  -- ------------------------------------------------------------------
  -- T2: lembrete não tem subtarefas nem é subtarefa.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  l1 := personal_task_create('lembrete', v_admin, 'T0200 lembrete',
          null, '[]'::jsonb, null, 'media', null, now() + interval '1 day', null);
  begin
    perform personal_subtask_create(l1, v_admin, 'T0200 sub de lembrete');
    raise exception 'T2 FALHOU: lembrete ganhou subtarefa.';
  exception when others then
    if sqlerrm not like '%Lembrete não tem subtarefas%' then raise; end if;
  end;
  execute 'reset role';
  -- trigger barra lembrete COMO subtarefa mesmo por insert direto
  begin
    insert into personal_tasks (kind, owner_id, created_by, title, remind_at, parent_id)
    values ('lembrete', v_admin, v_admin, 'T0200 invasor', now() + interval '1 day', m1);
    raise exception 'T2 FALHOU: insert direto criou lembrete-subtarefa.';
  exception when others then
    if sqlerrm not like '%Subtarefa não pode ser lembrete%' then raise; end if;
  end;

  -- ------------------------------------------------------------------
  -- T3: empresa herdada e propagada; subtarefa não troca de empresa.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  -- mae troca para SEM empresa -> a subtarefa acompanha
  perform personal_task_update(m1, 'T0200 mae 1', null, '[]'::jsonb, null, 'media', null, null);
  execute 'reset role';
  select (company_id is null) into v_ok from personal_tasks where id = s1;
  if not v_ok then raise exception 'T3 FALHOU: mae sem empresa, sub manteve empresa.'; end if;
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  -- mae volta para a empresa -> propaga de novo
  perform personal_task_update(m1, 'T0200 mae 1', null, '[]'::jsonb, v_company, 'media', null, null);
  -- tentar dar OUTRA empresa à subtarefa: ignorado (herdada)
  perform personal_task_update(s1, 'T0200 sub 1', null, '[]'::jsonb, v_company2, 'media', null, null);
  execute 'reset role';
  select (company_id = v_company) into v_ok from personal_tasks where id = s1;
  if not v_ok then raise exception 'T3 FALHOU: subtarefa trocou de empresa.'; end if;

  -- ------------------------------------------------------------------
  -- T4: primeira subtarefa em andamento põe a mãe ABERTA em andamento.
  -- ------------------------------------------------------------------
  select status into v_res from personal_tasks where id = m1;
  if v_res <> 'aberta' then raise exception 'T4 SETUP: mae deveria estar aberta (%).', v_res; end if;
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_set_status(s1, 'em_andamento');
  execute 'reset role';
  select status into v_res from personal_tasks where id = m1;
  if v_res <> 'em_andamento' then raise exception 'T4 FALHOU: mae nao entrou em andamento (%).', v_res; end if;
  -- voltar a sub para aberta NAO devolve a mae (andamento e um caminho so)
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_set_status(s1, 'aberta');
  execute 'reset role';
  select status into v_res from personal_tasks where id = m1;
  if v_res <> 'em_andamento' then raise exception 'T4 FALHOU: mae regrediu (%).', v_res; end if;

  -- ------------------------------------------------------------------
  -- T5: concluir — sub por outro avisa o dono da mãe; cascata conclui e
  -- avisa; "só a principal" deixa as subtarefas como estão.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  m2 := personal_task_create('tarefa', v_admin, 'T0200 mae 2',
          null, '[]'::jsonb, v_company, 'media', null, null, null);
  s2a := personal_subtask_create(m2, v_collab, 'T0200 sub 2a');
  s2b := personal_subtask_create(m2, v_other, 'T0200 sub 2b');
  execute 'reset role';
  -- responsavel conclui a propria sub -> mae em andamento + aviso ao dono da mae
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_conclude(s2a);
  execute 'reset role';
  select status into v_res from personal_tasks where id = m2;
  if v_res <> 'em_andamento' then raise exception 'T5 FALHOU: mae 2 nao entrou em andamento (%).', v_res; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_admin and source_id = s2a
     and actor_id = v_collab and title like 'Subtarefa concluída%';
  if v_n <> 1 then raise exception 'T5 FALHOU: dono da mae nao soube da sub concluida (%).', v_n; end if;
  -- cascata: admin conclui a mae COM as subtarefas -> s2b concluida + aviso
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_conclude(m2, true);
  execute 'reset role';
  select status into v_res from personal_tasks where id = m2;
  if v_res <> 'concluida' then raise exception 'T5 FALHOU: mae 2 nao concluiu (%).', v_res; end if;
  select status into v_res from personal_tasks where id = s2b;
  if v_res <> 'concluida' then raise exception 'T5 FALHOU: cascata nao concluiu a sub (%).', v_res; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_other and source_id = s2b
     and actor_id = v_admin and title like 'Subtarefa concluída%';
  if v_n <> 1 then raise exception 'T5 FALHOU: responsavel nao soube da cascata (%).', v_n; end if;
  -- "so a principal": a sub fica aberta
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  m3 := personal_task_create('tarefa', v_admin, 'T0200 mae 3',
          null, '[]'::jsonb, null, 'media', null, null, null);
  s3 := personal_subtask_create(m3, v_collab, 'T0200 sub 3');
  perform personal_task_conclude(m3, false);
  execute 'reset role';
  select status into v_res from personal_tasks where id = m3;
  if v_res <> 'concluida' then raise exception 'T5 FALHOU: mae 3 nao concluiu (%).', v_res; end if;
  select status into v_res from personal_tasks where id = s3;
  if v_res <> 'aberta' then raise exception 'T5 FALHOU: "so a principal" mexeu na sub (%).', v_res; end if;

  -- ------------------------------------------------------------------
  -- T6: cancelar a mãe cancela as subtarefas vivas, avisando responsáveis.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  m4 := personal_task_create('tarefa', v_admin, 'T0200 mae 4',
          null, '[]'::jsonb, v_company, 'media', null, null, null);
  s4 := personal_subtask_create(m4, v_collab, 'T0200 sub 4');
  perform personal_task_cancel(m4, 'mudou o plano');
  execute 'reset role';
  select status into v_res from personal_tasks where id = s4;
  if v_res <> 'cancelada' then raise exception 'T6 FALHOU: sub nao cancelou com a mae (%).', v_res; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_collab and source_id = s4
     and actor_id = v_admin and title like 'Subtarefa cancelada%';
  if v_n <> 1 then raise exception 'T6 FALHOU: responsavel nao soube do cancelamento (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- T7: reabrir — sub concluída de mãe concluída reabre a mãe (em
  -- andamento) e avisa o dono; sob mãe CANCELADA a sub não reabre.
  -- ------------------------------------------------------------------
  -- m2 esta concluida; s2a concluida pelo collab (dono da sub reabre)
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_reopen(s2a);
  execute 'reset role';
  select status into v_res from personal_tasks where id = s2a;
  if v_res <> 'aberta' then raise exception 'T7 FALHOU: sub nao reabriu (%).', v_res; end if;
  select status into v_res from personal_tasks where id = m2;
  if v_res <> 'em_andamento' then raise exception 'T7 FALHOU: mae nao reabriu em andamento (%).', v_res; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_admin and source_id = m2
     and actor_id = v_collab and title like 'Tarefa reaberta%';
  if v_n <> 1 then raise exception 'T7 FALHOU: dono da mae nao soube da reabertura (%).', v_n; end if;
  -- mae cancelada (m4): nem o admin reabre a sub direto
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    perform personal_task_reopen(s4);
    raise exception 'T7 FALHOU: sub reabriu sob mae cancelada.';
  exception when others then
    if sqlerrm not like '%Reabra a tarefa principal%' then raise; end if;
  end;
  execute 'reset role';

  -- ------------------------------------------------------------------
  -- T8 (exige 0201): visibilidade — participante vê a árvore; terceiro
  -- não; time da empresa vê e adiciona, mas não edita; responsável de
  -- sub não altera a mãe nem a irmã.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  m8 := personal_task_create('tarefa', v_admin, 'T0200 mae 8',
          null, '[]'::jsonb, v_company, 'media', null, null, null);
  s8a := personal_subtask_create(m8, v_collab, 'T0200 sub 8a');
  s8b := personal_subtask_create(m8, v_admin, 'T0200 sub 8b');
  v_item := personal_item_add(m8, 'checklist da mae 8');
  execute 'reset role';
  -- participante (dono de s8a) ve mae e irma
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id in (m8, s8b);
  execute 'reset role';
  if v_n <> 2 then raise exception 'T8 FALHOU: participante nao ve a arvore (%).', v_n; end if;
  -- terceiro (sem vinculo com a empresa) NAO ve
  perform set_config('request.jwt.claims', v_claims_other, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id in (m8, s8a, s8b);
  execute 'reset role';
  if v_n <> 0 then raise exception 'T8 FALHOU: terceiro viu a arvore (%).', v_n; end if;
  -- tarefa avulsa em aberto NA EMPRESA nao vira vinculo (0201: time = so o
  -- consultor atual + colaboradores cadastrados; task_instances fora)
  insert into task_instances (company_id, collaborator_id, title, status)
  values (v_company, v_other, 'T0201 avulsa (rollback)', 'a_fazer');
  perform set_config('request.jwt.claims', v_claims_other, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id in (m8, s8a, s8b);
  execute 'reset role';
  if v_n <> 0 then raise exception 'T8 FALHOU: tarefa avulsa abriu a arvore (%).', v_n; end if;
  -- time da empresa (consultor) ve a arvore e a checklist
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id in (m8, s8a, s8b);
  if v_n <> 3 then raise exception 'T8 FALHOU: time nao ve a arvore (%).', v_n; end if;
  select count(*) into v_n from personal_task_items where id = v_item;
  if v_n <> 1 then raise exception 'T8 FALHOU: time nao ve a checklist (%).', v_n; end if;
  -- time ADICIONA subtarefa (para si)
  s8c := personal_subtask_create(m8, v_cons, 'T0200 sub 8c do consultor');
  -- time NAO edita a mae
  begin
    perform personal_task_update(m8, 'T0200 invasao', null, '[]'::jsonb, v_company, 'media', null, null);
    raise exception 'T8 FALHOU: time editou a mae.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  -- time NAO conclui sub dos outros
  begin
    perform personal_task_conclude(s8b);
    raise exception 'T8 FALHOU: time concluiu sub alheia.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  execute 'reset role';
  -- responsavel de sub NAO altera a mae nem a irma
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  begin
    perform personal_task_update(m8, 'T0200 invasao 2', null, '[]'::jsonb, v_company, 'media', null, null);
    raise exception 'T8 FALHOU: responsavel de sub editou a mae.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  begin
    perform personal_task_update(s8b, 'T0200 invasao 3', null, '[]'::jsonb, null, 'media', null, null);
    raise exception 'T8 FALHOU: responsavel de sub editou a irma.';
  exception when others then
    if sqlerrm not like '%Sem permissão%' then raise; end if;
  end;
  -- ... mas edita a PROPRIA sub
  perform personal_task_update(s8a, 'T0200 sub 8a editada', null, '[]'::jsonb, null, 'alta',
            now() + interval '1 day', null);
  execute 'reset role';
  select (title = 'T0200 sub 8a editada' and priority = 'alta')
    into v_ok from personal_tasks where id = s8a;
  if not v_ok then raise exception 'T8 FALHOU: responsavel nao editou a propria sub.'; end if;
  -- dono/criador da MAE edita a sub do colega ("tudo na arvore")
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_update(s8c, 'T0200 sub 8c ajustada', null, '[]'::jsonb, null, 'media', null, null);
  execute 'reset role';
  -- tarefa SEM empresa do collab: admin ve, consultor NAO
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  m9 := personal_task_create('tarefa', v_collab, 'T0200 sem empresa',
          null, '[]'::jsonb, null, 'media', null, null, null);
  execute 'reset role';
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id = m9;
  execute 'reset role';
  if v_n <> 1 then raise exception 'T8 FALHOU: admin nao ve tarefa sem empresa.'; end if;
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from personal_tasks where id = m9;
  execute 'reset role';
  if v_n <> 0 then raise exception 'T8 FALHOU: consultor viu tarefa sem empresa (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- T9: reorder — dono da mãe reordena as irmãs (inclusive sub alheia);
  -- quem não manda na árvore não mexe nas subs dos outros.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_reorder(array[s8c, s8a, s8b]);
  execute 'reset role';
  select sort_order into v_n from personal_tasks where id = s8c;
  if v_n <> 1 then raise exception 'T9 FALHOU: dono da mae nao reordenou (8c=%).', v_n; end if;
  select sort_order into v_n from personal_tasks where id = s8b;
  if v_n <> 3 then raise exception 'T9 FALHOU: ordem errada (8b=%).', v_n; end if;
  -- consultor (time, sem mandar na arvore) tenta reordenar subs alheias: ignorado
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  perform personal_task_reorder(array[s8b, s8a]);
  execute 'reset role';
  select sort_order into v_n from personal_tasks where id = s8b;
  if v_n <> 3 then raise exception 'T9 FALHOU: time reordenou sub alheia (8b=%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- T9b: "tudo na árvore" SEM o atalho de admin — consultor dono da mãe
  -- edita, reordena, conclui e reabre a sub do colega.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  m8b := personal_task_create('tarefa', v_cons, 'T0200 mae do consultor',
           null, '[]'::jsonb, v_company, 'media', null, null, null);
  s8d := personal_subtask_create(m8b, v_collab, 'T0200 sub 8d');
  perform personal_task_update(s8d, 'T0200 sub 8d ajustada', null, '[]'::jsonb, null, 'alta', null, null);
  perform personal_task_reorder(array[s8d]);
  perform personal_task_conclude(s8d);
  perform personal_task_reopen(s8d);
  execute 'reset role';
  select (title = 'T0200 sub 8d ajustada' and status = 'aberta' and sort_order = 1)
    into v_ok from personal_tasks where id = s8d;
  if not v_ok then raise exception 'T9b FALHOU: dono da mae nao mandou na sub.'; end if;

  -- ------------------------------------------------------------------
  -- T10: troca de responsável SÓ de subtarefa, com aviso ao novo.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_update(s8a, 'T0200 sub 8a editada', null, '[]'::jsonb, null, 'alta',
            now() + interval '1 day', null, v_other);
  execute 'reset role';
  select (owner_id = v_other) into v_ok from personal_tasks where id = s8a;
  if not v_ok then raise exception 'T10 FALHOU: responsavel da sub nao trocou.'; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_other and source_id = s8a
     and actor_id = v_admin and title like 'Subtarefa agora é sua%';
  if v_n <> 1 then raise exception 'T10 FALHOU: novo responsavel nao foi avisado (%).', v_n; end if;
  -- raiz NAO troca de responsavel
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    perform personal_task_update(m8, 'T0200 mae 8', null, '[]'::jsonb, v_company, 'media',
              null, null, v_collab);
    raise exception 'T10 FALHOU: raiz trocou de responsavel.';
  exception when others then
    if sqlerrm not like '%Só subtarefa troca de responsável%' then raise; end if;
  end;
  execute 'reset role';
  -- devolve a sub ao colaborador: o 4º perfil volta a ser TERCEIRO da
  -- árvore do m8 (o T12 depende de ele não ver nada por lá).
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_update(s8a, 'T0200 sub 8a editada', null, '[]'::jsonb, null, 'alta',
            now() + interval '1 day', null, v_collab);
  execute 'reset role';

  -- ------------------------------------------------------------------
  -- T11: status manual Aberta <-> Em andamento; lembrete não tem andamento.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_set_status(m9, 'em_andamento');
  execute 'reset role';
  select status into v_res from personal_tasks where id = m9;
  if v_res <> 'em_andamento' then raise exception 'T11 FALHOU: nao foi a em andamento (%).', v_res; end if;
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  perform personal_task_set_status(m9, 'aberta');
  execute 'reset role';
  select status into v_res from personal_tasks where id = m9;
  if v_res <> 'aberta' then raise exception 'T11 FALHOU: nao voltou a aberta (%).', v_res; end if;
  begin
    perform set_config('request.jwt.claims', v_claims_admin, true);
    execute 'set local role authenticated';
    perform personal_task_set_status(l1, 'em_andamento');
    raise exception 'T11 FALHOU: lembrete ganhou andamento.';
  exception when others then
    if sqlerrm not like '%Lembrete não tem andamento%' then raise; end if;
  end;
  execute 'reset role';

  -- ------------------------------------------------------------------
  -- T12/T13 (exigem 0201): referenced_paths mantida por trigger; time lê
  -- ANEXO e IMAGEM EMBUTIDA de tarefa visível; terceiro não lê.
  -- ------------------------------------------------------------------
  v_uuid := gen_random_uuid()::text;
  v_path  := v_admin::text || '/' || v_admin::text || '/' || v_uuid || '/imagem.png';
  v_path2 := v_admin::text || '/' || v_admin::text || '/' || gen_random_uuid()::text || '/anexo.pdf';
  insert into storage.objects (bucket_id, name, owner_id)
  values ('personal-files', v_path, v_admin::text) returning id into v_obj;
  insert into storage.objects (bucket_id, name, owner_id)
  values ('personal-files', v_path2, v_admin::text) returning id into v_obj2;
  -- descricao com imagem embutida + anexo na lista
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_update(m8, 'T0200 mae 8',
    '<p>com imagem <img data-storage-path="personal-files/' || v_path || '"></p>',
    jsonb_build_array(jsonb_build_object('path', v_path2, 'name', 'anexo.pdf')),
    v_company, 'media', null, null);
  execute 'reset role';
  -- T13: trigger computou exatamente os dois caminhos
  select referenced_paths into v_paths from personal_tasks where id = m8;
  if not (v_paths @> array[v_path] and v_paths @> array[v_path2]
          and array_length(v_paths, 1) = 2) then
    raise exception 'T13 FALHOU: referenced_paths errada (%).', v_paths;
  end if;
  -- time da empresa (consultor) le a imagem e o anexo
  perform set_config('request.jwt.claims', v_claims_cons, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where id in (v_obj, v_obj2);
  execute 'reset role';
  if v_n <> 2 then raise exception 'T12 FALHOU: time nao leu imagem/anexo (%).', v_n; end if;
  -- terceiro nao le nenhum
  perform set_config('request.jwt.claims', v_claims_other, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where id in (v_obj, v_obj2);
  execute 'reset role';
  if v_n <> 0 then raise exception 'T12 FALHOU: terceiro leu arquivo (%).', v_n; end if;
  -- T13: tirar a imagem da descricao tira o caminho da lista
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_update(m8, 'T0200 mae 8', '<p>sem imagem</p>',
    jsonb_build_array(jsonb_build_object('path', v_path2, 'name', 'anexo.pdf')),
    v_company, 'media', null, null);
  execute 'reset role';
  select referenced_paths into v_paths from personal_tasks where id = m8;
  if v_paths @> array[v_path] or not v_paths @> array[v_path2] then
    raise exception 'T13 FALHOU: referenced_paths nao acompanhou a edicao (%).', v_paths;
  end if;

  -- ------------------------------------------------------------------
  -- T14 (0202): reabrir a mãe cancelada — "só a principal" deixa as subs
  -- canceladas; "reabrir todas" reabre as CANCELADAS avisando os
  -- responsáveis; sub concluída fica concluída.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  m14 := personal_task_create('tarefa', v_admin, 'T0202 mae 14',
           null, '[]'::jsonb, null, 'media', null, null, null);
  s14a := personal_subtask_create(m14, v_collab, 'T0202 sub 14a');
  s14b := personal_subtask_create(m14, v_other, 'T0202 sub 14b');
  perform personal_task_conclude(s14b);           -- concluída antes do cancelamento
  perform personal_task_cancel(m14, 'pausa');     -- cancela a mae e a s14a (viva)
  execute 'reset role';
  select status into v_res from personal_tasks where id = s14a;
  if v_res <> 'cancelada' then raise exception 'T14 SETUP: s14a deveria estar cancelada (%).', v_res; end if;
  -- "Só a tarefa principal": subs ficam como estão
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_reopen(m14, false);
  execute 'reset role';
  select status into v_res from personal_tasks where id = m14;
  if v_res <> 'aberta' then raise exception 'T14 FALHOU: mae nao reabriu (%).', v_res; end if;
  select status into v_res from personal_tasks where id = s14a;
  if v_res <> 'cancelada' then raise exception 'T14 FALHOU: "so a principal" mexeu na sub (%).', v_res; end if;
  -- cancela de novo e reabre COM as subtarefas
  perform set_config('request.jwt.claims', v_claims_admin, true);
  execute 'set local role authenticated';
  perform personal_task_cancel(m14, 'pausa 2');
  perform personal_task_reopen(m14, true);
  execute 'reset role';
  select status into v_res from personal_tasks where id = m14;
  if v_res <> 'aberta' then raise exception 'T14 FALHOU: mae nao reabriu na cascata (%).', v_res; end if;
  select status into v_res from personal_tasks where id = s14a;
  if v_res <> 'aberta' then raise exception 'T14 FALHOU: cascata nao reabriu a sub cancelada (%).', v_res; end if;
  select status into v_res from personal_tasks where id = s14b;
  if v_res <> 'concluida' then raise exception 'T14 FALHOU: cascata mexeu na sub concluida (%).', v_res; end if;
  select count(*) into v_n from notifications
   where type = 'pessoal_alterada' and user_id = v_collab and source_id = s14a
     and actor_id = v_admin and title like 'Subtarefa reaberta%';
  if v_n <> 1 then raise exception 'T14 FALHOU: responsavel nao soube da reabertura (%).', v_n; end if;

  -- ------------------------------------------------------------------
  -- EXPLAIN: a lista do espaço (dono/criador) segue barata com a policy
  -- nova — os ORs diretos curto-circuitam; a função só roda no resto.
  -- ------------------------------------------------------------------
  perform set_config('request.jwt.claims', v_claims_collab, true);
  execute 'set local role authenticated';
  v_t0 := clock_timestamp();
  for r in execute
    'explain (analyze, costs off) select id from personal_tasks where owner_id = ' ||
    quote_literal(v_collab) || '::uuid or created_by = ' || quote_literal(v_collab) ||
    '::uuid order by due_at asc nulls last limit 1000'
  loop
    raise notice 'EXPLAIN: %', r."QUERY PLAN";
  end loop;
  execute 'reset role';
  if clock_timestamp() - v_t0 > interval '2 seconds' then
    raise exception 'EXPLAIN FALHOU: consulta da lista lenta demais.';
  end if;

  raise notice 'TODOS OS TESTES (T1 a T14 + EXPLAIN) PASSARAM.';
end $$;
