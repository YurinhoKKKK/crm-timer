-- Reversão da 0188: volta a mensagem sem acento (versao da 0186).
create or replace function task_due_change_trg()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_reason text;
  v_source text;
begin
  if new.due_at is not distinct from old.due_at then
    return new;
  end if;

  if coalesce(current_setting('app.due_change_system', true), '') = 'on' then
    return new;
  end if;

  v_reason := nullif(btrim(coalesce(current_setting('app.due_change_reason', true), '')), '');
  if v_reason is null then
    raise exception 'Informe o motivo da alteracao de prazo.';
  end if;

  v_source := case when coalesce(current_setting('app.due_change_source', true), '') = 'regra'
                   then 'regra' else 'usuario' end;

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
