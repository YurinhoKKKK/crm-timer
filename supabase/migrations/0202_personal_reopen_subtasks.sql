-- =====================================================================
-- CRM/Timer - Monvatti :: 0202 — Reabrir mãe com subtarefas + hardening
-- =====================================================================
-- Correções da revalidação da rodada A (0200):
--
--   1) personal_task_reopen ganha p_with_subtasks (default false): ao
--      reabrir uma tarefa-mãe, reabre JUNTO as subtarefas CANCELADAS
--      (fluxo do diálogo "Reabrir também as N subtarefas canceladas?").
--      Subtarefa concluída fica como está. Cada responsável de subtarefa
--      reaberta é avisado (pessoal_alterada; quem age não se auto-avisa).
--      Assinatura muda -> DROP (sobrecarga deixaria o PostgREST ambíguo);
--      o front antigo chama só com p_task e segue funcionando (default).
--   2) my_collaborator_companies(): tinha EXECUTE para PUBLIC e anon
--      (default antigo). Agora participa da regra de visibilidade do
--      Pessoal; revogada de PUBLIC e anon, mantendo authenticated e
--      service_role. CONFERIDO: nenhuma rota anônima consulta tabelas
--      cujas policies chamam a função (login/esqueci/redefinir não tocam
--      o banco; /pending só lê profiles autenticado).
--
-- Aplicação: transação única (aditiva; front no ar não sente), lock 3s.
-- Reversão: supabase/migrations/reversao/0202_reversao.sql
-- Testes:   T14 em supabase/tests/0200_personal_subtasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 1) Reabrir com as subtarefas canceladas
-- ---------------------------------------------------------------------
drop function if exists personal_task_reopen(uuid);
create function personal_task_reopen(p_task uuid, p_with_subtasks boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
  m personal_tasks;
  v_uid uuid := auth.uid();
  v_actor text;
  v_tree_mgr boolean := false;
  r record;
begin
  select * into v from personal_tasks where id = p_task for update;
  if v.id is null then
    raise exception 'Item não encontrado.';
  end if;
  if v.status in ('aberta','em_andamento') then
    raise exception 'Este item já está aberto.';
  end if;
  if v.parent_id is not null then
    select * into m from personal_tasks where id = v.parent_id for update;
    v_tree_mgr := coalesce(v_uid = m.owner_id or v_uid = m.created_by, false);
    if m.status = 'cancelada' then
      raise exception 'A tarefa principal está cancelada. Reabra a tarefa principal primeiro.';
    end if;
  end if;
  -- coalesce: created_by nulo (criador excluído) não escapa do raise.
  if not coalesce(
    (select is_admin())
    or v_tree_mgr
    or (v.status = 'concluida' and v_uid = v.owner_id)
    or (v.status = 'cancelada' and v_uid = v.created_by)
  , false) then
    raise exception 'Sem permissão para reabrir este item.' using errcode = '42501';
  end if;

  update personal_tasks set
    status = 'aberta',
    concluded_at = null,
    cancelled_at = null,
    cancel_reason = null
  where id = p_task;

  select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
    into v_actor from profiles pr where pr.id = v_uid;

  -- Aviso de sempre ao dono do item reaberto (0197), quando não é ele.
  if v_uid <> v.owner_id then
    perform push_notification(
      v.owner_id, 'pessoal_alterada', 'Item reaberto: ' || v.title,
      'Por ' || v_actor || ' (estava '
        || case when v.status = 'concluida' then 'concluída' else 'cancelada' end || ')',
      v.company_id, 'personal_task', p_task, v_uid);
  end if;

  -- Mãe reaberta COM as subtarefas: as CANCELADAS voltam a aberta, cada
  -- responsável avisado. Concluída fica concluída (quem quiser reabre uma
  -- a uma). Fluxo do diálogo "Reabrir todas".
  if v.parent_id is null and p_with_subtasks then
    for r in
      select * from personal_tasks
       where parent_id = p_task and status = 'cancelada'
       for update
    loop
      update personal_tasks set
        status = 'aberta',
        concluded_at = null,
        cancelled_at = null,
        cancel_reason = null
      where id = r.id;
      perform push_notification(
        r.owner_id, 'pessoal_alterada',
        'Subtarefa reaberta: ' || r.title,
        'Por ' || v_actor || ', junto com a tarefa "' || v.title || '"',
        v.company_id, 'personal_task', r.id, v_uid);
    end loop;
  end if;

  -- Subtarefa reaberta com a mãe concluída: a mãe volta em andamento.
  if v.parent_id is not null and m.status = 'concluida' then
    update personal_tasks set
      status = 'em_andamento',
      concluded_at = null,
      cancelled_at = null,
      cancel_reason = null
    where id = m.id;
    if m.owner_id <> v_uid then
      perform push_notification(
        m.owner_id, 'pessoal_alterada', 'Tarefa reaberta: ' || m.title,
        'A subtarefa "' || v.title || '" foi reaberta por ' || v_actor,
        m.company_id, 'personal_task', m.id, v_uid);
    end if;
  end if;
end $$;
revoke all on function personal_task_reopen(uuid, boolean) from public, anon;
grant execute on function personal_task_reopen(uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2) my_collaborator_companies: fora de PUBLIC e anon
-- ---------------------------------------------------------------------
revoke all on function my_collaborator_companies() from public, anon;
grant execute on function my_collaborator_companies() to authenticated, service_role;
