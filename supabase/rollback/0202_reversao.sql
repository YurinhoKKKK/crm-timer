-- Reversão da 0202: personal_task_reopen volta à assinatura e ao corpo da
-- 0200 (sem p_with_subtasks) e my_collaborator_companies volta ao EXECUTE
-- de PUBLIC/anon que tinha antes (estado pré-0202; a função devolve vazio
-- para anon de toda forma, auth.uid() nulo).
set local lock_timeout = '3s';
set local statement_timeout = '120s';

drop function if exists personal_task_reopen(uuid, boolean);
create function personal_task_reopen(p_task uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
  m personal_tasks;
  v_uid uuid := auth.uid();
  v_actor text;
  v_tree_mgr boolean := false;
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

  if v_uid <> v.owner_id then
    perform push_notification(
      v.owner_id, 'pessoal_alterada', 'Item reaberto: ' || v.title,
      'Por ' || v_actor || ' (estava '
        || case when v.status = 'concluida' then 'concluída' else 'cancelada' end || ')',
      v.company_id, 'personal_task', p_task, v_uid);
  end if;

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
revoke all on function personal_task_reopen(uuid) from public, anon;
grant execute on function personal_task_reopen(uuid) to authenticated, service_role;

grant execute on function my_collaborator_companies() to public, anon;
