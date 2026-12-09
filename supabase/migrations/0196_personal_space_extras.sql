-- =====================================================================
-- CRM/Timer - Monvatti :: 0196 — Espaço pessoal: ajustes (ADITIVA)
-- =====================================================================
-- Rodada de ajustes sobre o espaço pessoal (0194+0195), antes do commit:
--
--   1) closed_at: carimbo de FECHAMENTO (conclusão OU cancelamento), coluna
--      gerada + índice, para ordenar e PAGINAR a seção "Concluídas" no banco
--      (as abertas passam a vir sem limite; as fechadas, 50 por vez).
--   2) personal_task_reopen(p_task): concluida|cancelada -> aberta, limpando
--      concluded_at/cancelled_at/cancel_reason. Dono reabre o que concluiu;
--      criador reabre o que cancelou; admin reabre tudo. NÃO mexe em
--      reminded_at (lembrete já avisado não reavisa; só volta a avisar se a
--      data for alterada depois, via personal_task_update).
--   3) Tipo novo no sino: 'pessoal_alterada'. Quando QUEM altera não é o dono
--      (criador ou admin) e muda o prazo / a data do lembrete ou CANCELA, o
--      dono recebe aviso. Edição do próprio dono não avisa ninguém.
--   4) Arquivos (bucket personal-files): caminho passa a ser
--      {owner_id}/{creator_id}/{uuid}/{arquivo}. Leitura/edição por DONO (1º
--      segmento), CRIADOR (2º) e admin — ninguém mais. Upload idem (dono,
--      criador ou admin), para a pasta de um dono interno. Antes qualquer
--      interno subia na pasta de qualquer colega e o criador não via os
--      arquivos que o dono anexava.
--
-- Aplicação: transação única (aditiva), lock_timeout 3s.
-- Reversão: supabase/migrations/reversao/0196_reversao.sql
-- Testes:   S10–S14 em supabase/tests/0194_personal_tasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 1) closed_at + índice (paginação da seção Concluídas no banco)
-- ---------------------------------------------------------------------
alter table personal_tasks
  add column if not exists closed_at timestamptz
  generated always as (coalesce(concluded_at, cancelled_at)) stored;
create index if not exists idx_pt_closed
  on personal_tasks (closed_at desc) where status <> 'aberta';

-- ---------------------------------------------------------------------
-- 2) Reabrir
-- ---------------------------------------------------------------------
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
end $$;
revoke all on function personal_task_reopen(uuid) from public, anon;
grant execute on function personal_task_reopen(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3) Tipo novo no sino
-- ---------------------------------------------------------------------
alter table notifications drop constraint notifications_type_check;
alter table notifications add constraint notifications_type_check check (type = any (array[
  'mencionado','resposta_recebida','tarefa_atribuida','tarefa_recorrente_atribuida',
  'listagem_ajuste_solicitado','reuniao_convite','reuniao_cancelada',
  'empresa_onboarding','empresa_renovacao',
  'digisac_sync_auth','digisac_sync_error','digisac_sync_stalled',
  'reuniao_em_andamento','reuniao_encerrada_auto','reuniao_fora_google',
  'agenda_conta_diferente','agenda_evento_apagado',
  'pessoal_atribuida','pessoal_lembrete','pessoal_alterada'
]));

-- ---------------------------------------------------------------------
-- 4) personal_task_update: agora avisa o dono quando quem altera não é ele
--    e muda prazo / data do lembrete. (Mesmo corpo da 0194 + o aviso.)
-- ---------------------------------------------------------------------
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
    -- lembrete remarcado volta a valer (a rotina avisa de novo)
    reminded_at = case when p_remind is distinct from remind_at then null else reminded_at end
  where id = p_task;

  -- Aviso ao DONO: só quando QUEM altera não é ele (criador ou admin) e muda o
  -- prazo ou a data do lembrete. push_notification já ignora auto-aviso
  -- (p_user = p_actor), mas a condição explícita evita avisar à toa em edição
  -- de título/descrição/prioridade.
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
--    personal_task_cancel: avisa o dono quando quem cancela não é ele.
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

  -- Cancelar é ação de criador|admin (a guarda garante). Se não for o dono,
  -- o dono fica sabendo no sino (o item saiu da lista dele).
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
-- 5) Storage: caminho {owner_id}/{creator_id}/{uuid}/{arquivo}
-- ---------------------------------------------------------------------
-- Leitura/edição: DONO (1º segmento), CRIADOR (2º) e admin. Ninguém mais.
drop policy if exists personal_files_select on storage.objects;
create policy personal_files_select on storage.objects
  for select using (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (
      (storage.foldername(name))[1] = (select auth.uid()::text)
      or (storage.foldername(name))[2] = (select auth.uid()::text)
      or (select is_admin())
    )
  );

-- Upload: para a pasta {dono}/{criador}/… (os dois UUIDs no regex tornam o
-- cast seguro). Só o dono, o criador (= quem cria/edita o item) ou o admin
-- sobem; o dono tem de ser um perfil interno.
drop policy if exists personal_files_insert on storage.objects;
create policy personal_files_insert on storage.objects
  for insert with check (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (select is_internal_profile(auth.uid()))
    and is_internal_profile(((storage.foldername(name))[1])::uuid)
    and (
      (storage.foldername(name))[1] = (select auth.uid()::text)
      or (storage.foldername(name))[2] = (select auth.uid()::text)
      or (select is_admin())
    )
  );

-- Apagar: quem enviou, dono (1º), criador (2º) ou admin.
drop policy if exists personal_files_delete on storage.objects;
create policy personal_files_delete on storage.objects
  for delete using (
    bucket_id = 'personal-files'
    and (
      owner_id = (select auth.uid()::text)
      or (storage.foldername(name))[1] = (select auth.uid()::text)
      or (storage.foldername(name))[2] = (select auth.uid()::text)
      or (select is_admin())
    )
  );
