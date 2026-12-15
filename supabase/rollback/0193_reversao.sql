-- Reversão da 0193: devolve os grants antigos e recria
-- task_justification_mark_seen (versão da 0190).
grant select, references, trigger on task_due_changes to anon;
grant references, trigger on task_due_changes to authenticated;
grant references, trigger on task_late_justifications to authenticated;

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
