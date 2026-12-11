-- =====================================================================
-- CRM/Timer - Monvatti :: 0200 — Pessoal: subtarefas + Em andamento (ADITIVA)
-- =====================================================================
-- Rodada A do plano de ação: o espaço Pessoal ganha SUBTAREFAS de um nível
-- e o status 'em_andamento'. Esta migração é a parte ADITIVA (o front no ar
-- não sente): colunas, triggers, status novo e RPCs. A TROCA da visibilidade
-- (RLS por participantes + time da empresa) fica na 0201, aplicada junto com
-- o deploy do front novo.
--
--   1) parent_id (FK para a própria tabela, ON DELETE SET NULL): um nível
--      só (subtarefa não tem subtarefas), nunca em lembrete, empresa SEMPRE
--      herdada da mãe (trigger força e propaga mudanças da mãe).
--   2) referenced_paths text[]: caminhos do bucket personal-files citados
--      pela tarefa — anexos (description_attachments[].path) e imagens
--      embutidas no HTML (data-storage-path="personal-files/..."). Mantida
--      por trigger + backfill; a policy do storage (0201) consulta por GIN
--      para o time da empresa ler anexos E imagens de tarefa visível.
--   3) Status 'em_andamento': manual (RPC personal_task_set_status) e
--      automático (primeira subtarefa em andamento/concluída põe a mãe
--      aberta em andamento; a mãe NUNCA é concluída sozinha). Toda regra
--      que dizia "aberta" passa a tratar aberta|em_andamento como "viva":
--      guarda, reorder, lembretes (índice e rotina).
--   4) Guarda por árvore: dono/criador da MÃE mandam nas subtarefas; a mãe
--      mantém a regra atual (dono conclui, criador cancela, admin tudo).
--      Time da empresa (consultor + colaborador na regra do Meu trabalho =
--      vínculo OU tarefa em aberto) pode CRIAR subtarefa.
--   5) RPCs: personal_subtask_create, personal_task_set_status; conclude
--      ganha p_with_subtasks (cascata com aviso); cancel cancela as
--      subtarefas vivas avisando; update ganha p_owner (troca de
--      responsável SÓ de subtarefa) e avisa o responsável; reopen reabre a
--      mãe concluída junto com a subtarefa; reorder e reminders_scan
--      aprendem o status novo. Assinaturas que mudam são DROPadas antes
--      (sobrecarga deixaria o PostgREST ambíguo).
--   6) personal_task_visible(p_root) + personal_company_team(p_company):
--      criadas AQUI, usadas nas policies só na 0201.
--
-- Aplicação: transação única (aditiva), lock_timeout 3s.
-- Reversão: supabase/migrations/reversao/0200_reversao.sql
-- Testes:   supabase/tests/0200_personal_subtasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 1) Colunas
-- ---------------------------------------------------------------------
alter table personal_tasks
  add column if not exists parent_id uuid references personal_tasks(id) on delete set null;
alter table personal_tasks
  add column if not exists referenced_paths text[] not null default '{}';

-- Status novo no CHECK.
alter table personal_tasks drop constraint personal_tasks_status_check;
alter table personal_tasks add constraint personal_tasks_status_check
  check (status in ('aberta','em_andamento','concluida','cancelada'));

-- ---------------------------------------------------------------------
-- 2) Índices
-- ---------------------------------------------------------------------
create index if not exists idx_pt_parent on personal_tasks (parent_id)
  where parent_id is not null;
-- Visibilidade por time e rodada B (plano de ação por empresa).
create index if not exists idx_pt_company on personal_tasks (company_id)
  where company_id is not null;
-- Lookup reverso do storage (0201): objeto -> tarefa que o referencia.
create index if not exists idx_pt_refs on personal_tasks using gin (referenced_paths);

-- Lembrete de tarefa em andamento continua valendo; fechada é só
-- concluída/cancelada (em_andamento tem closed_at nulo e não entra).
drop index if exists idx_pt_remind;
create index idx_pt_remind on personal_tasks (remind_at)
  where remind_at is not null and reminded_at is null
    and status in ('aberta','em_andamento');
drop index if exists idx_pt_closed;
create index idx_pt_closed on personal_tasks (closed_at desc)
  where status in ('concluida','cancelada');

-- ---------------------------------------------------------------------
-- 3) referenced_paths: cálculo + trigger + backfill
-- ---------------------------------------------------------------------
-- Caminhos do bucket personal-files citados por UMA tarefa: os anexos
-- (path já relativo ao bucket) e as imagens embutidas no HTML gravado
-- (data-storage-path="personal-files/{caminho}" — formato do sanitizador,
-- ver src/lib/private-image-refs.ts).
create or replace function personal_refs_compute(p_description text, p_attachments jsonb)
returns text[] language sql immutable as $$
  select coalesce(array(
    select distinct r from (
      select e->>'path' as r
        from jsonb_array_elements(
               case when jsonb_typeof(coalesce(p_attachments, '[]'::jsonb)) = 'array'
                    then p_attachments else '[]'::jsonb end) e
      union all
      select m[1]
        from regexp_matches(coalesce(p_description, ''),
               'data-storage-path\s*=\s*["'']personal-files/([^"'']+)["'']', 'g') m
    ) s
    where r is not null and btrim(r) <> ''
  ), '{}');
$$;
revoke all on function personal_refs_compute(text, jsonb) from public, anon;
grant execute on function personal_refs_compute(text, jsonb) to authenticated, service_role;

create or replace function personal_refs_sync()
returns trigger language plpgsql as $$
begin
  new.referenced_paths := personal_refs_compute(new.description, new.description_attachments);
  return new;
end $$;

drop trigger if exists pt_refs_sync_trg on personal_tasks;
create trigger pt_refs_sync_trg
  before insert or update of description, description_attachments
  on personal_tasks
  for each row execute function personal_refs_sync();

update personal_tasks
   set referenced_paths = personal_refs_compute(description, description_attachments)
 where description is not null or description_attachments <> '[]'::jsonb;

-- ---------------------------------------------------------------------
-- 4) Árvore: um nível, sem lembrete, empresa herdada (triggers)
-- ---------------------------------------------------------------------
create or replace function personal_tree_check()
returns trigger language plpgsql as $$
declare
  v_parent personal_tasks;
begin
  -- parent_id é fixado na criação; a única mudança permitida é X -> NULL
  -- (caminho do ON DELETE SET NULL, que promove a subtarefa a raiz).
  if tg_op = 'UPDATE'
     and new.parent_id is distinct from old.parent_id
     and new.parent_id is not null then
    raise exception 'Subtarefa não muda de tarefa principal.';
  end if;
  if new.parent_id is not null then
    select * into v_parent from personal_tasks where id = new.parent_id;
    if v_parent.id is null then
      raise exception 'Tarefa principal não encontrada.';
    end if;
    if v_parent.parent_id is not null then
      raise exception 'Subtarefa não tem subtarefas.';
    end if;
    if v_parent.kind <> 'tarefa' then
      raise exception 'Lembrete não tem subtarefas.';
    end if;
    if new.kind <> 'tarefa' then
      raise exception 'Subtarefa não pode ser lembrete.';
    end if;
    -- Empresa SEMPRE herdada da mãe (criação e qualquer edição).
    new.company_id := v_parent.company_id;
  end if;
  return new;
end $$;

drop trigger if exists pt_tree_check_trg on personal_tasks;
create trigger pt_tree_check_trg
  before insert or update on personal_tasks
  for each row execute function personal_tree_check();

create or replace function personal_tree_sync()
returns trigger language plpgsql as $$
begin
  -- (a) Empresa da RAIZ mudou -> subtarefas acompanham (o BEFORE delas
  -- re-herda o mesmo valor; subtarefa não tem filhas, não há recursão).
  if new.parent_id is null and new.company_id is distinct from old.company_id then
    update personal_tasks set company_id = new.company_id where parent_id = new.id;
  end if;
  -- (b) Primeira subtarefa em andamento/concluída põe a mãe ABERTA em
  -- andamento. A mãe nunca é concluída automaticamente.
  if new.parent_id is not null
     and new.status is distinct from old.status
     and new.status in ('em_andamento','concluida') then
    update personal_tasks set status = 'em_andamento'
     where id = new.parent_id and status = 'aberta';
  end if;
  return null;
end $$;

drop trigger if exists pt_tree_sync_trg on personal_tasks;
create trigger pt_tree_sync_trg
  after update on personal_tasks
  for each row execute function personal_tree_sync();

-- ---------------------------------------------------------------------
-- 5) Time da empresa + visibilidade por árvore (policies só na 0201)
-- ---------------------------------------------------------------------
-- "Time da empresa" = consultor da empresa OU colaborador responsável na
-- MESMA regra do Meu trabalho (collaborator_portfolio, 0090): vínculo em
-- company_collaborators OU tarefa EM ABERTO (a_fazer/iniciada) na empresa.
-- (my_collaborator_companies NÃO serve: inclui empresa só com tarefa já
-- concluída, mais larga que o Meu trabalho.)
create or replace function personal_company_team(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_company is not null and (
    exists (select 1 from company_consultants cc
             where cc.company_id = p_company and cc.consultant_id = auth.uid())
    or exists (select 1 from company_collaborators cb
                where cb.company_id = p_company and cb.collaborator_id = auth.uid())
    or exists (select 1 from task_instances ti
                where ti.company_id = p_company and ti.collaborator_id = auth.uid()
                  and ti.status in ('a_fazer','iniciada'))
  );
$$;
revoke all on function personal_company_team(uuid) from public, anon;
grant execute on function personal_company_team(uuid) to authenticated, service_role;

-- Visível para: admin; dono/criador de QUALQUER tarefa da árvore (p_root é
-- a raiz, via coalesce(parent_id, id) — árvore de um nível, sem recursão);
-- e, quando a árvore tem empresa, o time dela.
create or replace function personal_task_visible(p_root uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select (select is_admin())
    or exists (
      select 1 from personal_tasks t
       where (t.id = p_root or t.parent_id = p_root)
         and (t.owner_id = auth.uid() or t.created_by = auth.uid())
    )
    or personal_company_team((select company_id from personal_tasks where id = p_root));
$$;
revoke all on function personal_task_visible(uuid) from public, anon;
grant execute on function personal_task_visible(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6) Guarda por árvore (interna, não exposta a authenticated)
-- ---------------------------------------------------------------------
-- "Vivo" = aberta|em_andamento. Na SUBTAREFA, dono/criador da mãe podem
-- tudo; na mãe (e em tarefa solta) valem as regras de sempre: editar =
-- dono|criador, concluir = dono, cancelar = criador; admin tudo.
create or replace function personal_task_guard(p_task uuid, p_mode text)
returns personal_tasks language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
  v_uid uuid := auth.uid();
  v_tree_mgr boolean := false;
begin
  select * into v from personal_tasks where id = p_task for update;
  if v.id is null then
    raise exception 'Item não encontrado.';
  end if;
  if v.status not in ('aberta','em_andamento') then
    raise exception 'Só itens abertos podem ser alterados.';
  end if;
  if v.parent_id is not null then
    select coalesce(v_uid = m.owner_id or v_uid = m.created_by, false)
      into v_tree_mgr from personal_tasks m where m.id = v.parent_id;
  end if;
  -- coalesce: created_by nulo (criador excluído) não escapa do raise.
  if not coalesce(
    (select is_admin())
    or v_tree_mgr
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
-- 7) Criar subtarefa (criação rápida: título + responsável/prazo/prioridade)
-- ---------------------------------------------------------------------
create or replace function personal_subtask_create(
  p_parent uuid, p_owner uuid, p_title text,
  p_due timestamptz default null,
  p_priority text default 'media'
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  m personal_tasks;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_id uuid;
  v_name text;
begin
  if v_uid is null or not is_internal_profile(v_uid) then
    raise exception 'Apenas usuários internos.' using errcode = '42501';
  end if;
  if p_owner is null or not is_internal_profile(p_owner) then
    raise exception 'Escolha um responsável interno.';
  end if;
  if v_title is null then
    raise exception 'Informe o título.';
  end if;
  if p_priority not in ('baixa','media','alta') then
    raise exception 'Prioridade inválida.';
  end if;
  select * into m from personal_tasks where id = p_parent for update;
  if m.id is null then
    raise exception 'Tarefa principal não encontrada.';
  end if;
  if m.parent_id is not null then
    raise exception 'Subtarefa não tem subtarefas.';
  end if;
  if m.kind <> 'tarefa' then
    raise exception 'Lembrete não tem subtarefas.';
  end if;
  if m.status not in ('aberta','em_andamento') then
    raise exception 'Só tarefas abertas recebem subtarefas.';
  end if;
  -- Dono/criador da mãe, admin, ou time da empresa da árvore.
  if not (coalesce((select is_admin()) or v_uid = m.owner_id or v_uid = m.created_by, false)
          or personal_company_team(m.company_id)) then
    raise exception 'Sem permissão para esta ação.' using errcode = '42501';
  end if;

  insert into personal_tasks
    (kind, owner_id, created_by, title, company_id, priority, due_at, parent_id, sort_order)
  values
    ('tarefa', p_owner, v_uid, v_title, m.company_id, p_priority, p_due, p_parent,
     -- ordem própria dentro da mãe: entra no fim, sem empate
     (select coalesce(max(sort_order), 0) + 1 from personal_tasks where parent_id = p_parent))
  returning id into v_id;

  -- Atribuída a outra pessoa: aviso com o nome da mãe no texto.
  if p_owner <> v_uid then
    select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
      into v_name from profiles pr where pr.id = v_uid;
    perform push_notification(
      p_owner, 'pessoal_atribuida',
      'Nova subtarefa: ' || v_title,
      'De ' || v_name || ', em "' || m.title || '"'
        || case when p_due is null then ''
           else ', prazo ' || to_char(p_due at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') end,
      m.company_id, 'personal_task', v_id, v_uid);
  end if;

  return v_id;
end $$;
revoke all on function personal_subtask_create(uuid, uuid, text, timestamptz, text) from public, anon;
grant execute on function personal_subtask_create(uuid, uuid, text, timestamptz, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8) Status manual (Aberta <-> Em andamento). Concluir/cancelar/reabrir
--    continuam nas RPCs próprias; o trigger cuida da mãe.
-- ---------------------------------------------------------------------
create or replace function personal_task_set_status(p_task uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks;
begin
  if p_status not in ('aberta','em_andamento') then
    raise exception 'Status inválido.';
  end if;
  v := personal_task_guard(p_task, 'editar');
  if v.kind <> 'tarefa' then
    raise exception 'Lembrete não tem andamento.';
  end if;
  update personal_tasks set status = p_status where id = p_task;
end $$;
revoke all on function personal_task_set_status(uuid, text) from public, anon;
grant execute on function personal_task_set_status(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9) Concluir: ganha p_with_subtasks (mãe com subtarefas vivas pode levar
--    todas junto, avisando cada responsável). Assinatura muda -> DROP.
-- ---------------------------------------------------------------------
drop function if exists personal_task_conclude(uuid);
create function personal_task_conclude(p_task uuid, p_with_subtasks boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'concluir');
  v_uid uuid := auth.uid();
  v_actor text;
  r record;
  v_mowner uuid;
  v_mtitle text;
begin
  select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
    into v_actor from profiles pr where pr.id = v_uid;

  -- Cascata pedida na tela ("Concluir todas"): conclui as subtarefas vivas
  -- antes da mãe, avisando cada responsável (push ignora auto-aviso).
  if v.parent_id is null and p_with_subtasks then
    for r in
      select * from personal_tasks
       where parent_id = p_task and status in ('aberta','em_andamento')
       for update
    loop
      update personal_tasks set status = 'concluida', concluded_at = now()
       where id = r.id;
      perform push_notification(
        r.owner_id, 'pessoal_alterada',
        'Subtarefa concluída: ' || r.title,
        'Por ' || v_actor || ', junto com a tarefa "' || v.title || '"',
        v.company_id, 'personal_task', r.id, v_uid);
    end loop;
  end if;

  update personal_tasks set status = 'concluida', concluded_at = now()
   where id = p_task;

  -- Subtarefa concluída por quem não é o dono da mãe -> dono da mãe sabe.
  if v.parent_id is not null then
    select owner_id, title into v_mowner, v_mtitle
      from personal_tasks where id = v.parent_id;
    if v_mowner is not null and v_mowner <> v_uid then
      perform push_notification(
        v_mowner, 'pessoal_alterada',
        'Subtarefa concluída: ' || v.title,
        'Por ' || v_actor || ', em "' || coalesce(v_mtitle, 'tarefa') || '"',
        v.company_id, 'personal_task', v.id, v_uid);
    end if;
  end if;
end $$;
revoke all on function personal_task_conclude(uuid, boolean) from public, anon;
grant execute on function personal_task_conclude(uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 10) Cancelar: mãe cancela as subtarefas vivas (avisando responsáveis);
--     subtarefa cancelada avisa também o dono da mãe. Mesma assinatura.
-- ---------------------------------------------------------------------
create or replace function personal_task_cancel(p_task uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'cancelar');
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_actor text;
  r record;
  v_mowner uuid;
  v_mtitle text;
begin
  select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
    into v_actor from profiles pr where pr.id = v_uid;

  -- Cancelar a mãe leva as subtarefas vivas junto, cada responsável avisado.
  if v.parent_id is null then
    for r in
      select * from personal_tasks
       where parent_id = p_task and status in ('aberta','em_andamento')
       for update
    loop
      update personal_tasks set status = 'cancelada', cancelled_at = now(),
             cancel_reason = v_reason
       where id = r.id;
      perform push_notification(
        r.owner_id, 'pessoal_alterada',
        'Subtarefa cancelada: ' || r.title,
        'Por ' || v_actor || ', com a tarefa "' || v.title || '"'
          || case when v_reason is null then '' else ': ' || v_reason end,
        v.company_id, 'personal_task', r.id, v_uid);
    end loop;
  end if;

  update personal_tasks set status = 'cancelada', cancelled_at = now(),
         cancel_reason = v_reason
   where id = p_task;

  -- Aviso de sempre ao dono do item, quando quem cancela não é ele.
  if v_uid <> v.owner_id then
    perform push_notification(
      v.owner_id, 'pessoal_alterada', 'Item cancelado: ' || v.title,
      'Por ' || v_actor || case when v_reason is null then '' else ': ' || v_reason end,
      v.company_id, 'personal_task', p_task, v_uid);
  end if;

  -- Subtarefa cancelada: o dono da MÃE também fica sabendo (sem duplicar
  -- quando ele é o próprio responsável, já avisado acima).
  if v.parent_id is not null then
    select owner_id, title into v_mowner, v_mtitle
      from personal_tasks where id = v.parent_id;
    if v_mowner is not null and v_mowner <> v_uid and v_mowner <> v.owner_id then
      perform push_notification(
        v_mowner, 'pessoal_alterada',
        'Subtarefa cancelada: ' || v.title,
        'Por ' || v_actor || ', em "' || coalesce(v_mtitle, 'tarefa') || '"'
          || case when v_reason is null then '' else ': ' || v_reason end,
        v.company_id, 'personal_task', v.id, v_uid);
    end if;
  end if;
end $$;
revoke all on function personal_task_cancel(uuid, text) from public, anon;
grant execute on function personal_task_cancel(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11) Editar: ganha p_owner (troca de responsável SÓ de subtarefa). Para
--     subtarefa a empresa é herdada (p_company ignorado). Prazo/lembrete/
--     responsável alterados por OUTRA pessoa avisam o responsável (0196 já
--     avisava prazo/lembrete; o alvo passa a ser o responsável FINAL).
--     Assinatura muda -> DROP.
-- ---------------------------------------------------------------------
drop function if exists personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz);
create function personal_task_update(
  p_task uuid, p_title text,
  p_description text default null,
  p_attachments jsonb default '[]'::jsonb,
  p_company uuid default null,
  p_priority text default 'media',
  p_due timestamptz default null,
  p_remind timestamptz default null,
  p_owner uuid default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'editar');
  v_uid uuid := auth.uid();
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_new_due timestamptz := case when v.kind = 'lembrete' then null else p_due end;
  v_new_owner uuid := coalesce(p_owner, v.owner_id);
  v_new_company uuid := case when v.parent_id is not null then v.company_id else p_company end;
  v_due_changed boolean;
  v_remind_changed boolean;
  v_owner_changed boolean := v_new_owner is distinct from v.owner_id;
  v_actor text;
  v_mtitle text;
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
  if v_new_company is not null and not company_exists(v_new_company) then
    raise exception 'Empresa não encontrada.';
  end if;
  if p_attachments is not null and jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'Anexos inválidos.';
  end if;
  if v_owner_changed then
    if v.parent_id is null then
      raise exception 'Só subtarefa troca de responsável.';
    end if;
    if not is_internal_profile(v_new_owner) then
      raise exception 'Escolha um responsável interno.';
    end if;
  end if;

  update personal_tasks set
    title = v_title,
    description = p_description,
    description_attachments = coalesce(p_attachments, '[]'::jsonb),
    company_id = v_new_company,
    priority = p_priority,
    due_at = v_new_due,
    remind_at = p_remind,
    owner_id = v_new_owner,
    -- lembrete remarcado volta a valer (a rotina avisa de novo)
    reminded_at = case when p_remind is distinct from remind_at then null else reminded_at end
  where id = p_task;

  v_due_changed := v_new_due is distinct from v.due_at;
  v_remind_changed := p_remind is distinct from v.remind_at;

  select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'colega')
    into v_actor from profiles pr where pr.id = v_uid;
  if v.parent_id is not null then
    select title into v_mtitle from personal_tasks where id = v.parent_id;
  end if;

  -- Troca de responsável (subtarefa): o NOVO responsável fica sabendo.
  if v_owner_changed and v_new_owner <> v_uid then
    perform push_notification(
      v_new_owner, 'pessoal_alterada',
      'Subtarefa agora é sua: ' || v_title,
      'Por ' || v_actor || ', em "' || coalesce(v_mtitle, 'tarefa') || '"'
        || case when v_new_due is null then ''
           else ', prazo ' || to_char(v_new_due at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') end,
      v_new_company, 'personal_task', p_task, v_uid);
  end if;

  -- Prazo / data do lembrete alterados por quem NÃO é o responsável final:
  -- o responsável fica sabendo (mesma regra da 0196, alvo = responsável
  -- FINAL para a troca de dono + prazo na mesma gravação não avisar dobrado).
  if v_uid <> v_new_owner and not v_owner_changed and (v_due_changed or v_remind_changed) then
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
      v_new_owner, 'pessoal_alterada', v_title_pref || v_title,
      'Por ' || v_actor
        || case when v.parent_id is null then '' else ', em "' || coalesce(v_mtitle, 'tarefa') || '"' end
        || case when v_new_when is null then ' (sem data)'
           else ', ' || v_what
                || to_char(v_new_when at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') end,
      v_new_company, 'personal_task', p_task, v_uid);
  end if;
end $$;
revoke all on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz, uuid) from public, anon;
grant execute on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 12) Reabrir: dono/criador da mãe reabrem subtarefas; reabrir subtarefa
--     de mãe CONCLUÍDA reabre a mãe (em_andamento) avisando o dono dela.
--     Mãe CANCELADA não ressuscita por tabela: reabra a principal antes.
-- ---------------------------------------------------------------------
create or replace function personal_task_reopen(p_task uuid)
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
revoke all on function personal_task_reopen(uuid) from public, anon;
grant execute on function personal_task_reopen(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 13) Reordenar: status vivo + dono/criador da mãe mandam nas irmãs.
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
     and t.status in ('aberta','em_andamento')
     and (
       (select is_admin())
       or t.owner_id = v_uid
       or t.created_by = v_uid
       or exists (select 1 from personal_tasks m
                   where m.id = t.parent_id
                     and (m.owner_id = v_uid or m.created_by = v_uid))
     );
end $$;
revoke all on function personal_task_reorder(uuid[]) from public, anon;
grant execute on function personal_task_reorder(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 14) Lembretes: tarefa em andamento continua avisando.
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
       where pt.status in ('aberta','em_andamento') and pt.remind_at is not null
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
