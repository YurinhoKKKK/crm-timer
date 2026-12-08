-- =====================================================================
-- CRM/Timer - Monvatti :: 0193 — Remove task_justification_mark_seen
--                               + limpeza de grants antigos
-- =====================================================================
-- APLICAR SOMENTE DEPOIS do deploy do front da 0192: não existe mais
-- "marcar como vista" (o consultor resolve reprogramando ou cancelando,
-- sempre com motivo). As colunas seen_at/seen_by FICAM na tabela, sem uso
-- (já há dados nelas e não apagamos dados).
--
-- Limpeza de grants herdados da criação das tabelas (antes da convenção
-- "revoke + grant mínimo"), deixando igual às tabelas novas da 0192
-- (authenticated só com SELECT; anon com nada):
--   - task_due_changes: anon tinha SELECT/REFERENCES/TRIGGER (a RLS já
--     devolvia vazio, mas a permissão não precisa existir) e authenticated
--     tinha REFERENCES/TRIGGER além do SELECT.
--   - task_late_justifications: authenticated tinha REFERENCES/TRIGGER
--     além do SELECT.
-- Reversão: supabase/migrations/reversao/0193_reversao.sql
-- =====================================================================
drop function if exists task_justification_mark_seen(uuid);

revoke all on task_due_changes from anon;
revoke references, trigger on task_due_changes from authenticated;
revoke references, trigger on task_late_justifications from authenticated;
