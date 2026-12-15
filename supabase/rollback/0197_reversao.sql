-- Reversão da 0197: personal_task_reopen volta ao corpo da 0196 (sem o aviso
-- 'pessoal_alterada' na reabertura). O tipo 'pessoal_alterada' continua no
-- CHECK (é da 0196) — nada a mexer ali.

set local lock_timeout = '3s';

create or replace function personal_task_reopen(p_task uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
  v_uid uuid := auth.uid();
begin
  select * into v from personal_tasks where id = p_task for update;
  if v.id is null then
    raise exception 'Item não encontrado.';
  end if;
  if v.status = 'aberta' then
    raise exception 'Este item já está aberto.';
  end if;
  if not coalesce(
    (select is_admin())
    or (v.status = 'concluida' and v_uid = v.owner_id)
    or (v.status = 'cancelada' and v_uid = v.created_by)
  , false) then
    raise exception 'Sem permissão para reabrir este item.' using errcode = '42501';
  end if;
  update personal_tasks set
    status = 'aberta', concluded_at = null, cancelled_at = null, cancel_reason = null
  where id = p_task;
end $$;
revoke all on function personal_task_reopen(uuid) from public, anon;
grant execute on function personal_task_reopen(uuid) to authenticated, service_role;
