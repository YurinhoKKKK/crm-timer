-- =====================================================================
-- 0181 — FASE 1: transferência automática de chamados Digisac
-- =====================================================================
-- Liga a automação provada na fase 0 (0180): chamado criado pelo CLIENTE
-- (ticket.created com origin='automatic', isOpen=true, userId=null) num grupo de
-- empresa HABILITADA é transferido para o colaborador responsável; sem resposta
-- da equipe em 30 minutos ÚTEIS (seg a sex, 8h30 às 12h e 13h30 às 18h, BRT),
-- volta para a fila. A lógica vive na Edge digisac-ticket-webhook (reescrita
-- nesta fase); aqui ficam as tabelas, a configuração e o cron de 5 minutos.
--
-- IDEMPOTÊNCIA (decisão): a Edge grava em digisac_auto_transfers ANTES de chamar
-- a API (upsert com ignoreDuplicates = INSERT ... ON CONFLICT DO NOTHING pela
-- unicidade de ticket_id), então aviso repetido ou simultâneo nunca transfere
-- duas vezes.
--
-- ESCRITA: só a Edge (service_role, bypass de RLS) grava em digisac_auto_transfers
-- — mesma exceção documentada das tabelas digisac_* (0128). As duas tabelas de
-- configuração são editadas pelo ADMIN na tela /admin/digisac-transferencias
-- (policies abaixo).
--
-- LGPD (decisão): a tabela guarda só ids, datas e marcações. Nenhum telefone,
-- nome de contato, texto de mensagem ou comments é gravado; a coluna erro guarda
-- apenas o tipo/status HTTP da falha.
--
-- LIMPEZA DA FASE 0: apaga as linhas da sondagem (a tabela fica, atrás da chave
-- probe_enabled, que começa DESLIGADA) e remove o segredo + RPC da Edge
-- digisac-transfer-test (a função deployada fica inerte e deve ser excluída no
-- painel; a pasta sai do repositório).
--
-- Reversão: rollback/0181_digisac_fase1_transferencia_automatica.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. CONFERÊNCIA (gate)
-- ---------------------------------------------------------------------
do $$
begin
  if to_regclass('public.digisac_auto_transfers') is not null then
    raise exception '0181 ABORTADA: tabela digisac_auto_transfers já existe.';
  end if;
  if to_regclass('public.digisac_auto_config') is not null then
    raise exception '0181 ABORTADA: tabela digisac_auto_config já existe.';
  end if;
  if to_regclass('public.digisac_auto_companies') is not null then
    raise exception '0181 ABORTADA: tabela digisac_auto_companies já existe.';
  end if;
  if to_regclass('public.digisac_webhook_probe') is null then
    raise exception '0181 ABORTADA: fase 0 (0180) não está aplicada.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 1. Configuração: chave geral + chave da sondagem (linha única) e a lista de
--    empresas habilitadas. Ambas começam no estado seguro: automação DESLIGADA,
--    sondagem DESLIGADA, piloto só com "Teste 1 (Yuri)".
-- ---------------------------------------------------------------------
create table digisac_auto_config (
  id            boolean primary key default true check (id), -- força linha única
  enabled       boolean not null default false,  -- chave geral da automação
  probe_enabled boolean not null default false,  -- sondagem (digisac_webhook_probe)
  updated_at    timestamptz not null default now()
);
comment on table digisac_auto_config is
  'Fase 1 Digisac (0181): chaves da transferência automática. Linha única; edição só por admin na tela /admin/digisac-transferencias.';
insert into digisac_auto_config (id) values (true);

create table digisac_auto_companies (
  company_id uuid primary key references companies(id) on delete cascade,
  created_at timestamptz not null default now()
);
comment on table digisac_auto_companies is
  'Fase 1 Digisac (0181): empresas com a transferência automática habilitada (piloto começa só com Teste 1).';

-- Piloto: Teste 1 (Yuri). O select protege contra ambiente sem a empresa.
insert into digisac_auto_companies (company_id)
select id from companies where id = '4f0c3dbf-e095-41dc-bf95-1600a546ca84';

-- ---------------------------------------------------------------------
-- 2. Registro das transferências da automação. ticket_id único é a trava de
--    idempotência. Além das colunas combinadas, guardamos:
--      to_digisac_user_id  — usuário Digisac exato para quem transferimos (a
--                            devolução só acontece se o chamado AINDA estiver
--                            com ele; o vínculo em digisac_users pode mudar);
--      from_department_id  — departamento de origem do aviso de criação (é a
--                            fila para onde a devolução manda de volta);
--      resolved_at         — quando o acompanhamento terminou (tela do admin).
-- ---------------------------------------------------------------------
create table digisac_auto_transfers (
  ticket_id          text primary key,            -- id do chamado no Digisac
  contact_id         text not null,               -- id do contato (grupo)
  company_id         uuid references companies(id) on delete set null,
  to_profile_id      uuid references profiles(id) on delete set null,
  to_digisac_user_id text,
  from_department_id text,
  created_at         timestamptz not null default now(),
  transferred_at     timestamptz,                 -- nulo até a API confirmar
  deadline_at        timestamptz,                 -- 30 min úteis após transferred_at
  resolved_at        timestamptz,
  outcome            text not null check (outcome in
                       ('transferido','respondido','devolvido','ignorado','erro')),
  reason             text,
  erro               text
);
comment on table digisac_auto_transfers is
  'Fase 1 Digisac (0181): chamados que a automação transferiu (ou tentou). Só ids, datas e marcações (LGPD). Escrita só pela Edge digisac-ticket-webhook.';

create index digisac_auto_transfers_pending_idx
  on digisac_auto_transfers (deadline_at)
  where outcome = 'transferido';
create index digisac_auto_transfers_created_idx
  on digisac_auto_transfers (created_at desc);

-- ---------------------------------------------------------------------
-- 3. RLS. Leitura só admin nas três. Configuração: admin edita direto (UPDATE
--    na config; INSERT/DELETE nas empresas). digisac_auto_transfers NÃO tem
--    policy de escrita (só a service_role grava, por bypass).
-- ---------------------------------------------------------------------
alter table digisac_auto_config    enable row level security;
alter table digisac_auto_companies enable row level security;
alter table digisac_auto_transfers enable row level security;

create policy dac_select on digisac_auto_config    for select using ((select is_admin()));
create policy dac_update on digisac_auto_config    for update
  using ((select is_admin())) with check ((select is_admin()));
create policy dacc_select on digisac_auto_companies for select using ((select is_admin()));
create policy dacc_insert on digisac_auto_companies for insert with check ((select is_admin()));
create policy dacc_delete on digisac_auto_companies for delete using ((select is_admin()));
create policy dat_select on digisac_auto_transfers  for select using ((select is_admin()));

grant select, update on digisac_auto_config to authenticated;
grant select, insert, delete on digisac_auto_companies to authenticated;
grant select on digisac_auto_transfers to authenticated;

-- ---------------------------------------------------------------------
-- 4. Limpeza da fase 0: zera a sondagem (a chave probe_enabled passa a mandar)
--    e remove o segredo + RPC da digisac-transfer-test (função fica inerte:
--    sem o segredo, recusa tudo com 401).
-- ---------------------------------------------------------------------
delete from digisac_webhook_probe;

drop function if exists _digisac_fase0_secret();
delete from vault.secrets where name = 'digisac_fase0_secret';

-- ---------------------------------------------------------------------
-- 5. Cron de 5 em 5 minutos: varredura de prazo. Chama a rota /deadline da
--    própria Edge do webhook, com o MESMO segredo da URL (?s=), lido do Vault —
--    padrão da 0128: o segredo nunca sai do servidor.
-- ---------------------------------------------------------------------
select cron.unschedule('digisac-auto-deadline-5min')
 where exists (select 1 from cron.job where jobname = 'digisac-auto-deadline-5min');
select cron.schedule(
  'digisac-auto-deadline-5min',
  '*/5 * * * *',
  $cron$
  select net.http_post(
    url := 'https://odpcgeiaikdvpoydcfyu.supabase.co/functions/v1/digisac-ticket-webhook/deadline?s='
           || (select decrypted_secret from vault.decrypted_secrets where name = 'digisac_webhook_secret'),
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $cron$
);
