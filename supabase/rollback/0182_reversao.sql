-- =====================================================================
-- REVERSÃO da 0182 (alter type user_role add value 'cs').
-- =====================================================================
-- NÃO RODAR. Valor sem uso no enum é inofensivo; para desfazer o cargo,
-- reverta só a 0183. Este script fica aqui apenas como último recurso
-- documentado (mexe direto em pg_enum).
-- =====================================================================
-- O Postgres não tem "DROP VALUE" de enum. Remover o rótulo direto de
-- pg_enum é seguro SOMENTE enquanto nenhuma linha usa 'cs' (nenhum perfil
-- com o cargo) e a 0183 não foi aplicada (nenhuma policy/função cita 'cs').
-- O bloco abaixo confere isso antes e aborta se houver uso.
-- Rodar a REVERSÃO DA 0183 ANTES desta, se a 0183 tiver sido aplicada.

do $$
declare
  v_in_use integer;
begin
  select count(*) into v_in_use from public.profiles where role::text = 'cs';
  if v_in_use > 0 then
    raise exception 'Reversão abortada: % perfil(is) ainda com cargo cs.', v_in_use;
  end if;
  if exists (
    select 1 from pg_policies
    where qual ilike '%''cs''%' or with_check ilike '%''cs''%'
  ) then
    raise exception 'Reversão abortada: ainda há policies citando o valor cs (reverta a 0183 antes).';
  end if;

  delete from pg_enum
   where enumtypid = 'public.user_role'::regtype
     and enumlabel = 'cs';
end;
$$;
