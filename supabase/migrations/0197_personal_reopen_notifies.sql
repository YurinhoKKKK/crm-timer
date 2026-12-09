-- =====================================================================
-- CRM/Timer - Monvatti :: 0197 — Reabrir avisa o dono (ADITIVA)
-- =====================================================================
-- personal_task_reopen passa a avisar o DONO no sino (pessoal_alterada)
-- quando QUEM reabre não é ele: criador reabrindo um cancelado, ou admin
-- reabrindo um concluído/cancelado. Reabertura feita pelo próprio dono não
-- avisa ninguém. O tipo 'pessoal_alterada' já existe no CHECK (0196) — só o
-- corpo da função muda.
--
-- Reversão: supabase/migrations/reversao/0197_reversao.sql
-- Testes:   S15 em supabase/tests/0194_personal_tasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

create or replace function personal_task_reopen(p_task uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
  v_uid uuid := auth.uid();
  v_actor text;
begin
  select * into v from personal_tasks where id = p_task for update;
  if v.id is null then
    raise exception 'Item não encontrado.';
  end if;
  if v.status = 'aberta' then
    raise exception 'Este item já está aberto.';
  end if;
  -- coalesce: created_by nulo (criador excluído) não escapa do raise; nesse
  -- caso só o admin reabre um cancelado.
  if not coalesce(
    (select is_admin())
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

  -- Aviso ao DONO quando QUEM reabre não é ele (criador reabrindo um cancelado,
  -- ou admin). v ainda guarda o estado ANTERIOR (estava concluída/cancelada).
  -- Reabertura do próprio dono não avisa (push_notification também ignora
  -- auto-aviso, mas a condição explícita deixa a regra clara).
  if v_uid <> v.owner_id then
    select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
      into v_actor from profiles pr where pr.id = v_uid;
    perform push_notification(
      v.owner_id, 'pessoal_alterada', 'Item reaberto: ' || v.title,
      'Por ' || v_actor || ' (estava '
        || case when v.status = 'concluida' then 'concluída' else 'cancelada' end || ')',
      v.company_id, 'personal_task', p_task, v_uid);
  end if;
end $$;
revoke all on function personal_task_reopen(uuid) from public, anon;
grant execute on function personal_task_reopen(uuid) to authenticated, service_role;
