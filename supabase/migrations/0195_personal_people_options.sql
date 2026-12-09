-- =====================================================================
-- CRM/Timer - Monvatti :: 0195 — Pessoas internas p/ o espaço pessoal
-- =====================================================================
-- O formulário do espaço pessoal (0194) deixa qualquer usuário interno criar
-- itens para qualquer colega interno, e o admin escolhe de quem ver o espaço.
-- A RLS de profiles é restritiva por cargo, então a lista sai por RPC DEFINER
-- (só nome, e-mail e avatar de usuários internos, para quem é interno).
-- Reversão: supabase/migrations/reversao/0195_reversao.sql
-- Testes:   S9 em supabase/tests/0194_personal_tasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';

create or replace function personal_people_options()
returns table(id uuid, full_name text, email text, avatar_path text, role user_role)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_internal_profile(auth.uid()) then
    raise exception 'personal_people_options: acesso restrito a usuários internos.'
      using errcode = '42501';
  end if;
  return query
    select p.id, p.full_name, p.email, p.avatar_path, p.role
      from profiles p
     where p.role <> 'pending'
     order by p.full_name;
end $$;
revoke all on function personal_people_options() from public, anon;
grant execute on function personal_people_options() to authenticated, service_role;
