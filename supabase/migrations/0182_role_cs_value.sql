-- =====================================================================
-- 0182 — Cargo "Sucesso do Cliente" (cs), PASSO 1: só o valor do enum.
-- =====================================================================
-- O Postgres não deixa USAR um valor de enum recém-adicionado na MESMA transação
-- em que foi criado. Por isso o ADD VALUE fica isolado nesta migration; a 0183
-- (seguinte) é que usa 'cs' em funções e policies.
--
-- Nasce SEM acesso a nada (a RLS cita os cargos explicitamente): a 0183 concede
-- EXATAMENTE a lista fechada decidida pelo dono. Tudo que a 0183 não listar
-- continua negando o CS. is_admin() NÃO muda e NÃO passa a aceitar CS.
--
-- REVERSÃO: ver supabase/migrations/reversao/0182_reversao.sql
-- (só é segura enquanto nenhuma linha usar o valor 'cs').
-- =====================================================================

alter type user_role add value if not exists 'cs';
