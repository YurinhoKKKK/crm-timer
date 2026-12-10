-- =====================================================================
-- CRM/Timer - Monvatti :: 0198 — Ordem manual do espaço pessoal (ADITIVA)
-- =====================================================================
-- O redesenho da tela traz arrastar e soltar nas tarefas pessoais. A ordem
-- manual vive em personal_tasks.sort_order e pertence AO ESPAÇO DE CADA DONO
-- (as seções da tela são recortes do mesmo espaço; a ordem só é exibida
-- dentro de cada seção).
--
--   1) Coluna sort_order (default 0). Itens existentes recebem a ordem
--      atual do espaço do dono: prazo (nulos por último), depois criação
--      (mais novas primeiro). Item NOVO fica com 0 e o desempate do front
--      (criação mais recente primeiro) o coloca no topo da seção.
--   2) RPC personal_task_reorder(p_ids uuid[]): grava 1..N na ordem
--      recebida, SÓ nos itens que o usuário pode editar (dono, criador ou
--      admin) e que estão abertos; ids fora da permissão são ignorados,
--      nunca estouram o arrasto inteiro.
--
-- Nada mais muda: permissões, avisos e arquivos ficam como estão.
-- Aplicação: transação única (aditiva), lock_timeout 3s.
-- Reversão: supabase/migrations/reversao/0198_reversao.sql
-- Testes:   S16 em supabase/tests/0194_personal_tasks.test.sql
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '120s';

alter table personal_tasks
  add column if not exists sort_order integer not null default 0;

with ranked as (
  select id,
         row_number() over (
           partition by owner_id
           order by due_at asc nulls last, created_at desc
         ) as rn
    from personal_tasks
)
update personal_tasks t
   set sort_order = r.rn
  from ranked r
 where r.id = t.id;

create index if not exists idx_pt_sort on personal_tasks (owner_id, sort_order);

create or replace function personal_task_reorder(p_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if p_ids is null or array_length(p_ids, 1) is null then
    return;
  end if;
  if v_uid is null or not is_internal_profile(v_uid) then
    raise exception 'Apenas usuários internos.' using errcode = '42501';
  end if;
  update personal_tasks t
     set sort_order = x.ord
    from (
      select unnest(p_ids) as id, generate_subscripts(p_ids, 1) as ord
    ) x
   where t.id = x.id
     and t.status = 'aberta'
     and (
       (select is_admin())
       or t.owner_id = v_uid
       or t.created_by = v_uid
     );
end $$;
revoke all on function personal_task_reorder(uuid[]) from public, anon;
grant execute on function personal_task_reorder(uuid[]) to authenticated, service_role;
