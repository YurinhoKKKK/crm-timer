-- =====================================================================
-- 0180 — FASE 0 (prova) da transferência automática de chamados Digisac
-- =====================================================================
-- Objetivo: provar que (a) o token atual transfere chamado, (b) o webhook de
-- "Chamados: Ao criar" chega com os campos de que precisamos e (c) a devolução
-- para a fila (transfer só com departmentId) funciona. NADA de automação aqui;
-- a Fase 1 só começa após o OK do dono.
--
-- SEGREDOS (decisão: nunca no chat nem no código): os dois segredos são GERADOS
-- DENTRO DO BANCO (gen_random_bytes) e guardados no Vault. Ninguém os digita:
--   · digisac_fase0_secret   — autoriza chamadas à Edge digisac-transfer-test.
--     O teste é disparado DO PRÓPRIO BANCO via pg_net lendo o Vault (mesmo
--     padrão do cron da 0128), então o valor nunca aparece fora do servidor.
--   · digisac_webhook_secret — vai na URL do webhook (?s=...). O dono recupera
--     a URL completa rodando um SELECT no SQL Editor do Supabase.
-- As Edge Functions validam o segredo lendo o Vault pelas RPCs abaixo
-- (SECURITY DEFINER, EXECUTE só para service_role — Edge usa a service key;
-- nenhum usuário do app alcança).
--
-- PRIVACIDADE (LGPD, decisão): a tabela de sondagem guarda só o FORMATO do
-- payload (nome do campo → tipo) e um conjunto branco de ids/flags (ids de
-- chamado/contato/usuário, isOpen, timestamps). Nenhum texto de mensagem, nome
-- ou telefone é gravado; a Edge descarta esses campos antes do INSERT.
--
-- CONFERÊNCIA ANTES: aborta se já existir qualquer artefato (indica fase 0 já
-- aplicada ou colisão de nome). Reversão: rollback/0180_*.sql (apaga tabela,
-- RPCs e os dois segredos do Vault).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. CONFERÊNCIA (gate)
-- ---------------------------------------------------------------------
do $$
begin
  if to_regclass('public.digisac_webhook_probe') is not null then
    raise exception '0180 ABORTADA: tabela digisac_webhook_probe já existe.';
  end if;
  if exists (select 1 from pg_proc where proname in ('_digisac_fase0_secret', '_digisac_webhook_secret')) then
    raise exception '0180 ABORTADA: RPC de segredo da fase 0 já existe.';
  end if;
  if exists (select 1 from vault.secrets where name in ('digisac_fase0_secret', 'digisac_webhook_secret')) then
    raise exception '0180 ABORTADA: segredo da fase 0 já existe no Vault.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 1. Segredos gerados no servidor (64 hex chars cada). Valores nunca exibidos.
-- ---------------------------------------------------------------------
select vault.create_secret(
  encode(extensions.gen_random_bytes(32), 'hex'),
  'digisac_fase0_secret',
  'Fase 0 Digisac (0180): autoriza a Edge digisac-transfer-test. Teste disparado do banco via pg_net.');

select vault.create_secret(
  encode(extensions.gen_random_bytes(32), 'hex'),
  'digisac_webhook_secret',
  'Fase 0 Digisac (0180): segredo da URL do webhook digisac-ticket-webhook (?s=...).');

-- ---------------------------------------------------------------------
-- 2. RPCs que entregam o segredo SÓ à service_role (as Edge Functions validam
--    o chamador comparando em tempo constante). PostgREST não expõe o schema
--    vault, por isso o wrapper em public.
-- ---------------------------------------------------------------------
create function _digisac_fase0_secret()
returns text
language sql stable security definer set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'digisac_fase0_secret';
$$;
revoke all on function _digisac_fase0_secret() from public, anon, authenticated;
grant execute on function _digisac_fase0_secret() to service_role;

create function _digisac_webhook_secret()
returns text
language sql stable security definer set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'digisac_webhook_secret';
$$;
revoke all on function _digisac_webhook_secret() from public, anon, authenticated;
grant execute on function _digisac_webhook_secret() to service_role;

-- ---------------------------------------------------------------------
-- 3. Sondagem do webhook: formato + ids/flags do conjunto branco. Escrita só
--    pela Edge (service_role, que passa por cima da RLS); leitura só admin.
-- ---------------------------------------------------------------------
create table digisac_webhook_probe (
  id           uuid primary key default gen_random_uuid(),
  received_at  timestamptz not null default now(),
  method       text,
  event        text,          -- nome do evento (enum do Digisac), se vier
  header_names text[],        -- só os NOMES dos cabeçalhos, nunca valores
  shape        jsonb,         -- campo → tipo (recursivo); nunca valores de texto
  picked       jsonb          -- conjunto branco: ids/booleans/timestamps
);
comment on table digisac_webhook_probe is
  'Fase 0 (0180): sondagem do webhook de chamados do Digisac. Guarda só o FORMATO do payload e ids/flags; nenhum texto de mensagem, nome ou telefone (LGPD). Descartável: a reversão da 0180 ou a Fase 1 removem.';

alter table digisac_webhook_probe enable row level security;
create policy dwp_select on digisac_webhook_probe for select
  using ((select is_admin()));
