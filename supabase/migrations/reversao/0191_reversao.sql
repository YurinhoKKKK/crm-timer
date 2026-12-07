-- Reversão da 0191: remove os dois gatilhos de exigência. A parte aditiva
-- (0190) continua valendo; o sistema volta a aceitar finalizar atrasada sem
-- justificativa e o colaborador volta a poder alterar o próprio due_at pela
-- API (estado pré-0191).

drop trigger if exists task_finish_late_guard_trg on task_instances;
drop function if exists task_finish_late_guard();

drop trigger if exists task_due_role_guard_trg on task_instances;
drop function if exists task_due_role_guard();

-- Estado pré-0191 da tabela: authenticated tinha ALL (default privileges do
-- Supabase na criação, 0190); anon não tinha nada — não devolver ao anon.
grant insert, update, delete, truncate on task_late_justifications to authenticated;
