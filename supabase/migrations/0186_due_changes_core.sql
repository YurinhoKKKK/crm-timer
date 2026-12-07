-- =====================================================================
-- CRM/Timer - Monvatti :: 0186 — Histórico de prazos + atraso permanente (núcleo)
-- =====================================================================
-- PARTE 1 (núcleo) desta frente. As funções de RELATÓRIO que calculam atraso
-- (atrasos_*, company_overview, task_group_stats, team_capacity*, dashboard
-- counts, collaborator_*) e o front são atualizados na 0187 / no app, no MESMO
-- deploy — sem isso o sistema fica inconsistente. Esta 0186 cria:
--   1) task_due_changes: histórico de cada mudança de prazo (quem, quando, por
--      quê). source = 'usuario' (gravado pelo gatilho) ou 'legado' (backfill).
--   2) task_instances.late_since: carimbo do PRIMEIRO prazo vencido enquanto a
--      tarefa estava aberta. Nunca é apagado por mudança de prazo (uma vez
--      atrasada, sempre atrasada).
--   3) Gatilho BEFORE UPDATE OF due_at: recusa a mudança sem motivo, grava o
--      histórico e carimba late_since. Ajuste do sistema (app.due_change_system)
--      passa reto, sem motivo nem histórico.
--   4) task_is_late(...): a REGRA ÚNICA de "atrasada", usada pelo app e pelos
--      relatórios.
--   5) sync_template_instances / sync_standard_task ganham p_reason (a
--      propagação do admin é uma mudança de prazo do usuário: pede motivo).
--   6) Backfill dos 17 eventos 'ocorrencia_prazo_alterado'.
-- Reversão: supabase/migrations/reversao/0186_reversao.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) task_due_changes
-- ---------------------------------------------------------------------
-- source:
--   'usuario' = reagendamento normal (edição da ocorrência pelo consultor, ou
--               edição do prazo de um template de tarefa ÚNICA pelo admin).
--               CONTA para a etiqueta "Reagendada".
--   'regra'   = mudança de regra que propaga em lote (template RECORRENTE ou
--               tarefa PADRÃO): grava o histórico, preserva o atraso, mas NÃO
--               conta para "Reagendada".
--   'legado'  = backfill dos eventos antigos.
create table task_due_changes (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task_instances(id) on delete cascade,
  old_due_at timestamptz,
  new_due_at timestamptz,
  changed_by uuid references profiles(id) on delete set null,
  changed_at timestamptz not null default now(),
  reason text not null,
  source text not null check (source in ('usuario', 'regra', 'legado'))
);
create index task_due_changes_task_idx on task_due_changes (task_id, changed_at);

alter table task_due_changes enable row level security;

-- Lê quem lê a tarefa: o exists delega à RLS de task_instances (ti_select), que
-- escopa admin (todas), consultor (empresas dele), colaborador (tarefas dele).
create policy tdc_select on task_due_changes
  for select using (
    exists (select 1 from task_instances ti where ti.id = task_due_changes.task_id)
  );
-- Sem policy de insert/update/delete: ninguém escreve direto. Só o gatilho
-- (SECURITY DEFINER, dono da tabela) e o backfill (migração) gravam.

-- ---------------------------------------------------------------------
-- 2) late_since
-- ---------------------------------------------------------------------
alter table task_instances add column late_since timestamptz;

comment on column task_instances.late_since is
  'Primeiro prazo vencido enquanto a tarefa estava aberta (carimbado pelo gatilho ao prolongar um prazo já vencido). Nunca apagado por mudança de prazo.';

-- ---------------------------------------------------------------------
-- 3) Gatilho de mudança de prazo
-- ---------------------------------------------------------------------
-- O motivo chega por GUC de transação app.due_change_reason (setada pela RPC/
-- action que muda o prazo, na MESMA transação do UPDATE). app.due_change_system
-- = 'on' marca ajuste do sistema (feriado/recomputo): passa reto. SECURITY
-- DEFINER para o insert no histórico furar a RLS (que bloqueia escrita direta).
create or replace function task_due_change_trg()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_reason text;
  v_source text;
begin
  -- Prazo não mudou (o editor manda o mesmo valor): nada a fazer.
  if new.due_at is not distinct from old.due_at then
    return new;
  end if;

  -- Ajuste do sistema: sem motivo, sem histórico, sem late_since. Este flag só
  -- é ligado por funções INTERNAS (geração/feriado) — nenhuma RPC exposta ao
  -- usuário aceita parâmetro ou caminho que o ligue.
  if coalesce(current_setting('app.due_change_system', true), '') = 'on' then
    return new;
  end if;

  v_reason := nullif(btrim(coalesce(current_setting('app.due_change_reason', true), '')), '');
  if v_reason is null then
    raise exception 'Informe o motivo da alteração de prazo.';
  end if;

  -- Origem: 'regra' só quando a função que propaga a setou; qualquer outro
  -- valor (ou ausência) é reagendamento normal 'usuario'. 'legado' nunca vem
  -- por aqui (só no backfill).
  v_source := case when coalesce(current_setting('app.due_change_source', true), '') = 'regra'
                   then 'regra' else 'usuario' end;

  -- Já estava vencida e aberta no momento da mudança: carimba o atraso (uma
  -- vez; prolongamentos seguintes não sobrescrevem o primeiro vencimento).
  -- Vale para QUALQUER origem (inclusive 'regra').
  if old.due_at is not null and old.due_at < now()
     and old.status in ('a_fazer', 'iniciada')
     and new.late_since is null then
    new.late_since := old.due_at;
  end if;

  insert into task_due_changes (task_id, old_due_at, new_due_at, changed_by, reason, source)
  values (new.id, old.due_at, new.due_at, auth.uid(), v_reason, v_source);

  return new;
end;
$$;

create trigger trg_task_due_change
  before update of due_at on task_instances
  for each row execute function task_due_change_trg();

-- ---------------------------------------------------------------------
-- 4) Regra única de "atrasada"
-- ---------------------------------------------------------------------
-- late_since não nulo (atraso permanente) OU aberta e vencida OU finalizada
-- depois do prazo. STABLE (usa now()).
create or replace function task_is_late(
  p_status task_status,
  p_due_at timestamptz,
  p_finished_at timestamptz,
  p_late_since timestamptz
) returns boolean language sql stable set search_path = public as $$
  select p_late_since is not null
      or (p_status in ('a_fazer', 'iniciada') and p_due_at is not null and p_due_at < now())
      or (p_status = 'finalizada' and p_finished_at is not null
          and p_due_at is not null and p_finished_at > p_due_at);
$$;

revoke all on function public.task_is_late(task_status, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function public.task_is_late(task_status, timestamptz, timestamptz, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5) sync_template_instances e sync_standard_task ganham p_reason
-- ---------------------------------------------------------------------
-- A propagação do admin é uma mudança de prazo do USUÁRIO: seta o GUC do motivo
-- para o gatilho registrar o histórico. Mantém suppress_prazo_event (feed) onde
-- já existia. DROP+CREATE para acrescentar o parâmetro.
drop function if exists public.sync_template_instances(uuid);
create function sync_template_instances(p_template uuid, p_reason text default null)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  tmpl record;
  updated_count integer := 0;
begin
  select * into tmpl from task_templates where id = p_template;
  if not found then
    return 0;
  end if;

  if not (is_admin() or tmpl.company_id in (select my_consultant_companies())) then
    raise exception 'not authorized';
  end if;

  perform set_config('app.suppress_resp_event', 'on', true);
  perform set_config('app.suppress_prazo_event', 'on', true);
  -- Motivo para o gatilho task_due_change (só é cobrado se due_at mudar).
  perform set_config('app.due_change_reason', coalesce(p_reason, ''), true);
  -- Tarefa ÚNICA = reagendamento normal (conta "Reagendada"); RECORRENTE =
  -- mudança de regra (histórico sim, "Reagendada" não).
  perform set_config('app.due_change_source',
    case when tmpl.kind = 'unica' then 'usuario' else 'regra' end, true);

  update task_instances ti
  set collaborator_id = tmpl.collaborator_id,
      company_id      = tmpl.company_id,
      title           = tmpl.title,
      description     = tmpl.description,
      description_attachments = tmpl.description_attachments,
      instructions    = tmpl.instructions,
      task_date       = case when tmpl.kind = 'unica' then tmpl.start_date else ti.task_date end,
      due_at          = (
        ((case when tmpl.kind = 'unica' then tmpl.start_date else ti.task_date end)::text
          || ' ' || coalesce(tmpl.due_time, '23:59')::text)::timestamp
          at time zone 'America/Sao_Paulo'
      )
  where ti.template_id = p_template
    and ti.status in ('a_fazer', 'iniciada');

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;
revoke all on function public.sync_template_instances(uuid, text) from public, anon;
grant execute on function public.sync_template_instances(uuid, text) to authenticated, service_role;

drop function if exists public.sync_standard_task(uuid);
create function sync_standard_task(p_standard uuid, p_reason text default null)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  std record;
  updated_count integer := 0;
begin
  select * into std from standard_tasks where id = p_standard;
  if not found then
    return 0;
  end if;

  if not is_admin() then
    raise exception 'not authorized';
  end if;

  update task_templates
  set title        = std.title,
      description  = std.description,
      instructions = std.instructions,
      kind         = std.kind,
      weekdays     = case when std.kind = 'diaria' then std.weekdays else '{}' end,
      due_time     = std.due_time
  where standard_task_id = p_standard;

  perform set_config('app.due_change_reason', coalesce(p_reason, ''), true);
  -- Tarefa PADRÃO = mudança de regra: histórico com source 'regra', sem contar
  -- "Reagendada".
  perform set_config('app.due_change_source', 'regra', true);

  update task_instances ti
  set title        = std.title,
      description  = std.description,
      instructions = std.instructions,
      due_at       = (
        (ti.task_date::text || ' ' || coalesce(std.due_time, '23:59')::text)::timestamp
          at time zone 'America/Sao_Paulo'
      )
  from task_templates tt
  where ti.template_id = tt.id
    and tt.standard_task_id = p_standard
    and ti.status = 'a_fazer';

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;
revoke all on function public.sync_standard_task(uuid, text) from public, anon;
grant execute on function public.sync_standard_task(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5b) RPC de edição da OCORRÊNCIA (consultor) — seta o motivo na transação
-- ---------------------------------------------------------------------
-- O editor de ocorrência fazia UPDATE direto; agora passa por aqui para o
-- motivo chegar ao gatilho na MESMA transação. SECURITY INVOKER: a RLS
-- (ti_update_collaborator) continua sendo a fronteira. source 'usuario'
-- (reagendamento normal). NUNCA liga app.due_change_system (trava da decisão 3):
-- não há parâmetro nem caminho aqui para pular o motivo.
create or replace function public.update_task_instance(
  p_task uuid,
  p_title text,
  p_description text,
  p_description_attachments jsonb,
  p_instructions text,
  p_due_at timestamptz,
  p_collaborator_id uuid,
  p_reason text default null
) returns void
language plpgsql security invoker set search_path = public
as $$
begin
  perform set_config('app.due_change_reason', coalesce(p_reason, ''), true);
  perform set_config('app.due_change_source', 'usuario', true);
  update task_instances
  set title = p_title,
      description = p_description,
      description_attachments = coalesce(p_description_attachments, '[]'::jsonb),
      instructions = p_instructions,
      due_at = p_due_at,
      collaborator_id = p_collaborator_id
  where id = p_task;
  if not found then
    raise exception 'Tarefa não encontrada (ou sem acesso a ela).';
  end if;
end;
$$;
revoke all on function public.update_task_instance(uuid, text, text, jsonb, text, timestamptz, uuid, text) from public, anon;
grant execute on function public.update_task_instance(uuid, text, text, jsonb, text, timestamptz, uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6) Backfill dos 17 eventos 'ocorrencia_prazo_alterado'
-- ---------------------------------------------------------------------
-- Uma linha de histórico por evento (source 'legado'), com o motivo padrão.
-- A inserção direta é da MIGRAÇÃO (não passa pela RLS/gatilho).
insert into task_due_changes (task_id, old_due_at, new_due_at, changed_by, changed_at, reason, source)
select
  (e.details->>'taskId')::uuid,
  (e.details->>'de')::timestamptz,
  (e.details->>'para')::timestamptz,
  e.actor_id,
  e.created_at,
  'Motivo não registrado (alteração anterior ao registro)',
  'legado'
from company_events e
where e.event_type = 'ocorrencia_prazo_alterado'
  and (e.details->>'taskId') is not null
  and exists (select 1 from task_instances ti where ti.id = (e.details->>'taskId')::uuid);

-- late_since: quando o prazo ANTIGO já estava vencido no momento da mudança
-- (de < created_at) e a tarefa não estava finalizada antes disso. Entre vários
-- eventos elegíveis da mesma tarefa, o PRIMEIRO vencimento (menor 'de').
with elegiveis as (
  select
    (e.details->>'taskId')::uuid as task_id,
    min((e.details->>'de')::timestamptz) as primeiro_vencido
  from company_events e
  join task_instances ti on ti.id = (e.details->>'taskId')::uuid
  where e.event_type = 'ocorrencia_prazo_alterado'
    and (e.details->>'de')::timestamptz < e.created_at
    and (ti.finished_at is null or ti.finished_at > e.created_at)
  group by (e.details->>'taskId')::uuid
)
update task_instances ti
set late_since = el.primeiro_vencido
from elegiveis el
where ti.id = el.task_id
  and ti.late_since is null;
