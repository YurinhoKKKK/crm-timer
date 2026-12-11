-- =====================================================================
-- CRM/Timer - Monvatti :: 0201 — Pessoal: TROCA da visibilidade (RLS)
-- =====================================================================
-- Substitui a regra "dono + criador + admin" (0194/0196) pela regra da
-- rodada de subtarefas: uma tarefa é visível para
--   - admin;
--   - dono e criador da tarefa;
--   - dono e criador de QUALQUER tarefa da mesma árvore (mãe e irmãs);
--   - quando a árvore tem empresa: o time dela — personal_task_visible
--     (0200) via personal_company_team, REDEFINIDA AQUI para o vínculo
--     ATUAL: consultor (company_consultants) e colaboradores cadastrados
--     (company_collaborators), SEM o braço de task_instances da 0200.
--     Decisão da revalidação: ganhar uma tarefa avulsa na empresa não
--     pode abrir os planos de ação dela; o vínculo declarado é estável
--     e intencional (e a checagem fica mais barata).
--
-- Storage personal-files: além de dono (1º segmento), criador (2º) e
-- admin, passa a ler quem VÊ alguma tarefa que referencia o arquivo
-- (personal_tasks.referenced_paths, mantida por trigger na 0200: anexos +
-- imagens embutidas na descrição). A subconsulta roda sob a RLS de
-- personal_tasks do próprio usuário — o corte de visibilidade é um só.
-- Upload/remoção não mudam (dono, criador do item = 2º segmento, admin).
--
-- APLICAR SÓ JUNTO COM O DEPLOY DO FRONT NOVO: o front anterior pressupõe
-- a regra antiga. (As consultas dele filtram por dono/criador explícitos,
-- então a janela curta entre aplicar e o deploy não muda nenhuma lista.)
--
-- Aplicação: transação única, lock_timeout 3s.
-- Reversão: supabase/migrations/reversao/0201_reversao.sql
-- Testes:   T8/T12 em supabase/tests/0200_personal_subtasks.test.sql
--           (ensaiados com esta migração dentro da transação de teste)
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 0) Time da empresa = vínculo ATUAL (consultor + colaboradores
--    cadastrados). Mesmo nome/assinatura da 0200; só o corpo encolhe.
-- ---------------------------------------------------------------------
create or replace function personal_company_team(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_company is not null and (
    exists (select 1 from company_consultants cc
             where cc.company_id = p_company and cc.consultant_id = auth.uid())
    or exists (select 1 from company_collaborators cb
                where cb.company_id = p_company and cb.collaborator_id = auth.uid())
  );
$$;
revoke all on function personal_company_team(uuid) from public, anon;
grant execute on function personal_company_team(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1) personal_tasks
-- ---------------------------------------------------------------------
-- Os três primeiros ORs curto-circuitam as linhas do próprio usuário; a
-- função (0200) só roda nas demais e resolve pela RAIZ, sem recursão.
drop policy if exists pt_select on personal_tasks;
create policy pt_select on personal_tasks for select using (
  owner_id = (select auth.uid())
  or created_by = (select auth.uid())
  or (select is_admin())
  or personal_task_visible(coalesce(parent_id, id))
);

-- ---------------------------------------------------------------------
-- 2) personal_task_items (checklist acompanha a tarefa)
-- ---------------------------------------------------------------------
drop policy if exists pti_select on personal_task_items;
create policy pti_select on personal_task_items for select using (
  exists (select 1 from personal_tasks pt
           where pt.id = task_id
             and (pt.owner_id = (select auth.uid())
                  or pt.created_by = (select auth.uid())
                  or (select is_admin())
                  or personal_task_visible(coalesce(pt.parent_id, pt.id))))
);

-- ---------------------------------------------------------------------
-- 3) Storage personal-files: leitura segue a tarefa
-- ---------------------------------------------------------------------
drop policy if exists personal_files_select on storage.objects;
create policy personal_files_select on storage.objects
  for select using (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (
      (storage.foldername(name))[1] = (select auth.uid()::text)
      or (storage.foldername(name))[2] = (select auth.uid()::text)
      or (select is_admin())
      -- quem vê a tarefa (RLS de personal_tasks) lê o que ela referencia
      or exists (select 1 from personal_tasks t
                  where t.referenced_paths @> array[storage.objects.name])
    )
  );
