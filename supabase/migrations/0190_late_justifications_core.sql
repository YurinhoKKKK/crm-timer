-- =====================================================================
-- CRM/Timer - Monvatti :: 0190 — Justificativas de atraso (parte ADITIVA)
-- =====================================================================
-- O colaborador justifica por escrito cada PRAZO que venceu com a tarefa
-- aberta (a_fazer/iniciada). A justificativa e por prazo vencido, nao por
-- tarefa: unique (task_id, missed_due_at). Tarefas padrao diarias
-- (task_templates.from_standard = true e kind = 'diaria') nunca pedem
-- justificativa, mas seguem contando como atraso nos numeros e etiquetas.
--
-- Pendencia (derivada, sem linha propria): tarefa aberta + due_at < now() +
-- nao padrao diaria + sem justificativa para o due_at ATUAL. Reprogramar o
-- prazo faz a pendencia atual deixar de existir (o motivo da reprogramacao
-- ja fica em task_due_changes, 0186); se o novo prazo vencer, nasce OUTRA
-- pendencia (novo missed_due_at).
--
-- Esta migracao e 100% aditiva: tabela nova + RPCs novas + timer_finish e
-- timer_finish_listing ganham p_late_reason OPCIONAL (default null). O front
-- em producao continua funcionando identico. A parte que passa a EXIGIR
-- (gatilho ao finalizar + trava de due_at) fica na 0191, aplicada so depois
-- do deploy do front novo (licao da 0186: banco exigente + front antigo
-- travou producao).
--
-- Reversão: supabase/migrations/reversao/0190_reversao.sql
-- Testes:   supabase/tests/0190_late_justifications.test.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Tabela task_late_justifications
-- ---------------------------------------------------------------------
-- So acrescenta linhas (sem DELETE para ninguem; o unico UPDATE permitido e
-- marcar como vista, via RPC). Gravacao e marcacao passam por RPCs SECURITY
-- DEFINER; o front nunca faz insert/update direto (nao ha policy de escrita).
create table task_late_justifications (
  id            uuid primary key default gen_random_uuid(),
  task_id       uuid not null references task_instances(id) on delete cascade,
  -- O prazo que venceu. Sempre carimbado pelo banco (= due_at atual da
  -- tarefa no momento de justificar), nunca um valor vindo do front.
  missed_due_at timestamptz not null,
  reason        text not null,
  justified_by  uuid,
  justified_at  timestamptz not null default now(),
  -- 'pendente' = justificada pela cobranca (faixa/janela/lista);
  -- 'ao_finalizar' = gravada junto da finalizacao de tarefa atrasada.
  context       text not null check (context in ('pendente', 'ao_finalizar')),
  seen_by       uuid,
  seen_at       timestamptz,
  unique (task_id, missed_due_at)
);

alter table task_late_justifications enable row level security;

-- Leitura igual a da tarefa: quem le a task_instance le as justificativas
-- dela (o exists delega as policies ti_select / ti_select_cs do leitor).
create policy tlj_select on task_late_justifications
  for select using (
    exists (select 1 from task_instances ti where ti.id = task_id)
  );

revoke all on task_late_justifications from public, anon;
grant select on task_late_justifications to authenticated;
grant all on task_late_justifications to service_role;

-- ---------------------------------------------------------------------
-- 2) RPC: colaborador justifica uma pendencia
-- ---------------------------------------------------------------------
-- So o collaborator_id atual da tarefa. missed_due_at = due_at atual, lido
-- na MESMA transacao com lock da linha (corrida com reprogramacao: ou a
-- justificativa vale para o prazo antigo, ou a RPC recusa por nao haver mais
-- pendencia). Validacao do motivo igual a do motivo de mudanca de prazo
-- (0186): nao vazio apos btrim.
create or replace function task_justify_late(p_task uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_status task_status;
  v_due timestamptz;
  v_collab uuid;
  v_template uuid;
  v_daily boolean;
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
  values (p_task, v_due, v_reason, auth.uid(), 'pendente');
end $$;

revoke execute on function task_justify_late(uuid, text) from public, anon;
grant execute on function task_justify_late(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3) RPC interna: registra o motivo do atraso AO FINALIZAR
-- ---------------------------------------------------------------------
-- Chamada por timer_finish / timer_finish_listing (SECURITY INVOKER) antes do
-- UPDATE de status — por isso e DEFINER (a tabela nao tem policy de insert).
-- Sem pendencia, e no-op silencioso (ex.: tarefa no prazo, padrao diaria, ou
-- ja justificada). Chamada direta pela API e inofensiva: so grava uma
-- justificativa valida do proprio responsavel.
create or replace function task_record_late_finish(p_task uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null then return; end if;
  insert into task_late_justifications (task_id, missed_due_at, reason, justified_by, context)
  select ti.id, ti.due_at, v_reason, auth.uid(), 'ao_finalizar'
    from task_instances ti
    left join task_templates tt on tt.id = ti.template_id
   where ti.id = p_task
     and ti.collaborator_id = auth.uid()
     and ti.status in ('a_fazer', 'iniciada')
     and ti.due_at is not null and ti.due_at < now()
     and not (coalesce(tt.from_standard, false) and tt.kind = 'diaria')
  on conflict (task_id, missed_due_at) do nothing;
end $$;

revoke execute on function task_record_late_finish(uuid, text) from public, anon;
grant execute on function task_record_late_finish(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4) RPC: admin/consultor da empresa marca a justificativa como vista
-- ---------------------------------------------------------------------
-- Nao existe aprovar/recusar: so "vista". Idempotente (ja vista = no-op,
-- preserva o primeiro visto).
create or replace function task_justification_mark_seen(p_justification uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_seen timestamptz;
  v_company uuid;
begin
  select j.seen_at, ti.company_id into v_seen, v_company
    from task_late_justifications j
    join task_instances ti on ti.id = j.task_id
   where j.id = p_justification
   for update of j;
  if v_company is null then
    raise exception 'Justificativa não encontrada.';
  end if;
  if not ((select is_admin())
          or v_company in (select my_consultant_companies())) then
    raise exception 'Apenas admin ou consultor da empresa podem marcar como vista.'
      using errcode = '42501';
  end if;
  if v_seen is null then
    update task_late_justifications
       set seen_by = auth.uid(), seen_at = now()
     where id = p_justification;
  end if;
end $$;

revoke execute on function task_justification_mark_seen(uuid) from public, anon;
grant execute on function task_justification_mark_seen(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5) timer_finish / timer_finish_listing ganham p_late_reason (opcional)
-- ---------------------------------------------------------------------
-- DROP + CREATE: adicionar parametro com default criaria um OVERLOAD (a
-- assinatura antiga continuaria existindo) e o PostgREST falharia por
-- ambiguidade na chamada por nome. Com o DROP na mesma transacao, a troca e
-- atomica. Chamadas antigas (sem p_late_reason) seguem funcionando identico.
drop function if exists public.timer_finish(uuid, text, boolean, text, jsonb);
create function public.timer_finish(
  p_task uuid, p_note text, p_send boolean,
  p_note_plain text default null, p_attachments jsonb default '[]'::jsonb,
  p_late_reason text default null
) returns integer language plpgsql as $$
declare
  v_collab uuid := auth.uid();
  v_total integer;
  v_company uuid;
begin
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'resumo obrigatorio';
  end if;

  -- Motivo do atraso (0190): registra ANTES do update de status, na mesma
  -- transacao (o gatilho da 0191 passa a exigir a linha ao finalizar
  -- atrasada nao padrao diaria). Sem pendencia, a RPC interna ignora.
  perform task_record_late_finish(p_task, p_late_reason);

  update time_entries
    set ended_at = now(),
        seconds = greatest(0, floor(extract(epoch from (now() - started_at)))::int)
    where task_id = p_task and collaborator_id = v_collab and ended_at is null;

  select coalesce(sum(seconds), 0) into v_total from time_entries
    where task_id = p_task and collaborator_id = v_collab and seconds is not null;

  update task_instances
    set status = 'finalizada',
        total_seconds = v_total,
        completion_note = p_note,
        completion_attachments = coalesce(p_attachments, '[]'::jsonb),
        finished_at = now(),
        note_sent_whatsapp = p_send
    where id = p_task and collaborator_id = v_collab
    returning company_id into v_company;

  if v_company is null then
    raise exception 'tarefa nao encontrada';
  end if;

  insert into activity_log
    (company_id, task_id, collaborator_id, message, seconds_spent, sent_whatsapp)
  values
    (v_company, p_task, v_collab,
     coalesce(nullif(btrim(p_note_plain), ''), p_note), v_total, p_send);

  return v_total;
end $$;

revoke execute on function public.timer_finish(uuid, text, boolean, text, jsonb, text) from public, anon;
grant execute on function public.timer_finish(uuid, text, boolean, text, jsonb, text) to authenticated, service_role;

drop function if exists public.timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb);
create function public.timer_finish_listing(
  p_task uuid, p_note text, p_send boolean, p_results jsonb,
  p_note_plain text default null, p_attachments jsonb default '[]'::jsonb,
  p_late_reason text default null
) returns integer language plpgsql as $$
declare
  v_collab  uuid := auth.uid();
  v_total   integer;
  v_company uuid;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_plain   text := nullif(btrim(coalesce(p_note_plain, '')), '');
begin
  -- Motivo do atraso (0190) — ver timer_finish.
  perform task_record_late_finish(p_task, p_late_reason);

  update time_entries
    set ended_at = now(),
        seconds = greatest(0, floor(extract(epoch from (now() - started_at)))::int)
    where task_id = p_task and collaborator_id = v_collab and ended_at is null;

  select coalesce(sum(seconds), 0) into v_total from time_entries
    where task_id = p_task and collaborator_id = v_collab and seconds is not null;

  update task_instances
    set status = 'finalizada',
        total_seconds = v_total,
        completion_note = v_note,
        completion_attachments = coalesce(p_attachments, '[]'::jsonb),
        finished_at = now(),
        note_sent_whatsapp = (p_send and v_note is not null)
    where id = p_task and collaborator_id = v_collab
    returning company_id into v_company;

  if v_company is null then
    raise exception 'tarefa nao encontrada';
  end if;

  delete from listing_results where task_id = p_task;
  insert into listing_results (task_id, brand_id, marketplace, link, not_done_reason)
  select p_task,
         (x->>'brand_id')::uuid,
         (x->>'marketplace')::listing_marketplace,
         nullif(btrim(coalesce(x->>'link', '')), ''),
         nullif(btrim(coalesce(x->>'reason', '')), '')
  from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) as x;

  if v_note is not null then
    insert into activity_log
      (company_id, task_id, collaborator_id, message, seconds_spent, sent_whatsapp)
    values
      (v_company, p_task, v_collab, coalesce(v_plain, v_note), v_total, p_send);
  end if;

  return v_total;
end $$;

revoke execute on function public.timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb, text) from public, anon;
grant execute on function public.timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6) Contagens das 4 etapas, agregadas no banco
-- ---------------------------------------------------------------------
-- p_scope = 'mine' (minhas tarefas: collaborator_id = auth.uid(); filtros
-- ignorados) ou 'team' (admin = todas; consultor = empresas dele; aceita
-- filtro por colaborador e por empresa). Agregado no Postgres — nunca contar
-- linhas em JS (corte de 1000 do PostgREST).
--   pendentes:    aberta + vencida + nao padrao diaria + sem justificativa
--                 para o due_at atual ("Justificar agora" / "Sem justificativa")
--   aguardando:   aberta + justificativa ainda nao vista
--   reprogramadas: aberta + late_since carimbado + novo prazo ainda nao venceu
--   concluidas:   finalizada com atraso no MES CORRENTE (BRT)
create or replace function late_counts(
  p_scope text, p_collaborator uuid default null, p_company uuid default null
) returns table(pendentes bigint, aguardando bigint, reprogramadas bigint, concluidas bigint)
language plpgsql stable security definer set search_path = public as $$
declare
  v_month_start timestamptz :=
    (date_trunc('month', now() at time zone 'America/Sao_Paulo'))
      at time zone 'America/Sao_Paulo';
begin
  if p_scope not in ('mine', 'team') then
    raise exception 'late_counts: escopo invalido.';
  end if;
  if p_scope = 'team' and not ((select is_admin()) or (select auth_role()) = 'consultor') then
    raise exception 'late_counts: acesso restrito a admin e consultor.' using errcode = '42501';
  end if;

  return query
  select
    count(*) filter (where ti.status in ('a_fazer','iniciada')
      and ti.due_at is not null and ti.due_at < now()
      and not (coalesce(tt.from_standard, false) and tt.kind = 'diaria')
      and not exists (select 1 from task_late_justifications j
                       where j.task_id = ti.id and j.missed_due_at = ti.due_at)),
    count(*) filter (where ti.status in ('a_fazer','iniciada')
      and exists (select 1 from task_late_justifications j
                   where j.task_id = ti.id and j.seen_at is null)),
    count(*) filter (where ti.status in ('a_fazer','iniciada')
      and ti.late_since is not null
      and ti.due_at is not null and ti.due_at >= now()),
    count(*) filter (where ti.status = 'finalizada'
      and ti.finished_at is not null and ti.finished_at >= v_month_start
      and task_is_late(ti.status, ti.due_at, ti.finished_at, ti.late_since))
  from task_instances ti
  left join task_templates tt on tt.id = ti.template_id
  where (case
           when p_scope = 'mine' then ti.collaborator_id = auth.uid()
           else ((select is_admin())
                 or ti.company_id in (select my_consultant_companies()))
         end)
    and (p_scope = 'mine' or p_collaborator is null or ti.collaborator_id = p_collaborator)
    and (p_scope = 'mine' or p_company is null or ti.company_id = p_company);
end $$;

revoke execute on function late_counts(text, uuid, uuid) from public, anon;
grant execute on function late_counts(text, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7) Listagem por etapa (mesmo criterio das contagens)
-- ---------------------------------------------------------------------
-- Devolve a tarefa + a justificativa relevante (na etapa 'aguardando', a mais
-- recente NAO VISTA; nas demais, a mais recente). Teto p_limit (a tela busca
-- CAP+1 para saber se ha mais). Nomes/avatares ja resolvidos (DEFINER le
-- profiles; o gate de escopo roda antes).
create or replace function late_list(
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
  j_by uuid, j_at timestamptz, j_seen_by uuid, j_seen_at timestamptz
) language plpgsql stable security definer set search_path = public as $$
declare
  v_month_start timestamptz :=
    (date_trunc('month', now() at time zone 'America/Sao_Paulo'))
      at time zone 'America/Sao_Paulo';
begin
  if p_scope not in ('mine', 'team') then
    raise exception 'late_list: escopo invalido.';
  end if;
  if p_stage not in ('pendentes', 'aguardando', 'reprogramadas', 'concluidas') then
    raise exception 'late_list: etapa invalida.';
  end if;
  if p_scope = 'team' and not ((select is_admin()) or (select auth_role()) = 'consultor') then
    raise exception 'late_list: acesso restrito a admin e consultor.' using errcode = '42501';
  end if;

  return query
  select ti.id, ti.title, ti.status, ti.due_at, ti.late_since, ti.finished_at,
         ti.company_id, c.name,
         ti.collaborator_id, coalesce(nullif(btrim(p.full_name), ''), p.email),
         p.avatar_path, ti.template_id,
         j.id, j.missed_due_at, j.reason, j.context,
         j.justified_by, j.justified_at, j.seen_by, j.seen_at
  from task_instances ti
  left join task_templates tt on tt.id = ti.template_id
  left join companies c on c.id = ti.company_id
  left join profiles p on p.id = ti.collaborator_id
  left join lateral (
    select jj.* from task_late_justifications jj
     where jj.task_id = ti.id
       and (p_stage <> 'aguardando' or jj.seen_at is null)
     order by jj.justified_at desc limit 1
  ) j on true
  where (case
           when p_scope = 'mine' then ti.collaborator_id = auth.uid()
           else ((select is_admin())
                 or ti.company_id in (select my_consultant_companies()))
         end)
    and (p_scope = 'mine' or p_collaborator is null or ti.collaborator_id = p_collaborator)
    and (p_scope = 'mine' or p_company is null or ti.company_id = p_company)
    and (
      (p_stage = 'pendentes' and ti.status in ('a_fazer','iniciada')
        and ti.due_at is not null and ti.due_at < now()
        and not (coalesce(tt.from_standard, false) and tt.kind = 'diaria')
        and not exists (select 1 from task_late_justifications j2
                         where j2.task_id = ti.id and j2.missed_due_at = ti.due_at))
      or (p_stage = 'aguardando' and ti.status in ('a_fazer','iniciada')
        and exists (select 1 from task_late_justifications j2
                     where j2.task_id = ti.id and j2.seen_at is null))
      or (p_stage = 'reprogramadas' and ti.status in ('a_fazer','iniciada')
        and ti.late_since is not null
        and ti.due_at is not null and ti.due_at >= now())
      or (p_stage = 'concluidas' and ti.status = 'finalizada'
        and ti.finished_at is not null and ti.finished_at >= v_month_start
        and task_is_late(ti.status, ti.due_at, ti.finished_at, ti.late_since))
    )
  order by
    case when p_stage = 'aguardando' then j.justified_at end desc nulls last,
    case when p_stage = 'concluidas' then ti.finished_at end desc nulls last,
    ti.due_at asc nulls last, ti.id
  limit greatest(p_limit, 0);
end $$;

revoke execute on function late_list(text, text, uuid, uuid, int) from public, anon;
grant execute on function late_list(text, text, uuid, uuid, int) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8) Cancelar tarefa pela lista do time: task_cancel(p_task, p_reason)
-- ---------------------------------------------------------------------
-- Não existia fluxo de cancelamento por instância no front (cancelada só
-- nascia da expiração automática 0135, que segue intocada). A RPC: motivo
-- OBRIGATÓRIO (mesma validação do motivo de prazo), só admin ou consultor da
-- empresa, recusa com timer aberto. O evento 'tarefa_cancelada' do histórico
-- (gatilho task_instances_event_trg) ganha o motivo na descrição e no
-- metadata, junto com quem cancelou — via GUC app.cancel_reason setado na
-- MESMA transação.
create or replace function task_cancel(p_task uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_status task_status;
  v_company uuid;
begin
  if v_reason is null then
    raise exception 'Informe o motivo do cancelamento.';
  end if;

  select ti.status, ti.company_id into v_status, v_company
    from task_instances ti where ti.id = p_task
    for update;
  if v_status is null then
    raise exception 'Tarefa não encontrada.';
  end if;
  if not ((select is_admin())
          or v_company in (select my_consultant_companies())) then
    raise exception 'Apenas admin ou consultor da empresa podem cancelar a tarefa.'
      using errcode = '42501';
  end if;
  if v_status not in ('a_fazer', 'iniciada') then
    raise exception 'Só tarefas abertas podem ser canceladas.';
  end if;
  if exists (select 1 from time_entries te
              where te.task_id = p_task and te.ended_at is null) then
    raise exception 'Há timer aberto nesta tarefa. Peça para pausar antes de cancelar.';
  end if;

  perform set_config('app.cancel_reason', v_reason, true);
  update task_instances set status = 'cancelada' where id = p_task;
end $$;

revoke execute on function task_cancel(uuid, text) from public, anon;
grant execute on function task_cancel(uuid, text) to authenticated, service_role;

-- O gatilho de eventos da instância (0168) passa a incluir o motivo do
-- cancelamento quando o GUC app.cancel_reason estiver setado (task_cancel).
-- Sem o GUC (qualquer outro caminho), o evento sai como antes. Os demais
-- blocos ficam idênticos à versão vigente.
create or replace function public.task_instances_event_trg()
returns trigger
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_cancel_reason text;
begin
  if new.collaborator_id is distinct from old.collaborator_id and coalesce(current_setting('app.suppress_resp_event', true), '') <> 'on' then
    perform log_company_event(new.company_id, 'tarefa_responsavel_alterada',
      'Responsável da tarefa “' || coalesce(new.title, '(sem título)') || '” alterado de ' || coalesce(display_name(old.collaborator_id), '(sem responsável)') || ' para ' || coalesce(display_name(new.collaborator_id), '(sem responsável)'),
      jsonb_build_object('taskId', new.id, 'from', old.collaborator_id, 'to', new.collaborator_id, 'fromName', display_name(old.collaborator_id), 'toName', display_name(new.collaborator_id)), auth.uid());
  end if;
  if new.due_at is distinct from old.due_at and coalesce(current_setting('app.suppress_prazo_event', true), '') <> 'on' then
    perform log_company_event(new.company_id, 'ocorrencia_prazo_alterado',
      'Prazo da tarefa “' || coalesce(new.title, '(sem título)') || '” alterado de ' || coalesce(to_char(old.due_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'), '(sem prazo)') || ' para ' || coalesce(to_char(new.due_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'), '(sem prazo)'),
      jsonb_build_object('taskId', new.id, 'de', old.due_at, 'para', new.due_at), auth.uid());
  end if;
  if new.status = 'cancelada' and old.status is distinct from new.status and coalesce(current_setting('app.suppress_cancel_event', true), '') <> 'on' then
    v_cancel_reason := nullif(btrim(coalesce(current_setting('app.cancel_reason', true), '')), '');
    perform log_company_event(new.company_id, 'tarefa_cancelada',
      'Tarefa “' || coalesce(new.title, '(sem título)') || '” cancelada'
        || case when v_cancel_reason is not null then ': ' || v_cancel_reason else '' end,
      jsonb_build_object('taskId', new.id, 'de', old.status)
        || case when v_cancel_reason is not null
                then jsonb_build_object('reason', v_cancel_reason,
                                        'by', auth.uid(),
                                        'byName', display_name(auth.uid()))
                else '{}'::jsonb end,
      auth.uid());
  end if;
  if old.status in ('finalizada', 'cancelada') and new.status in ('a_fazer', 'iniciada') and old.status is distinct from new.status then
    perform log_company_event(new.company_id, 'tarefa_reaberta',
      'Tarefa “' || coalesce(new.title, '(sem título)') || '” reaberta',
      jsonb_build_object('taskId', new.id, 'de', old.status, 'para', new.status), auth.uid());
  end if;
  if new.status = 'finalizada' and old.status is distinct from new.status and new.completion_note is null then
    perform log_company_event(new.company_id, 'tarefa_concluida',
      'Tarefa “' || coalesce(new.title, '(sem título)') || '” concluída (sem resumo)',
      jsonb_build_object('taskId', new.id, 'seconds', new.total_seconds), auth.uid());
  end if;
  return null;
end; $function$;
