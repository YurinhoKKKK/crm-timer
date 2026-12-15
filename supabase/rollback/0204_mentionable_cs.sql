-- REVERSÃO da 0204: mentionable_users volta à versão da 0183 (sem o cs nos
-- ramos de atualização; chamados e cs_note mantêm o cs, como antes da 0204).
-- Rodar manualmente se preciso; NÃO é migração da CLI.

begin;
set local lock_timeout = '3s';

create or replace function public.mentionable_users(p_source_type text, p_company uuid)
returns table(id uuid, full_name text, avatar_path text)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if p_source_type in ('chamado', 'chamado_resposta') then
    if not is_internal_user(auth.uid()) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'consultor', 'colaborador', 'gestor_trafego', 'desenvolvedor', 'cs') order by p.full_name;
  elsif p_source_type in ('atualizacao', 'atualizacao_resposta') then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role = 'admin'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type = 'atualizacao_trafego' then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role = 'admin' or p.role = 'gestor_trafego'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type = 'atualizacao_site' then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role = 'admin' or p.role = 'desenvolvedor'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type in ('cs_note', 'cs_note_reply') then
    if not cs_can_manage() then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'cs') order by p.full_name;
  end if;
end;
$$;

revoke execute on function public.mentionable_users(text, uuid) from public, anon;
grant execute on function public.mentionable_users(text, uuid) to authenticated;

commit;
