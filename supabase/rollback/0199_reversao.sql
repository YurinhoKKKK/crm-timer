-- Reversão da 0199: personal_task_create volta ao corpo da 0194 (sem gravar
-- sort_order; a coluna fica no default 0 e o desempate da tela decide).
set local lock_timeout = '3s';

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
