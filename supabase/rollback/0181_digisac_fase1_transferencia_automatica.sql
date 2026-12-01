-- =====================================================================
-- REVERSÃO da 0181 — desmonta a FASE 1 da transferência automática Digisac.
-- =====================================================================
-- Remove o cron da varredura e as três tabelas da fase 1. A Edge
-- digisac-ticket-webhook deve voltar à versão de sondagem da fase 0 (redeploy)
-- ou ser removida no painel; sem as tabelas, a versão da fase 1 passa a só
-- responder 200 sem agir (as consultas falham e nada é transferido).
--
-- NÃO desfaz a limpeza da fase 0: as linhas antigas de digisac_webhook_probe e
-- o segredo digisac_fase0_secret (+ RPC _digisac_fase0_secret) eram
-- descartáveis e não são recriados. O segredo digisac_webhook_secret (URL do
-- webhook) fica, pois pertence à 0180.
-- ATENÇÃO: o histórico de digisac_auto_transfers é perdido.
-- =====================================================================

select cron.unschedule('digisac-auto-deadline-5min')
 where exists (select 1 from cron.job where jobname = 'digisac-auto-deadline-5min');

drop table if exists digisac_auto_transfers;
drop table if exists digisac_auto_companies;
drop table if exists digisac_auto_config;
