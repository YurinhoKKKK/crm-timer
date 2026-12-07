-- =====================================================================
-- CRM/Timer - Monvatti :: 0191 — Justificativas de atraso (parte que EXIGE)
-- =====================================================================
-- APLICAR SOMENTE DEPOIS do deploy do front que acompanha a 0190 (o front
-- novo ja envia o motivo ao finalizar e ja pede justificativa nas telas).
-- Licao da 0186: subir exigencia no banco com o front antigo no ar travou a
-- mudanca de prazo em producao por um fim de semana.
--
-- 1) Finalizar tarefa ATRASADA (nao padrao diaria) passa a exigir a
--    justificativa do due_at atual no banco (gatilho), nao so na tela.
-- 2) Fecha a brecha de prazo: so admin, consultor da empresa ou rotina do
--    sistema (GUC app.due_change_system, 0186) mudam due_at. Hoje a policy
--    ti_update_collaborator deixa o colaborador alterar o due_at da propria
--    tarefa pela API (em especial via RPC update_task_instance, que seta o
--    GUC do motivo). Nenhum fluxo legitimo do colaborador altera due_at
--    (verificado: front colaborador nao chama update_task_instance; rotinas
--    de expiracao/geracao nao fazem UPDATE de due_at).
--
-- 3) Cinta extra nas permissões da tabela: os default privileges do Supabase
--    deram ALL ao authenticated na criação (a RLS já bloqueia a escrita, sem
--    policies de insert/update/delete); o REVOKE explícito fecha a camada de
--    GRANT também. A escrita segue só pelas RPCs SECURITY DEFINER.
--
-- Aplicar com lock curto (horário de uso): os gatilhos tomam lock em
-- task_instances — se não conseguir em 3s, aborta e tenta de novo, sem
-- enfileirar o timer do time.
--
-- Reversão: supabase/migrations/reversao/0191_reversao.sql
-- Testes:   supabase/tests/0190_late_justifications.test.sql (T7/T9)
-- =====================================================================
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------
-- 1) Gatilho: finalizar atrasada exige justificativa do prazo atual
-- ---------------------------------------------------------------------
-- BEFORE UPDATE OF status: vale para timer_finish, timer_finish_listing e
-- qualquer UPDATE direto. timer_finish grava a justificativa (RPC interna
-- task_record_late_finish) ANTES do update, na mesma transacao — o gatilho
-- encontra a linha. Cancelar nao exige nada (so finalizar).
create or replace function task_finish_late_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_daily boolean;
begin
  if new.status = 'finalizada' and old.status in ('a_fazer', 'iniciada')
     and old.due_at is not null and old.due_at < now() then
    select coalesce(tt.from_standard, false) and tt.kind = 'diaria'
      into v_daily from task_templates tt where tt.id = new.template_id;
    if not coalesce(v_daily, false)
       and not exists (select 1 from task_late_justifications j
                        where j.task_id = new.id and j.missed_due_at = old.due_at) then
      raise exception 'Informe o motivo do atraso para finalizar esta tarefa.';
    end if;
  end if;
  return new;
end $$;

create trigger task_finish_late_guard_trg
  before update of status on task_instances
  for each row execute function task_finish_late_guard();

-- ---------------------------------------------------------------------
-- 2) Gatilho: so admin / consultor da empresa / sistema mudam due_at
-- ---------------------------------------------------------------------
-- Ordem alfabetica dos gatilhos BEFORE UPDATE OF due_at: task_due_change_trg
-- (0186, cobra motivo e carimba late_since) roda antes deste; qualquer
-- excecao aborta o statement inteiro, entao a ordem nao muda o resultado.
create or replace function task_due_role_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.due_at is distinct from old.due_at then
    if coalesce(current_setting('app.due_change_system', true), '') = 'on' then
      return new;
    end if;
    if (select is_admin())
       or new.company_id in (select my_consultant_companies()) then
      return new;
    end if;
    raise exception 'Apenas admin ou consultor da empresa podem alterar o prazo.';
  end if;
  return new;
end $$;

create trigger task_due_role_guard_trg
  before update of due_at on task_instances
  for each row execute function task_due_role_guard();

-- ---------------------------------------------------------------------
-- 3) REVOKE de escrita direta em task_late_justifications
-- ---------------------------------------------------------------------
revoke insert, update, delete, truncate on task_late_justifications from authenticated, anon;
