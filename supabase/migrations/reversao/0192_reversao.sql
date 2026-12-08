-- Reversão da 0192. ATENÇÃO: derruba task_late_episodes e task_cancellations
-- COM os dados (incluindo o backfill retroativo). As colunas de cópia de
-- task_due_changes/task_late_justifications ficam (dados; não apagamos), mas
-- as FKs voltam a CASCADE e as policies à forma anterior.

select cron.unschedule('late-episodes-scan')
 where exists (select 1 from cron.job where jobname = 'late-episodes-scan');

-- late_counts / late_list voltam à versão da 0190 (sem canceladas, aguardando
-- pela regra antiga de "não vista").
drop function if exists late_list(text, text, uuid, uuid, int);
drop function if exists late_counts(text, uuid, uuid);

create function late_counts(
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

-- task_justify_late volta à versão da 0190 (sem episódios).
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

drop function if exists task_reschedule(uuid, timestamptz, text);
drop function if exists late_filter_options();

drop trigger if exists task_late_episode_status_trg on task_instances;
drop function if exists task_late_episode_status_trg();
drop trigger if exists task_late_episode_due_trg on task_instances;
drop function if exists task_late_episode_due_trg();
drop function if exists late_episodes_scan(uuid, uuid, text);
drop function if exists late_episode_ensure(uuid, text);

drop trigger if exists tlj_fill_copies on task_late_justifications;
drop trigger if exists tdc_fill_copies on task_due_changes;
drop function if exists task_history_fill_copies();

-- FKs voltam a CASCADE (task_id NOT NULL exige limpar nulos antes; linhas com
-- task_id nulo são deletadas aqui — só existirão se tarefas foram excluídas
-- após a 0192).
delete from task_late_justifications where task_id is null;
delete from task_due_changes where task_id is null;
alter table task_late_justifications drop constraint task_late_justifications_task_id_fkey;
alter table task_late_justifications alter column task_id set not null;
alter table task_late_justifications
  add constraint task_late_justifications_task_id_fkey
  foreign key (task_id) references task_instances(id) on delete cascade;
alter table task_due_changes drop constraint task_due_changes_task_id_fkey;
alter table task_due_changes alter column task_id set not null;
alter table task_due_changes
  add constraint task_due_changes_task_id_fkey
  foreign key (task_id) references task_instances(id) on delete cascade;

drop policy if exists tdc_select on task_due_changes;
create policy tdc_select on task_due_changes
  for select using (exists (select 1 from task_instances ti where ti.id = task_id));
drop policy if exists tlj_select on task_late_justifications;
create policy tlj_select on task_late_justifications
  for select using (exists (select 1 from task_instances ti where ti.id = task_id));

drop table if exists task_cancellations;
drop table if exists task_late_episodes;
