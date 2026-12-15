-- Reversão da 0201: visibilidade volta a "dono + criador + admin" (policies
-- da 0194), o storage volta ao desenho da 0196 (dono/criador/admin pelos
-- segmentos do caminho) e personal_company_team volta ao corpo da 0200
-- (vínculo OU tarefa em aberto). Não mexe em dados.
set local lock_timeout = '3s';
set local statement_timeout = '120s';

create or replace function personal_company_team(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_company is not null and (
    exists (select 1 from company_consultants cc
             where cc.company_id = p_company and cc.consultant_id = auth.uid())
    or exists (select 1 from company_collaborators cb
                where cb.company_id = p_company and cb.collaborator_id = auth.uid())
    or exists (select 1 from task_instances ti
                where ti.company_id = p_company and ti.collaborator_id = auth.uid()
                  and ti.status in ('a_fazer','iniciada'))
  );
$$;
revoke all on function personal_company_team(uuid) from public, anon;
grant execute on function personal_company_team(uuid) to authenticated, service_role;

drop policy if exists pt_select on personal_tasks;
create policy pt_select on personal_tasks for select using (
  owner_id = (select auth.uid())
  or created_by = (select auth.uid())
  or (select is_admin())
);

drop policy if exists pti_select on personal_task_items;
create policy pti_select on personal_task_items for select using (
  exists (select 1 from personal_tasks pt
           where pt.id = task_id
             and (pt.owner_id = (select auth.uid())
                  or pt.created_by = (select auth.uid())
                  or (select is_admin())))
);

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
