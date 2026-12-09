-- =====================================================================
-- CRM/Timer - Monvatti :: 0194 — Espaço pessoal do Meu trabalho (ADITIVA)
-- =====================================================================
-- Tarefas pessoais, lembretes e checklists, FORA do mundo das tarefas
-- tipadas (sem timer, sem atraso permanente, sem justificativa, sem
-- rankings, sem expiração automática, sem portal do cliente). Não toca em
-- task_instances, task_templates nem nas regras da rodada de atrasos.
--
--   1) personal_tasks: kind 'tarefa' (título obrigatório; descrição rica
--      opcional com anexos no bucket privado personal-files; checklist,
--      prazo, lembrete e empresa de referência opcionais; prioridade
--      baixa|media|alta) e kind 'lembrete' (título + data/hora
--      obrigatórios, sem checklist). Status aberta|concluida|cancelada
--      (cancelada, nunca apagada).
--   2) personal_task_items: checklist ordenada, marcável item a item.
--      Apagar item é permitido (rascunho pessoal, não histórico).
--   3) Permissões: dono conclui e edita; criador edita e cancela; admin
--      tudo. Visibilidade: dono + criador + admin. Qualquer usuário
--      interno cria para si e para qualquer colega interno.
--   4) Escrita só por RPC (REVOKE de insert/update/delete nas tabelas).
--   5) Notificações no sino (tabela notifications): 'pessoal_atribuida'
--      na criação para outra pessoa e 'pessoal_lembrete' pela rotina
--      personal_reminders_scan (pg_cron, a cada 5 minutos; reminded_at
--      marca o aviso para não repetir).
--   6) Bucket privado personal-files: caminho {owner_id}/{uuid}/{arquivo};
--      leitura pelo dono do espaço (1º segmento), por quem enviou e por
--      admin.
--
-- Aplicação: transação única (aditiva), lock_timeout 3s.
-- Reversão: supabase/migrations/reversao/0194_reversao.sql
-- Testes:   supabase/tests/0194_personal_tasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 0) Helper: usuário interno (qualquer papel menos 'pending')
-- ---------------------------------------------------------------------
create or replace function is_internal_profile(p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = p_id and role <> 'pending');
$$;
revoke all on function is_internal_profile(uuid) from public, anon;
grant execute on function is_internal_profile(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1) personal_tasks
-- ---------------------------------------------------------------------
create table personal_tasks (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('tarefa','lembrete')),
  owner_id    uuid not null references profiles(id) on delete cascade,
  -- criador pode sair da empresa sem levar a tarefa do dono junto
  created_by  uuid references profiles(id) on delete set null,
  title       text not null check (btrim(title) <> ''),
  description text,
  description_attachments jsonb not null default '[]'::jsonb,
  company_id  uuid references companies(id) on delete set null,
  priority    text not null default 'media' check (priority in ('baixa','media','alta')),
  status      text not null default 'aberta' check (status in ('aberta','concluida','cancelada')),
  due_at      timestamptz,
  remind_at   timestamptz,
  reminded_at timestamptz,
  created_at  timestamptz not null default now(),
  concluded_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  check (kind <> 'lembrete' or remind_at is not null)
);
create index idx_pt_owner on personal_tasks (owner_id, status);
create index idx_pt_creator on personal_tasks (created_by);
create index idx_pt_remind on personal_tasks (remind_at)
  where remind_at is not null and reminded_at is null and status = 'aberta';

alter table personal_tasks enable row level security;
create policy pt_select on personal_tasks for select using (
  owner_id = (select auth.uid())
  or created_by = (select auth.uid())
  or (select is_admin())
);
revoke all on personal_tasks from public, anon, authenticated;
grant select on personal_tasks to authenticated;
grant all on personal_tasks to service_role;

-- ---------------------------------------------------------------------
-- 2) personal_task_items (checklist)
-- ---------------------------------------------------------------------
create table personal_task_items (
  id       uuid primary key default gen_random_uuid(),
  task_id  uuid not null references personal_tasks(id) on delete cascade,
  position integer not null,
  content  text not null check (btrim(content) <> ''),
  done_at  timestamptz,
  done_by  uuid
);
create index idx_pti_task on personal_task_items (task_id, position);

alter table personal_task_items enable row level security;
create policy pti_select on personal_task_items for select using (
  exists (select 1 from personal_tasks pt
           where pt.id = task_id
             and (pt.owner_id = (select auth.uid())
                  or pt.created_by = (select auth.uid())
                  or (select is_admin())))
);
revoke all on personal_task_items from public, anon, authenticated;
grant select on personal_task_items to authenticated;
grant all on personal_task_items to service_role;

-- ---------------------------------------------------------------------
-- 3) Tipos novos no sino
-- ---------------------------------------------------------------------
alter table notifications drop constraint notifications_type_check;
alter table notifications add constraint notifications_type_check check (type = any (array[
  'mencionado','resposta_recebida','tarefa_atribuida','tarefa_recorrente_atribuida',
  'listagem_ajuste_solicitado','reuniao_convite','reuniao_cancelada',
  'empresa_onboarding','empresa_renovacao',
  'digisac_sync_auth','digisac_sync_error','digisac_sync_stalled',
  'reuniao_em_andamento','reuniao_encerrada_auto','reuniao_fora_google',
  'agenda_conta_diferente','agenda_evento_apagado',
  'pessoal_atribuida','pessoal_lembrete'
]));

-- ---------------------------------------------------------------------
-- 4) Bucket privado personal-files ({owner_id}/{uuid}/{arquivo})
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('personal-files', 'personal-files', false)
on conflict (id) do nothing;

-- Leitura: dono do espaço (1º segmento), quem enviou, admin.
create policy personal_files_select on storage.objects
  for select using (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (
      (storage.foldername(name))[1] = (select auth.uid()::text)
      or owner_id = (select auth.uid()::text)
      or (select is_admin())
    )
  );

-- Upload: usuário interno, para o espaço de um perfil interno (o criador
-- sobe no prefixo do dono escolhido no formulário).
create policy personal_files_insert on storage.objects
  for insert with check (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (select is_internal_profile(auth.uid()))
    and is_internal_profile(((storage.foldername(name))[1])::uuid)
  );

-- Apagar: quem enviou, dono do espaço ou admin.
create policy personal_files_delete on storage.objects
  for delete using (
    bucket_id = 'personal-files'
    and (
      owner_id = (select auth.uid()::text)
      or (storage.foldername(name))[1] = (select auth.uid()::text)
      or (select is_admin())
    )
  );

-- ---------------------------------------------------------------------
-- 5) Guarda interna de permissão (não exposta a authenticated)
-- ---------------------------------------------------------------------
-- p_mode: 'editar' (dono|criador|admin) | 'concluir' (dono|admin) |
-- 'cancelar' (criador|admin). Sempre exige tarefa aberta e trava a linha.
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
  -- coalesce: created_by nulo (criador excluído) não pode virar NULL e
  -- escapar do raise; NULL aqui é "sem permissão".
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
-- 6) RPCs do item pessoal
-- ---------------------------------------------------------------------
create or replace function personal_task_create(
  p_kind text, p_owner uuid, p_title text,
  p_description text default null,
  p_attachments jsonb default '[]'::jsonb,
  p_company uuid default null,
  p_priority text default 'media',
  p_due timestamptz default null,
  p_remind timestamptz default null,
  p_items text[] default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_id uuid;
  v_item text;
  v_pos integer := 0;
  v_name text;
  v_when timestamptz;
begin
  if v_uid is null or not is_internal_profile(v_uid) then
    raise exception 'Apenas usuários internos.' using errcode = '42501';
  end if;
  if p_owner is null or not is_internal_profile(p_owner) then
    raise exception 'Escolha um responsável interno.';
  end if;
  if p_kind not in ('tarefa','lembrete') then
    raise exception 'Tipo inválido.';
  end if;
  if v_title is null then
    raise exception 'Informe o título.';
  end if;
  if p_priority not in ('baixa','media','alta') then
    raise exception 'Prioridade inválida.';
  end if;
  if p_kind = 'lembrete' and p_remind is null then
    raise exception 'Informe a data e a hora do lembrete.';
  end if;
  if p_kind = 'lembrete' and p_items is not null and array_length(p_items, 1) > 0 then
    raise exception 'Lembrete não tem checklist.';
  end if;
  if p_company is not null and not company_exists(p_company) then
    raise exception 'Empresa não encontrada.';
  end if;
  if p_attachments is not null and jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'Anexos inválidos.';
  end if;

  insert into personal_tasks
    (kind, owner_id, created_by, title, description, description_attachments,
     company_id, priority, due_at, remind_at)
  values
    (p_kind, p_owner, v_uid, v_title, p_description,
     coalesce(p_attachments, '[]'::jsonb), p_company, p_priority,
     case when p_kind = 'lembrete' then null else p_due end, p_remind)
  returning id into v_id;

  if p_items is not null then
    foreach v_item in array p_items loop
      if nullif(btrim(v_item), '') is not null then
        v_pos := v_pos + 1;
        insert into personal_task_items (task_id, position, content)
        values (v_id, v_pos, btrim(v_item));
      end if;
    end loop;
  end if;

  -- Atribuição para outra pessoa: aviso no sino (quem criou, título, prazo).
  if p_owner <> v_uid then
    select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
      into v_name from profiles pr where pr.id = v_uid;
    v_when := case when p_kind = 'lembrete' then p_remind else p_due end;
    perform push_notification(
      p_owner, 'pessoal_atribuida',
      case when p_kind = 'lembrete' then 'Novo lembrete: ' else 'Nova tarefa pessoal: ' end || v_title,
      'De ' || v_name || case when v_when is null then ''
        else ', ' || case when p_kind = 'lembrete' then 'para ' else 'prazo ' end
             || to_char(v_when at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') end,
      p_company, 'personal_task', v_id, v_uid);
  end if;

  return v_id;
end $$;
revoke all on function personal_task_create(text, uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz, text[]) from public, anon;
grant execute on function personal_task_create(text, uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz, text[]) to authenticated, service_role;

create or replace function personal_task_update(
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
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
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
    due_at = case when kind = 'lembrete' then null else p_due end,
    remind_at = p_remind,
    -- lembrete remarcado volta a valer (a rotina avisa de novo)
    reminded_at = case when p_remind is distinct from remind_at then null else reminded_at end
  where id = p_task;
end $$;
revoke all on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz) from public, anon;
grant execute on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz) to authenticated, service_role;

create or replace function personal_task_conclude(p_task uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v personal_tasks := personal_task_guard(p_task, 'concluir');
begin
  update personal_tasks set status = 'concluida', concluded_at = now()
   where id = p_task;
end $$;
revoke all on function personal_task_conclude(uuid) from public, anon;
grant execute on function personal_task_conclude(uuid) to authenticated, service_role;

create or replace function personal_task_cancel(p_task uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v personal_tasks := personal_task_guard(p_task, 'cancelar');
begin
  update personal_tasks set status = 'cancelada', cancelled_at = now(),
         cancel_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = p_task;
end $$;
revoke all on function personal_task_cancel(uuid, text) from public, anon;
grant execute on function personal_task_cancel(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7) RPCs da checklist (dono e criador; admin também)
-- ---------------------------------------------------------------------
create or replace function personal_item_add(p_task uuid, p_content text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'editar');
  v_content text := nullif(btrim(coalesce(p_content, '')), '');
  v_id uuid;
begin
  if v.kind <> 'tarefa' then
    raise exception 'Lembrete não tem checklist.';
  end if;
  if v_content is null then
    raise exception 'Informe o texto do item.';
  end if;
  insert into personal_task_items (task_id, position, content)
  select p_task, coalesce(max(position), 0) + 1, v_content
    from personal_task_items where task_id = p_task
  returning id into v_id;
  return v_id;
end $$;
revoke all on function personal_item_add(uuid, text) from public, anon;
grant execute on function personal_item_add(uuid, text) to authenticated, service_role;

create or replace function personal_item_update(p_item uuid, p_content text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_task uuid;
  v personal_tasks;
  v_content text := nullif(btrim(coalesce(p_content, '')), '');
begin
  select task_id into v_task from personal_task_items where id = p_item;
  if v_task is null then raise exception 'Item não encontrado.'; end if;
  v := personal_task_guard(v_task, 'editar');
  if v_content is null then
    raise exception 'Informe o texto do item.';
  end if;
  update personal_task_items set content = v_content where id = p_item;
end $$;
revoke all on function personal_item_update(uuid, text) from public, anon;
grant execute on function personal_item_update(uuid, text) to authenticated, service_role;

create or replace function personal_item_toggle(p_item uuid, p_done boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_task uuid;
  v personal_tasks;
begin
  select task_id into v_task from personal_task_items where id = p_item;
  if v_task is null then raise exception 'Item não encontrado.'; end if;
  v := personal_task_guard(v_task, 'editar');
  update personal_task_items set
    done_at = case when p_done then now() end,
    done_by = case when p_done then auth.uid() end
  where id = p_item;
end $$;
revoke all on function personal_item_toggle(uuid, boolean) from public, anon;
grant execute on function personal_item_toggle(uuid, boolean) to authenticated, service_role;

create or replace function personal_item_reorder(p_task uuid, p_items uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare v personal_tasks := personal_task_guard(p_task, 'editar');
begin
  if p_items is null or array_length(p_items, 1) is null then return; end if;
  update personal_task_items i set position = x.ord
    from (select unnest(p_items) as id, generate_subscripts(p_items, 1) as ord) x
   where i.id = x.id and i.task_id = p_task;
end $$;
revoke all on function personal_item_reorder(uuid, uuid[]) from public, anon;
grant execute on function personal_item_reorder(uuid, uuid[]) to authenticated, service_role;

create or replace function personal_item_delete(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_task uuid;
  v personal_tasks;
begin
  select task_id into v_task from personal_task_items where id = p_item;
  if v_task is null then raise exception 'Item não encontrado.'; end if;
  v := personal_task_guard(v_task, 'editar');
  delete from personal_task_items where id = p_item;
end $$;
revoke all on function personal_item_delete(uuid) from public, anon;
grant execute on function personal_item_delete(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8) Lembretes fase 1: rotina de 5 em 5 minutos -> sino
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

select cron.unschedule('personal-reminders-scan')
 where exists (select 1 from cron.job where jobname = 'personal-reminders-scan');
select cron.schedule(
  'personal-reminders-scan',
  '*/5 * * * *',
  $$select personal_reminders_scan()$$
);
