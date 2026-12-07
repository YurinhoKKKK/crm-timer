-- =====================================================================
-- REVERSÃO da 0186 (histórico de prazos + atraso permanente — núcleo)
-- =====================================================================
-- Restaura sync_template_instances / sync_standard_task às assinaturas (uuid)
-- anteriores, remove o gatilho, o helper, a coluna late_since e a tabela de
-- histórico. ATENÇÃO: reverter junto o app (actions/forms/0187), senão as
-- chamadas das actions não batem com a assinatura.
-- =====================================================================

drop trigger if exists trg_task_due_change on task_instances;
drop function if exists public.task_due_change_trg();
drop function if exists public.task_is_late(task_status, timestamptz, timestamptz, timestamptz);
drop function if exists public.update_task_instance(uuid, text, text, jsonb, text, timestamptz, uuid, text);

-- sync_template_instances de volta à versão 0184 (assinatura uuid).
drop function if exists public.sync_template_instances(uuid, text);
create function sync_template_instances(p_template uuid)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  tmpl record;
  updated_count integer := 0;
begin
  select * into tmpl from task_templates where id = p_template;
  if not found then return 0; end if;
  if not (is_admin() or tmpl.company_id in (select my_consultant_companies())) then
    raise exception 'not authorized';
  end if;
  perform set_config('app.suppress_resp_event', 'on', true);
  perform set_config('app.suppress_prazo_event', 'on', true);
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

-- sync_standard_task de volta à versão 0019 (assinatura uuid).
drop function if exists public.sync_standard_task(uuid, text);
create function sync_standard_task(p_standard uuid)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  std record;
  updated_count integer := 0;
begin
  select * into std from standard_tasks where id = p_standard;
  if not found then return 0; end if;
  if not is_admin() then raise exception 'not authorized'; end if;
  update task_templates
  set title = std.title, description = std.description, instructions = std.instructions,
      kind = std.kind, weekdays = case when std.kind = 'diaria' then std.weekdays else '{}' end,
      due_time = std.due_time
  where standard_task_id = p_standard;
  update task_instances ti
  set title = std.title, description = std.description, instructions = std.instructions,
      due_at = ((ti.task_date::text || ' ' || coalesce(std.due_time, '23:59')::text)::timestamp
                at time zone 'America/Sao_Paulo')
  from task_templates tt
  where ti.template_id = tt.id and tt.standard_task_id = p_standard and ti.status = 'a_fazer';
  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

alter table task_instances drop column if exists late_since;
drop table if exists task_due_changes;
