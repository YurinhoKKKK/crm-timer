-- =====================================================================
-- REVERSÃO da 0180 — remove TODA a prova da fase 0 (transferência Digisac).
-- =====================================================================
-- Apaga a tabela de sondagem, as RPCs de segredo e os dois segredos do Vault.
-- As Edge Functions digisac-transfer-test e digisac-ticket-webhook devem ser
-- removidas pelo painel (Edge Functions) ou CLI; sem os segredos elas passam a
-- recusar tudo (401), então ficam inertes até lá.
-- ATENÇÃO: os registros de sondagem (digisac_webhook_probe) são perdidos — são
-- descartáveis por definição (só formato + ids, nada de conteúdo).
-- =====================================================================

drop table if exists digisac_webhook_probe;

drop function if exists _digisac_fase0_secret();
drop function if exists _digisac_webhook_secret();

delete from vault.secrets where name in ('digisac_fase0_secret', 'digisac_webhook_secret');
