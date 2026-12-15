-- Reversão da 0200: remove subtarefas e o status em_andamento do Pessoal.
-- ATENÇÃO (dados): tarefas em_andamento voltam a 'aberta' e subtarefas viram
-- tarefas de raiz do próprio responsável (a coluna parent_id é descartada).
-- As RPCs voltam aos corpos anteriores: guard/conclude/reminders (0194),
-- update/cancel (0196), reopen (0197), reorder (0198).
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 0) Normalização de dados para o CHECK antigo voltar a fechar
-- ---------------------------------------------------------------------
drop trigger if exists pt_tree_sync_trg on personal_tasks;
drop trigger if exists pt_tree_check_trg on personal_tasks;
drop trigger if exists pt_refs_sync_trg on personal_tasks;

update personal_tasks set status = 'aberta' where status = 'em_andamento';

-- ---------------------------------------------------------------------
-- 1) Funções novas fora
-- ---------------------------------------------------------------------
drop function if exists personal_tree_check();
drop function if exists personal_tree_sync();
drop function if exists personal_refs_sync();
drop function if exists personal_refs_compute(text, jsonb);
drop function if exists personal_subtask_create(uuid, uuid, text, timestamptz, text);
drop function if exists personal_task_set_status(uuid, text);
drop function if exists personal_task_visible(uuid);
drop function if exists personal_company_team(uuid);

-- ---------------------------------------------------------------------
-- 2) Colunas e índices
-- ---------------------------------------------------------------------
drop index if exists idx_pt_parent;
drop index if exists idx_pt_company;
drop index if exists idx_pt_refs;
alter table personal_tasks drop column if exists parent_id;
alter table personal_tasks drop column if exists referenced_paths;

alter table personal_tasks drop constraint personal_tasks_status_check;
alter table personal_tasks add constraint personal_tasks_status_check
  check (status in ('aberta','concluida','cancelada'));

drop index if exists idx_pt_remind;
create index idx_pt_remind on personal_tasks (remind_at)
  where remind_at is not null and reminded_at is null and status = 'aberta';
drop index if exists idx_pt_closed;
create index idx_pt_closed on personal_tasks (closed_at desc)
  where status <> 'aberta';

-- ---------------------------------------------------------------------
-- 3) Guarda (corpo da 0194)
-- ---------------------------------------------------------------------
create or replace function personal_task_guard(p_task uuid, p_mode text)
returns personal_tasks language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
  v_uid uuid := auth.uid();
begin
  select * into v from personal_tasks where id = p_task for update;
  if v.id is null then
    raise exception 'Item não encontrado.';
  end if;
  if v.status <> 'aberta' then
    raise exception 'Só itens abertos podem ser alterados.';
  end if;
  if not coalesce(
    (select is_admin())
    or (p_mode = 'editar' and (v_uid = v.owner_id or v_uid = v.created_by))
    or (p_mode = 'concluir' and v_uid = v.owner_id)
    or (p_mode = 'cancelar' and v_uid = v.created_by)
  , false) then
    raise exception 'Sem permissão para esta ação.' using errcode = '42501';
  end if;
  return v;
end $$;
revoke all on function personal_task_guard(uuid, text) from public, anon, authenticated;
grant execute on function personal_task_guard(uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- 4) Concluir (assinatura e corpo da 0194)
-- ---------------------------------------------------------------------
drop function if exists personal_task_conclude(uuid, boolean);
create function personal_task_conclude(p_task uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v personal_tasks := personal_task_guard(p_task, 'concluir');
begin
  update personal_tasks set status = 'concluida', concluded_at = now()
   where id = p_task;
end $$;
revoke all on function personal_task_conclude(uuid) from public, anon;
grant execute on function personal_task_conclude(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5) Editar (assinatura e corpo da 0196)
-- ---------------------------------------------------------------------
drop function if exists personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz, uuid);
create function personal_task_update(
  p_task uuid, p_title text,
  p_description text default null,
  p_attachments jsonb default '[]'::jsonb,
  p_company uuid default null,
  p_priority text default 'media',
  p_due timestamptz default null,
  p_remind timestamptz default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'editar');
  v_uid uuid := auth.uid();
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_new_due timestamptz := case when v.kind = 'lembrete' then null else p_due end;
  v_due_changed boolean;
  v_remind_changed boolean;
  v_actor text;
  v_title_pref text;
  v_what text;
  v_new_when timestamptz;
begin
  if v_title is null then
    raise exception 'Informe o título.';
  end if;
  if p_priority not in ('baixa','media','alta') then
    raise exception 'Prioridade inválida.';
  end if;
  if v.kind = 'lembrete' and p_remind is null then
    raise exception 'Informe a data e a hora do lembrete.';
  end if;
  if p_company is not null and not company_exists(p_company) then
    raise exception 'Empresa não encontrada.';
  end if;
  if p_attachments is not null and jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'Anexos inválidos.';
  end if;

  update personal_tasks set
    title = v_title,
    description = p_description,
    description_attachments = coalesce(p_attachments, '[]'::jsonb),
    company_id = p_company,
    priority = p_priority,
    due_at = v_new_due,
    remind_at = p_remind,
    reminded_at = case when p_remind is distinct from remind_at then null else reminded_at end
  where id = p_task;

  v_due_changed := v_new_due is distinct from v.due_at;
  v_remind_changed := p_remind is distinct from v.remind_at;
  if v_uid <> v.owner_id and (v_due_changed or v_remind_changed) then
    select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
      into v_actor from profiles pr where pr.id = v_uid;
    if v.kind = 'lembrete' then
      v_title_pref := 'Lembrete remarcado: ';
      v_new_when := p_remind;
      v_what := 'novo horário ';
    elsif v_due_changed then
      v_title_pref := 'Prazo alterado: ';
      v_new_when := v_new_due;
      v_what := 'novo prazo ';
    else
      v_title_pref := 'Lembrete alterado: ';
      v_new_when := p_remind;
      v_what := 'novo lembrete ';
    end if;
    perform push_notification(
      v.owner_id, 'pessoal_alterada', v_title_pref || v_title,
      'Por ' || v_actor || case when v_new_when is null then ' (sem data)'
        else ', ' || v_what
             || to_char(v_new_when at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') end,
      v.company_id, 'personal_task', p_task, v_uid);
  end if;
end $$;
revoke all on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz) from public, anon;
grant execute on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6) Cancelar (corpo da 0196)
-- ---------------------------------------------------------------------
create or replace function personal_task_cancel(p_task uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'cancelar');
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_actor text;
begin
  update personal_tasks set status = 'cancelada', cancelled_at = now(),
         cancel_reason = v_reason
   where id = p_task;

  if v_uid <> v.owner_id then
    select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
      into v_actor from profiles pr where pr.id = v_uid;
    perform push_notification(
      v.owner_id, 'pessoal_alterada', 'Item cancelado: ' || v.title,
      'Por ' || v_actor || case when v_reason is null then '' else ': ' || v_reason end,
      v.company_id, 'personal_task', p_task, v_uid);
  end if;
end $$;
revoke all on function personal_task_cancel(uuid, text) from public, anon;
grant execute on function personal_task_cancel(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7) Reabrir (corpo da 0197)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- 8) Reordenar (corpo da 0198)
-- ---------------------------------------------------------------------
create or replace function personal_task_reorder(p_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if p_ids is null or array_length(p_ids, 1) is null then
    return;
  end if;
  if v_uid is null or not is_internal_profile(v_uid) then
    raise exception 'Apenas usuários internos.' using errcode = '42501';
  end if;
  update personal_tasks t
     set sort_order = x.ord
    from (
      select unnest(p_ids) as id, generate_subscripts(p_ids, 1) as ord
    ) x
   where t.id = x.id
     and t.status = 'aberta'
     and (
       (select is_admin())
       or t.owner_id = v_uid
       or t.created_by = v_uid
     );
end $$;
revoke all on function personal_task_reorder(uuid[]) from public, anon;
grant execute on function personal_task_reorder(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9) Lembretes (corpo da 0194)
-- ---------------------------------------------------------------------
create or replace function personal_reminders_scan()
returns integer language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_n integer := 0;
begin
  for r in
    with due as (
      update personal_tasks pt set reminded_at = now()
       where pt.status = 'aberta' and pt.remind_at is not null
         and pt.remind_at <= now() and pt.reminded_at is null
      returning pt.*
    ) select * from due
  loop
    perform push_notification(
      r.owner_id, 'pessoal_lembrete',
      'Lembrete: ' || r.title,
      'Marcado para ' || to_char(r.remind_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'),
      r.company_id, 'personal_task', r.id, null);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function personal_reminders_scan() from public, anon, authenticated;
grant execute on function personal_reminders_scan() to service_role;
