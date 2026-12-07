-- Reversão da 0190: remove tabela e RPCs novas e devolve timer_finish /
-- timer_finish_listing exatamente como estavam (sem p_late_reason).
-- ATENÇÃO: derruba a tabela task_late_justifications COM os dados.

drop function if exists task_cancel(uuid, text);

-- Devolve o gatilho de eventos da instância à versão vigente antes da 0190
-- (0168, sem o motivo de cancelamento via GUC).
create or replace function public.task_instances_event_trg()
returns trigger
language plpgsql security definer set search_path to 'public'
as $function$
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
    perform log_company_event(new.company_id, 'tarefa_cancelada',
      'Tarefa “' || coalesce(new.title, '(sem título)') || '” cancelada',
      jsonb_build_object('taskId', new.id, 'de', old.status), auth.uid());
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

drop function if exists late_list(text, text, uuid, uuid, int);
drop function if exists late_counts(text, uuid, uuid);
drop function if exists task_justification_mark_seen(uuid);
drop function if exists task_record_late_finish(uuid, text);
drop function if exists task_justify_late(uuid, text);

drop function if exists public.timer_finish(uuid, text, boolean, text, jsonb, text);
create function public.timer_finish(p_task uuid, p_note text, p_send boolean, p_note_plain text DEFAULT NULL::text, p_attachments jsonb DEFAULT '[]'::jsonb)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  v_collab uuid := auth.uid();
  v_total integer;
  v_company uuid;
begin
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'resumo obrigatorio';
  end if;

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
end;
$function$;
revoke execute on function public.timer_finish(uuid, text, boolean, text, jsonb) from public, anon;
grant execute on function public.timer_finish(uuid, text, boolean, text, jsonb) to authenticated, service_role;

drop function if exists public.timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb, text);
create function public.timer_finish_listing(p_task uuid, p_note text, p_send boolean, p_results jsonb, p_note_plain text DEFAULT NULL::text, p_attachments jsonb DEFAULT '[]'::jsonb)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  v_collab  uuid := auth.uid();
  v_total   integer;
  v_company uuid;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_plain   text := nullif(btrim(coalesce(p_note_plain, '')), '');
begin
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
end;
$function$;
revoke execute on function public.timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb) from public, anon;
grant execute on function public.timer_finish_listing(uuid, text, boolean, jsonb, text, jsonb) to authenticated, service_role;

drop table if exists task_late_justifications;
