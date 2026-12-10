-- Reversão da 0198: derruba a ordem manual do espaço pessoal.
set local lock_timeout = '3s';

drop function if exists personal_task_reorder(uuid[]);
drop index if exists idx_pt_sort;
alter table personal_tasks drop column if exists sort_order;
