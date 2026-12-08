-- =====================================================================
-- CRM/Timer - Monvatti :: 0192 — Historico de atrasos e cancelamentos (ADITIVA)
-- =====================================================================
-- Ajustes da frente de atrasos (0190/0191) + base de dados para a dashboard
-- futura (a dashboard NAO e desta rodada):
--   1) task_late_episodes: um EPISODIO por prazo vencido (task_id +
--      missed_due_at), com copias do momento (empresa, responsavel, titulo,
--      is_daily_standard), a justificativa ligada e a RESOLUCAO gravada pelo
--      BANCO (gatilhos de prazo e de status): reprogramada | cancelada |
--      concluida | expirada | null enquanto aberto. Diarias padrao ENTRAM
--      (marcadas), mas continuam sem pedir justificativa.
--   2) task_cancellations: um registro por cancelamento (consultor ou
--      expiracao automatica), com motivo, origem e copias.
--   3) O historico sobrevive a exclusao da tarefa: task_due_changes,
--      task_late_justifications, task_late_episodes e task_cancellations
--      passam a ON DELETE SET NULL, com copias preenchidas. Linha com
--      task_id nulo: so admin le.
--   4) Sem "marcar como vista": o consultor resolve reprogramando
--      (task_reschedule, janela na lista) ou cancelando (task_cancel), sempre
--      com motivo. A RPC task_justification_mark_seen SO sai na 0193 (apos o
--      deploy do front novo). seen_at/seen_by ficam na tabela, sem uso.
--   5) late_counts/late_list v2: pendentes/aguardando lidos dos EPISODIOS
--      (com ensure na chamada: nada se perde entre execucoes da rotina),
--      nova etapa 'canceladas' (task_cancellations, mes corrente);
--      reprogramadas/concluidas seguem das colunas da instancia (late_since /
--      task_is_late), que SAO o registro dessas situacoes. Assinaturas novas
--      por DROP+CREATE com colunas extras no FIM (front no ar ignora).
--   6) late_filter_options: filtro de responsaveis escopado (consultor ve so
--      quem tem tarefa nas empresas dele; admin ve os usuarios internos).
--   7) Rotina late_episodes_scan agendada a cada 15 minutos (pg_cron).
--
-- Reversão: supabase/migrations/reversao/0192_reversao.sql
-- Testes:   supabase/tests/0192_late_history.test.sql
--
-- APLICAÇÃO EM PRODUÇÃO (só depois das 18h, fim do expediente):
--   1) TRANSAÇÃO A (curta): tudo até o marcador "FIM DA TRANSAÇÃO A" numa
--      única transação. As FKs trocadas entram com NOT VALID (não varrem a
--      tabela segurando lock). lock_timeout 3s; se não pegar o lock, rodar
--      de novo a transação inteira.
--   2) VALIDATE CONSTRAINT: as duas instruções do bloco "VALIDATE", cada uma
--      fora da transação A (SHARE UPDATE EXCLUSIVE; não bloqueia escrita).
--   3) TRANSAÇÃO B: o bloco "TRANSAÇÃO B" (preenchimento retroativo, sem
--      DDL) numa transação própria, logo depois.
-- =====================================================================
-- ============================ TRANSAÇÃO A ============================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 1) task_late_episodes
-- ---------------------------------------------------------------------
create table task_late_episodes (
  id               uuid primary key default gen_random_uuid(),
  task_id          uuid references task_instances(id) on delete set null,
  missed_due_at    timestamptz not null,
  -- Copias do momento do vencimento (sobrevivem a exclusao da tarefa).
  company_id       uuid,
  collaborator_id  uuid,
  task_title       text,
  is_daily_standard boolean not null default false,
  detected_at      timestamptz not null default now(),
  -- 'rotina' = varredura agendada; 'acao' = na hora de uma acao que depende
  -- dele (justificar/reprogramar/cancelar/finalizar/contadores);
  -- 'retroativo' = backfill desta migracao.
  origin           text not null default 'acao' check (origin in ('rotina','acao','retroativo')),
  justification_id uuid references task_late_justifications(id) on delete set null,
  resolution       text check (resolution in ('reprogramada','cancelada','concluida','expirada')),
  resolved_at      timestamptz,
  resolved_by      uuid,
  resolution_reason text,
  new_due_at       timestamptz,
  unique (task_id, missed_due_at)
);
create index idx_tle_open on task_late_episodes (collaborator_id) where resolution is null;
create index idx_tle_company on task_late_episodes (company_id);
create index idx_tle_resolved_at on task_late_episodes (resolved_at);

alter table task_late_episodes enable row level security;
create policy tle_select on task_late_episodes for select using (
  (task_id is not null and exists (select 1 from task_instances ti where ti.id = task_id))
  or (task_id is null and (select is_admin()))
);
revoke all on task_late_episodes from public, anon, authenticated;
grant select on task_late_episodes to authenticated;
grant all on task_late_episodes to service_role;

-- ---------------------------------------------------------------------
-- 2) task_cancellations
-- ---------------------------------------------------------------------
create table task_cancellations (
  id              uuid primary key default gen_random_uuid(),
  task_id         uuid references task_instances(id) on delete set null,
  cancelled_at    timestamptz not null default now(),
  cancelled_by    uuid,
  reason          text,
  source          text not null check (source in ('consultor','expiracao_automatica')),
  previous_status task_status,
  due_at_at_cancel timestamptz,
  was_late        boolean not null default false,
  company_id      uuid,
  collaborator_id uuid,
  task_title      text
);
create index idx_tc_month on task_cancellations (cancelled_at);
create index idx_tc_collab on task_cancellations (collaborator_id);
create index idx_tc_company on task_cancellations (company_id);

alter table task_cancellations enable row level security;
create policy tc_select on task_cancellations for select using (
  (task_id is not null and exists (select 1 from task_instances ti where ti.id = task_id))
  or (task_id is null and (select is_admin()))
);
revoke all on task_cancellations from public, anon, authenticated;
grant select on task_cancellations to authenticated;
grant all on task_cancellations to service_role;

-- ---------------------------------------------------------------------
-- 3) Historico sobrevive a exclusao: copias + ON DELETE SET NULL
-- ---------------------------------------------------------------------
alter table task_due_changes
  add column company_id uuid,
  add column collaborator_id uuid,
  add column task_title text;
alter table task_late_justifications
  add column company_id uuid,
  add column collaborator_id uuid,
  add column task_title text;

-- (o preenchimento das cópias nas linhas EXISTENTES vai na TRANSAÇÃO B;
--  linhas novas são cobertas pelos gatilhos *_fill_copies abaixo)

-- Troca das FKs num ALTER só por tabela (um lock, instantâneo): a FK nova
-- entra NOT VALID; a varredura fica para o VALIDATE, fora desta transação.
alter table task_due_changes
  alter column task_id drop not null,
  drop constraint task_due_changes_task_id_fkey,
  add constraint task_due_changes_task_id_fkey
    foreign key (task_id) references task_instances(id) on delete set null
    not valid;

alter table task_late_justifications
  alter column task_id drop not null,
  drop constraint task_late_justifications_task_id_fkey,
  add constraint task_late_justifications_task_id_fkey
    foreign key (task_id) references task_instances(id) on delete set null
    not valid;

-- Policies de leitura: regra da tarefa; task_id nulo = so admin.
drop policy if exists tdc_select on task_due_changes;
create policy tdc_select on task_due_changes for select using (
  (task_id is not null and exists (select 1 from task_instances ti where ti.id = task_id))
  or (task_id is null and (select is_admin()))
);
drop policy if exists tlj_select on task_late_justifications;
create policy tlj_select on task_late_justifications for select using (
  (task_id is not null and exists (select 1 from task_instances ti where ti.id = task_id))
  or (task_id is null and (select is_admin()))
);

-- Copias preenchidas automaticamente em TODO insert novo (os gatilhos/RPCs
-- existentes nao precisam mudar).
create or replace function task_history_fill_copies()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.task_id is not null and (new.company_id is null or new.task_title is null) then
    select ti.company_id, ti.collaborator_id, ti.title
      into new.company_id, new.collaborator_id, new.task_title
      from task_instances ti where ti.id = new.task_id;
  end if;
  return new;
end $$;
create trigger tdc_fill_copies before insert on task_due_changes
  for each row execute function task_history_fill_copies();
create trigger tlj_fill_copies before insert on task_late_justifications
  for each row execute function task_history_fill_copies();

-- (d) So linhas novas: sem DELETE/TRUNCATE (e sem INSERT/UPDATE direto) para
-- authenticated e anon nas 4 tabelas. Escrita so pelo banco (RPC/gatilho).
revoke insert, update, delete, truncate on task_due_changes from public, anon, authenticated;
revoke insert, update, delete, truncate on task_late_justifications from public, anon, authenticated;
revoke insert, update, delete, truncate on task_late_episodes from public, anon, authenticated;
revoke insert, update, delete, truncate on task_cancellations from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4) Nucleo dos episodios: ensure + varredura agendada
-- ---------------------------------------------------------------------
-- Garante o episodio do PRAZO ATUAL de uma tarefa aberta e vencida (com
-- copias e link da justificativa, se houver). No-op nos demais casos.
create or replace function late_episode_ensure(p_task uuid, p_origin text default 'acao')
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into task_late_episodes
    (task_id, missed_due_at, company_id, collaborator_id, task_title,
     is_daily_standard, origin, justification_id)
  select ti.id, ti.due_at, ti.company_id, ti.collaborator_id, ti.title,
         coalesce(tt.from_standard, false) and tt.kind = 'diaria',
         p_origin,
         (select j.id from task_late_justifications j
           where j.task_id = ti.id and j.missed_due_at = ti.due_at)
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
   where ti.id = p_task
     and ti.status in ('a_fazer','iniciada')
     and ti.due_at is not null and ti.due_at < now()
  on conflict (task_id, missed_due_at) do nothing;
end $$;
revoke execute on function late_episode_ensure(uuid, text) from public, anon;
grant execute on function late_episode_ensure(uuid, text) to service_role;

-- Garante episodios de TODAS as abertas vencidas de um escopo (null = todas).
-- Usada pela rotina (15 min) e pelos contadores/listas (nada se perde entre
-- duas execucoes). Tambem liga justificativas a episodios que nasceram sem.
create or replace function late_episodes_scan(
  p_collaborator uuid default null, p_company uuid default null, p_origin text default 'rotina'
) returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  insert into task_late_episodes
    (task_id, missed_due_at, company_id, collaborator_id, task_title,
     is_daily_standard, origin, justification_id)
  select ti.id, ti.due_at, ti.company_id, ti.collaborator_id, ti.title,
         coalesce(tt.from_standard, false) and tt.kind = 'diaria',
         p_origin,
         (select j.id from task_late_justifications j
           where j.task_id = ti.id and j.missed_due_at = ti.due_at)
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
   where ti.status in ('a_fazer','iniciada')
     and ti.due_at is not null and ti.due_at < now()
     and (p_collaborator is null or ti.collaborator_id = p_collaborator)
     and (p_company is null or ti.company_id = p_company)
  on conflict (task_id, missed_due_at) do nothing;
  get diagnostics v_n = row_count;

  update task_late_episodes e
     set justification_id = j.id
    from task_late_justifications j
   where e.justification_id is null and e.task_id is not null
     and j.task_id = e.task_id and j.missed_due_at = e.missed_due_at
     and (p_collaborator is null or e.collaborator_id = p_collaborator)
     and (p_company is null or e.company_id = p_company);
  return v_n;
end $$;
revoke execute on function late_episodes_scan(uuid, uuid, text) from public, anon, authenticated;
grant execute on function late_episodes_scan(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- 5) Resolucao gravada pelo banco (gatilhos; independem da tela)
-- ---------------------------------------------------------------------
-- Prazo mudou: se o prazo ANTIGO estava vencido com a tarefa aberta, garante
-- o episodio antigo e resolve como 'reprogramada' (quem, motivo, novo prazo).
-- Se o prazo NOVO ja esta vencido, o novo episodio nasce na hora.
create or replace function task_late_episode_due_trg()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(btrim(coalesce(current_setting('app.due_change_reason', true), '')), '');
begin
  if new.due_at is distinct from old.due_at
     and old.status in ('a_fazer','iniciada')
     and old.due_at is not null and old.due_at < now() then
    insert into task_late_episodes
      (task_id, missed_due_at, company_id, collaborator_id, task_title,
       is_daily_standard, origin, justification_id)
    select old.id, old.due_at, old.company_id, old.collaborator_id, old.title,
           coalesce(tt.from_standard, false) and tt.kind = 'diaria', 'acao',
           (select j.id from task_late_justifications j
             where j.task_id = old.id and j.missed_due_at = old.due_at)
      from (select 1) one
      left join task_templates tt on tt.id = old.template_id
    on conflict (task_id, missed_due_at) do nothing;

    update task_late_episodes
       set resolution = 'reprogramada', resolved_at = now(),
           resolved_by = auth.uid(), resolution_reason = v_reason,
           new_due_at = new.due_at
     where task_id = old.id and missed_due_at = old.due_at
       and resolution is null;
  end if;

  if new.due_at is not null and new.due_at < now()
     and new.status in ('a_fazer','iniciada') then
    perform late_episode_ensure(new.id, 'acao');
  end if;
  return null;
end $$;
create trigger task_late_episode_due_trg
  after update of due_at on task_instances
  for each row execute function task_late_episode_due_trg();

-- Status mudou: finalizada/cancelada com o prazo vencido resolve o episodio
-- ('concluida' | 'cancelada' | 'expirada'). O cancelamento tambem grava
-- task_cancellations SEMPRE (manual = task_cancel; automatica = rotina de
-- expiracao, identificada pelo GUC app.suppress_cancel_event da 0168).
create or replace function task_late_episode_status_trg()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_expired boolean := coalesce(current_setting('app.suppress_cancel_event', true), '') = 'on';
  v_cancel_reason text := nullif(btrim(coalesce(current_setting('app.cancel_reason', true), '')), '');
begin
  if old.status in ('a_fazer','iniciada') and new.status in ('finalizada','cancelada') then
    if old.due_at is not null and old.due_at < now() then
      insert into task_late_episodes
        (task_id, missed_due_at, company_id, collaborator_id, task_title,
         is_daily_standard, origin, justification_id)
      select old.id, old.due_at, old.company_id, old.collaborator_id, old.title,
             coalesce(tt.from_standard, false) and tt.kind = 'diaria', 'acao',
             (select j.id from task_late_justifications j
               where j.task_id = old.id and j.missed_due_at = old.due_at)
        from (select 1) one
        left join task_templates tt on tt.id = old.template_id
      on conflict (task_id, missed_due_at) do nothing;

      update task_late_episodes
         set resolution = case
               when new.status = 'finalizada' then 'concluida'
               when v_expired then 'expirada'
               else 'cancelada' end,
             resolved_at = now(), resolved_by = auth.uid(),
             resolution_reason = case when new.status = 'cancelada' then v_cancel_reason end
       where task_id = old.id and missed_due_at = old.due_at
         and resolution is null;
    end if;

    if new.status = 'cancelada' then
      insert into task_cancellations
        (task_id, cancelled_by, reason, source, previous_status,
         due_at_at_cancel, was_late, company_id, collaborator_id, task_title)
      values
        (old.id, auth.uid(), v_cancel_reason,
         case when v_expired then 'expiracao_automatica' else 'consultor' end,
         old.status, old.due_at,
         task_is_late(old.status, old.due_at, null, old.late_since),
         old.company_id, old.collaborator_id, old.title);
    end if;
  end if;
  return null;
end $$;
create trigger task_late_episode_status_trg
  after update of status on task_instances
  for each row execute function task_late_episode_status_trg();

-- ---------------------------------------------------------------------
-- 6) task_justify_late v2: garante e liga o episodio
-- ---------------------------------------------------------------------
create or replace function task_justify_late(p_task uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_status task_status;
  v_due timestamptz;
  v_collab uuid;
  v_template uuid;
  v_daily boolean;
  v_j uuid;
begin
  if v_reason is null then
    raise exception 'Informe o motivo do atraso.';
  end if;

  select ti.status, ti.due_at, ti.collaborator_id, ti.template_id
    into v_status, v_due, v_collab, v_template
    from task_instances ti where ti.id = p_task
    for update;
  if v_status is null then
    raise exception 'Tarefa não encontrada.';
  end if;
  if v_collab is distinct from auth.uid() then
    raise exception 'Apenas o responsável atual da tarefa pode justificar o atraso.';
  end if;

  select coalesce(tt.from_standard, false) and tt.kind = 'diaria'
    into v_daily from task_templates tt where tt.id = v_template;

  if v_status not in ('a_fazer', 'iniciada')
     or v_due is null or v_due >= now()
     or coalesce(v_daily, false)
     or exists (select 1 from task_late_justifications j
                 where j.task_id = p_task and j.missed_due_at = v_due) then
    raise exception 'Esta tarefa não tem atraso pendente de justificativa.';
  end if;

  insert into task_late_justifications (task_id, missed_due_at, reason, justified_by, context)
  values (p_task, v_due, v_reason, auth.uid(), 'pendente')
  returning id into v_j;

  -- Episodio do prazo atual: garante e liga a justificativa (0192).
  perform late_episode_ensure(p_task, 'acao');
  update task_late_episodes set justification_id = v_j
   where task_id = p_task and missed_due_at = v_due and justification_id is null;
end $$;

-- ---------------------------------------------------------------------
-- 7) task_reschedule: a janela "Alterar prazo" da lista do time
-- ---------------------------------------------------------------------
-- Mesmo caminho do prazo (GUC do motivo + UPDATE de due_at): o gatilho da
-- 0186 grava task_due_changes, a 0191 confere o cargo e o gatilho acima
-- resolve o episodio como 'reprogramada'.
create or replace function task_reschedule(p_task uuid, p_new_due timestamptz, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_status task_status;
  v_company uuid;
begin
  if v_reason is null then
    raise exception 'Informe o motivo da alteração de prazo.';
  end if;
  if p_new_due is null then
    raise exception 'Informe o novo prazo.';
  end if;

  select ti.status, ti.company_id into v_status, v_company
    from task_instances ti where ti.id = p_task for update;
  if v_status is null then
    raise exception 'Tarefa não encontrada.';
  end if;
  if not ((select is_admin())
          or v_company in (select my_consultant_companies())) then
    raise exception 'Apenas admin ou consultor da empresa podem alterar o prazo.'
      using errcode = '42501';
  end if;
  if v_status not in ('a_fazer', 'iniciada') then
    raise exception 'Só tarefas abertas podem ser reprogramadas.';
  end if;

  perform set_config('app.due_change_reason', v_reason, true);
  update task_instances set due_at = p_new_due where id = p_task;
end $$;
revoke execute on function task_reschedule(uuid, timestamptz, text) from public, anon;
grant execute on function task_reschedule(uuid, timestamptz, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8) late_filter_options: responsaveis no alcance de quem pede
-- ---------------------------------------------------------------------
-- Admin: usuarios internos que podem ser responsaveis (admin, consultor,
-- colaborador). Consultor: so quem e responsavel por tarefa nas empresas
-- dele. Outros cargos: 42501.
create or replace function late_filter_options()
returns table(id uuid, full_name text, email text, avatar_path text)
language plpgsql stable security definer set search_path = public as $$
begin
  if (select is_admin()) then
    return query
      select p.id, p.full_name, p.email, p.avatar_path from profiles p
       where p.role in ('admin','consultor','colaborador')
       order by p.full_name;
  elsif (select auth_role()) = 'consultor' then
    return query
      select distinct p.id, p.full_name, p.email, p.avatar_path
        from task_instances ti
        join profiles p on p.id = ti.collaborator_id
       where ti.company_id in (select my_consultant_companies())
       order by p.full_name;
  else
    raise exception 'late_filter_options: acesso restrito a admin e consultor.' using errcode = '42501';
  end if;
end $$;
revoke execute on function late_filter_options() from public, anon;
grant execute on function late_filter_options() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9) late_counts v2 (+ canceladas; pendentes/aguardando dos episodios)
-- ---------------------------------------------------------------------
-- VOLATILE de proposito: antes de contar, garante os episodios do escopo
-- (nada se perde entre duas varreduras da rotina). 'aguardando' segue a
-- REGRA NOVA: aberta + prazo atual vencido + justificativa desse prazo.
drop function if exists late_counts(text, uuid, uuid);
create function late_counts(
  p_scope text, p_collaborator uuid default null, p_company uuid default null
) returns table(pendentes bigint, aguardando bigint, reprogramadas bigint, concluidas bigint, canceladas bigint)
language plpgsql security definer set search_path = public as $$
declare
  v_month_start timestamptz :=
    (date_trunc('month', now() at time zone 'America/Sao_Paulo'))
      at time zone 'America/Sao_Paulo';
  v_uid uuid := auth.uid();
begin
  if p_scope not in ('mine', 'team') then
    raise exception 'late_counts: escopo invalido.';
  end if;
  if p_scope = 'team' and not ((select is_admin()) or (select auth_role()) = 'consultor') then
    raise exception 'late_counts: acesso restrito a admin e consultor.' using errcode = '42501';
  end if;

  if p_scope = 'mine' then
    perform late_episodes_scan(v_uid, null, 'acao');
  else
    perform late_episodes_scan(p_collaborator, p_company, 'acao');
  end if;

  return query
  select
    -- pendentes / aguardando: dos EPISODIOS abertos (resolution null =
    -- tarefa aberta com o prazo ATUAL vencido; os gatilhos resolvem nos
    -- demais casos). Diaria padrao fica fora das duas etapas.
    (select count(*) from task_late_episodes e
      where e.resolution is null and not e.is_daily_standard
        and e.justification_id is null
        and (case when p_scope = 'mine' then e.collaborator_id = v_uid
             else ((select is_admin()) or e.company_id in (select my_consultant_companies())) end)
        and (p_scope = 'mine' or p_collaborator is null or e.collaborator_id = p_collaborator)
        and (p_scope = 'mine' or p_company is null or e.company_id = p_company)),
    (select count(*) from task_late_episodes e
      where e.resolution is null and not e.is_daily_standard
        and e.justification_id is not null
        and (case when p_scope = 'mine' then e.collaborator_id = v_uid
             else ((select is_admin()) or e.company_id in (select my_consultant_companies())) end)
        and (p_scope = 'mine' or p_collaborator is null or e.collaborator_id = p_collaborator)
        and (p_scope = 'mine' or p_company is null or e.company_id = p_company)),
    -- reprogramadas / concluidas: das colunas da instancia (late_since /
    -- task_is_late), que SAO o registro permanente dessas situacoes.
    (select count(*) from task_instances ti
      where ti.status in ('a_fazer','iniciada') and ti.late_since is not null
        and ti.due_at is not null and ti.due_at >= now()
        and (case when p_scope = 'mine' then ti.collaborator_id = v_uid
             else ((select is_admin()) or ti.company_id in (select my_consultant_companies())) end)
        and (p_scope = 'mine' or p_collaborator is null or ti.collaborator_id = p_collaborator)
        and (p_scope = 'mine' or p_company is null or ti.company_id = p_company)),
    (select count(*) from task_instances ti
      where ti.status = 'finalizada' and ti.finished_at is not null
        and ti.finished_at >= v_month_start
        and task_is_late(ti.status, ti.due_at, ti.finished_at, ti.late_since)
        and (case when p_scope = 'mine' then ti.collaborator_id = v_uid
             else ((select is_admin()) or ti.company_id in (select my_consultant_companies())) end)
        and (p_scope = 'mine' or p_collaborator is null or ti.collaborator_id = p_collaborator)
        and (p_scope = 'mine' or p_company is null or ti.company_id = p_company)),
    -- canceladas no mes: de task_cancellations (manuais + expiradas).
    -- Linha de tarefa ja excluida (task_id nulo): so admin a alcanca.
    (select count(*) from task_cancellations c
      where c.cancelled_at >= v_month_start
        and (c.task_id is not null or (select is_admin()))
        and (case when p_scope = 'mine' then c.collaborator_id = v_uid
             else ((select is_admin()) or c.company_id in (select my_consultant_companies())) end)
        and (p_scope = 'mine' or p_collaborator is null or c.collaborator_id = p_collaborator)
        and (p_scope = 'mine' or p_company is null or c.company_id = p_company));
end $$;
revoke execute on function late_counts(text, uuid, uuid) from public, anon;
grant execute on function late_counts(text, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 10) late_list v2 (+ etapa 'canceladas'; colunas novas no FIM)
-- ---------------------------------------------------------------------
drop function if exists late_list(text, text, uuid, uuid, int);
create function late_list(
  p_scope text, p_stage text,
  p_collaborator uuid default null, p_company uuid default null,
  p_limit int default 301
) returns table(
  id uuid, title text, status task_status, due_at timestamptz,
  late_since timestamptz, finished_at timestamptz,
  company_id uuid, company_name text,
  collaborator_id uuid, collaborator_name text, collaborator_avatar_path text,
  template_id uuid,
  j_id uuid, j_missed_due_at timestamptz, j_reason text, j_context text,
  j_by uuid, j_at timestamptz, j_seen_by uuid, j_seen_at timestamptz,
  c_cancelled_at timestamptz, c_by uuid, c_reason text, c_source text
) language plpgsql security definer set search_path = public as $$
declare
  v_month_start timestamptz :=
    (date_trunc('month', now() at time zone 'America/Sao_Paulo'))
      at time zone 'America/Sao_Paulo';
  v_uid uuid := auth.uid();
begin
  if p_scope not in ('mine', 'team') then
    raise exception 'late_list: escopo invalido.';
  end if;
  if p_stage not in ('pendentes', 'aguardando', 'reprogramadas', 'concluidas', 'canceladas') then
    raise exception 'late_list: etapa invalida.';
  end if;
  if p_scope = 'team' and not ((select is_admin()) or (select auth_role()) = 'consultor') then
    raise exception 'late_list: acesso restrito a admin e consultor.' using errcode = '42501';
  end if;

  if p_stage in ('pendentes','aguardando') then
    if p_scope = 'mine' then
      perform late_episodes_scan(v_uid, null, 'acao');
    else
      perform late_episodes_scan(p_collaborator, p_company, 'acao');
    end if;
  end if;

  if p_stage = 'canceladas' then
    -- Cada item mostra a origem; a tarefa pode ja ter sido excluida
    -- (task_id nulo: copias preenchem a linha; so admin a alcanca pela RLS,
    -- aqui o DEFINER aplica o mesmo criterio de escopo).
    return query
    select tc.task_id, coalesce(ti.title, tc.task_title), coalesce(ti.status, 'cancelada'::task_status),
           tc.due_at_at_cancel, ti.late_since, ti.finished_at,
           tc.company_id, coalesce(c.name, '(empresa removida)'),
           tc.collaborator_id, coalesce(nullif(btrim(p.full_name), ''), p.email, '(sem responsável)'),
           p.avatar_path, ti.template_id,
           null::uuid, null::timestamptz, null::text, null::text,
           null::uuid, null::timestamptz, null::uuid, null::timestamptz,
           tc.cancelled_at, tc.cancelled_by, tc.reason, tc.source
      from task_cancellations tc
      left join task_instances ti on ti.id = tc.task_id
      left join companies c on c.id = tc.company_id
      left join profiles p on p.id = tc.collaborator_id
     where tc.cancelled_at >= v_month_start
       and (tc.task_id is not null or (select is_admin()))
       and (case when p_scope = 'mine' then tc.collaborator_id = v_uid
            else ((select is_admin()) or tc.company_id in (select my_consultant_companies())) end)
       and (p_scope = 'mine' or p_collaborator is null or tc.collaborator_id = p_collaborator)
       and (p_scope = 'mine' or p_company is null or tc.company_id = p_company)
     order by tc.cancelled_at desc
     limit greatest(p_limit, 0);
    return;
  end if;

  return query
  select ti.id, ti.title, ti.status, ti.due_at, ti.late_since, ti.finished_at,
         ti.company_id, c.name,
         ti.collaborator_id, coalesce(nullif(btrim(p.full_name), ''), p.email),
         p.avatar_path, ti.template_id,
         j.id, j.missed_due_at, j.reason, j.context,
         j.justified_by, j.justified_at, j.seen_by, j.seen_at,
         null::timestamptz, null::uuid, null::text, null::text
  from task_instances ti
  left join task_templates tt on tt.id = ti.template_id
  left join companies c on c.id = ti.company_id
  left join profiles p on p.id = ti.collaborator_id
  left join lateral (
    select jj.* from task_late_justifications jj
     where jj.task_id = ti.id
     order by jj.justified_at desc limit 1
  ) j on true
  where (case
           when p_scope = 'mine' then ti.collaborator_id = v_uid
           else ((select is_admin())
                 or ti.company_id in (select my_consultant_companies()))
         end)
    and (p_scope = 'mine' or p_collaborator is null or ti.collaborator_id = p_collaborator)
    and (p_scope = 'mine' or p_company is null or ti.company_id = p_company)
    and (
      -- pendentes / aguardando: dos episodios abertos (regra nova).
      (p_stage = 'pendentes' and exists (
        select 1 from task_late_episodes e
         where e.task_id = ti.id and e.resolution is null
           and not e.is_daily_standard and e.justification_id is null))
      or (p_stage = 'aguardando' and exists (
        select 1 from task_late_episodes e
         where e.task_id = ti.id and e.resolution is null
           and not e.is_daily_standard and e.justification_id is not null))
      or (p_stage = 'reprogramadas' and ti.status in ('a_fazer','iniciada')
        and ti.late_since is not null
        and ti.due_at is not null and ti.due_at >= now())
      or (p_stage = 'concluidas' and ti.status = 'finalizada'
        and ti.finished_at is not null and ti.finished_at >= v_month_start
        and task_is_late(ti.status, ti.due_at, ti.finished_at, ti.late_since))
    )
  order by
    case when p_stage = 'concluidas' then ti.finished_at end desc nulls last,
    ti.due_at asc nulls last, ti.id
  limit greatest(p_limit, 0);
end $$;
revoke execute on function late_list(text, text, uuid, uuid, int) from public, anon;
grant execute on function late_list(text, text, uuid, uuid, int) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11) Rotina agendada: varredura a cada 15 minutos
-- ---------------------------------------------------------------------
select cron.unschedule('late-episodes-scan')
 where exists (select 1 from cron.job where jobname = 'late-episodes-scan');
select cron.schedule(
  'late-episodes-scan',
  '*/15 * * * *',
  $$select late_episodes_scan()$$
);
-- ========================= FIM DA TRANSAÇÃO A ========================

-- ============================ VALIDATE ===============================
-- Cada instrução FORA da transação A (própria transação curta): varre a
-- tabela com SHARE UPDATE EXCLUSIVE, sem segurar lock de escrita em
-- task_instances nem nas tabelas de histórico.
-- alter table task_due_changes validate constraint task_due_changes_task_id_fkey;
-- alter table task_late_justifications validate constraint task_late_justifications_task_id_fkey;
-- (comentadas aqui só para este arquivo não as reexecutar dentro de uma
--  transação única; na aplicação rodam de verdade, uma a uma)

-- ============================ TRANSAÇÃO B ============================
-- Preenchimento retroativo, SEM DDL, numa transação própria depois da A.
-- set local statement_timeout = '120s';

-- Cópias nas linhas existentes (linhas novas: gatilhos *_fill_copies da A).
update task_due_changes c set company_id = ti.company_id,
       collaborator_id = ti.collaborator_id, task_title = ti.title
  from task_instances ti where ti.id = c.task_id;
update task_late_justifications j set company_id = ti.company_id,
       collaborator_id = ti.collaborator_id, task_title = ti.title
  from task_instances ti where ti.id = j.task_id;

-- ---------------------------------------------------------------------
-- 12) Backfill retroativo (origin 'retroativo'); contagens por tipo ficam
--     na saida da aplicacao (ver resumo da rodada).
-- ---------------------------------------------------------------------
-- a) Reprogramadas: task_due_changes cujo prazo ANTIGO ja estava vencido na
--    hora da mudanca (adiamento de tarefa vencida).
insert into task_late_episodes
  (task_id, missed_due_at, company_id, collaborator_id, task_title,
   is_daily_standard, detected_at, origin, justification_id,
   resolution, resolved_at, resolved_by, resolution_reason, new_due_at)
select dc.task_id, dc.old_due_at, ti.company_id, ti.collaborator_id, ti.title,
       coalesce(tt.from_standard, false) and tt.kind = 'diaria',
       dc.changed_at, 'retroativo',
       (select j.id from task_late_justifications j
         where j.task_id = dc.task_id and j.missed_due_at = dc.old_due_at),
       'reprogramada', dc.changed_at, dc.changed_by, dc.reason, dc.new_due_at
  from task_due_changes dc
  join task_instances ti on ti.id = dc.task_id
  left join task_templates tt on tt.id = ti.template_id
 where dc.old_due_at is not null and dc.old_due_at < dc.changed_at
on conflict (task_id, missed_due_at) do nothing;

-- b) Concluidas com atraso (prazo atual vencido na conclusao).
insert into task_late_episodes
  (task_id, missed_due_at, company_id, collaborator_id, task_title,
   is_daily_standard, detected_at, origin, justification_id,
   resolution, resolved_at)
select ti.id, ti.due_at, ti.company_id, ti.collaborator_id, ti.title,
       coalesce(tt.from_standard, false) and tt.kind = 'diaria',
       ti.finished_at, 'retroativo',
       (select j.id from task_late_justifications j
         where j.task_id = ti.id and j.missed_due_at = ti.due_at),
       'concluida', ti.finished_at
  from task_instances ti
  left join task_templates tt on tt.id = ti.template_id
 where ti.status = 'finalizada' and ti.due_at is not null
   and ti.finished_at is not null and ti.finished_at > ti.due_at
on conflict (task_id, missed_due_at) do nothing;

-- c) Canceladas/expiradas com o prazo vencido (expiracao identificada por
--    task_auto_expirations).
insert into task_late_episodes
  (task_id, missed_due_at, company_id, collaborator_id, task_title,
   is_daily_standard, origin, resolution, resolved_at)
select ti.id, ti.due_at, ti.company_id, ti.collaborator_id, ti.title,
       coalesce(tt.from_standard, false) and tt.kind = 'diaria',
       'retroativo',
       case when ae.id is not null then 'expirada' else 'cancelada' end,
       ae.expired_at
  from task_instances ti
  left join task_templates tt on tt.id = ti.template_id
  left join task_auto_expirations ae on ae.task_id = ti.id
 where ti.status = 'cancelada' and ti.due_at is not null and ti.due_at < now()
on conflict (task_id, missed_due_at) do nothing;

-- d) Abertas vencidas agora (episodio aberto, resolution nula).
insert into task_late_episodes
  (task_id, missed_due_at, company_id, collaborator_id, task_title,
   is_daily_standard, origin, justification_id)
select ti.id, ti.due_at, ti.company_id, ti.collaborator_id, ti.title,
       coalesce(tt.from_standard, false) and tt.kind = 'diaria',
       'retroativo',
       (select j.id from task_late_justifications j
         where j.task_id = ti.id and j.missed_due_at = ti.due_at)
  from task_instances ti
  left join task_templates tt on tt.id = ti.template_id
 where ti.status in ('a_fazer','iniciada')
   and ti.due_at is not null and ti.due_at < now()
on conflict (task_id, missed_due_at) do nothing;

-- e) Cancelamentos: expiracao automatica (task_auto_expirations)...
insert into task_cancellations
  (task_id, cancelled_at, cancelled_by, reason, source, previous_status,
   due_at_at_cancel, was_late, company_id, collaborator_id, task_title)
select ae.task_id, ae.expired_at, null, null, 'expiracao_automatica',
       ae.previous_status, ti.due_at,
       (ti.due_at is not null and ti.due_at < ae.expired_at) or ti.late_since is not null,
       ti.company_id, ti.collaborator_id, ti.title
  from task_auto_expirations ae
  join task_instances ti on ti.id = ae.task_id;

-- f) ...e cancelamentos manuais (eventos tarefa_cancelada; a tarefa pode ja
--    ter sido excluida: copias saem do proprio evento).
insert into task_cancellations
  (task_id, cancelled_at, cancelled_by, reason, source, previous_status,
   due_at_at_cancel, was_late, company_id, collaborator_id, task_title)
select ti.id, ce.created_at, ce.actor_id, ce.details->>'reason', 'consultor',
       nullif(ce.details->>'de','')::task_status, ti.due_at,
       coalesce(ti.late_since is not null, false),
       ce.company_id, ti.collaborator_id,
       coalesce(ti.title, nullif(substring(ce.summary from 'Tarefa “(.+)” cancelada'), ''))
  from company_events ce
  left join task_instances ti on ti.id = (ce.details->>'taskId')::uuid
 where ce.event_type = 'tarefa_cancelada';
-- ========================= FIM DA TRANSAÇÃO B ========================
