-- 0204: CS mencionável nas Atualizações (@ de atualização lista o cargo cs).
--
-- Decisão: desde a 0203 o cs escreve nas Atualizações de QUALQUER empresa
-- (alcance de admin via user_reaches_company), mas mentionable_users ainda
-- não o listava nos ramos de atualização — ninguém conseguia @mencioná-lo.
-- Este ajuste inclui p.role = 'cs' ao lado do admin nos ramos
-- 'atualizacao'/'atualizacao_resposta', 'atualizacao_trafego' e
-- 'atualizacao_site'. Os ramos de chamado e cs_note já incluem o cs e
-- ficam como estão.
--
-- Nada muda em sync_content_mentions nem em notify_mention: a validação do
-- marcado usa user_reaches_company, que já alcança o cs em toda empresa.
--
-- Corpo copiado da versão vigente (0183), mudando SÓ os três ramos citados.
-- Aditiva; reversão em supabase/rollback/0204_mentionable_cs.sql.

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
      where p.role in ('admin', 'cs')
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type = 'atualizacao_trafego' then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'cs') or p.role = 'gestor_trafego'
         or exists (select 1 from company_consultants c where c.company_id = p_company and c.consultant_id = p.id)
         or exists (select 1 from task_instances t where t.company_id = p_company and t.collaborator_id = p.id)
      order by p.full_name;
  elsif p_source_type = 'atualizacao_site' then
    if not user_reaches_company(auth.uid(), p_company) then return; end if;
    return query select p.id, p.full_name, p.avatar_path from profiles p
      where p.role in ('admin', 'cs') or p.role = 'desenvolvedor'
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

-- Mesmos GRANTs de sempre (0076): só authenticated executa.
revoke execute on function public.mentionable_users(text, uuid) from public, anon;
grant execute on function public.mentionable_users(text, uuid) to authenticated;

commit;
