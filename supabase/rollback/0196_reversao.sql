-- Reversão da 0196. Volta o espaço pessoal ao estado da 0194+0195:
--   · remove personal_task_reopen;
--   · restaura personal_task_update / personal_task_cancel SEM o aviso
--     'pessoal_alterada';
--   · restaura as policies do bucket personal-files para o caminho
--     {owner_id}/{uuid}/{arquivo} (arquivos já no caminho de 3 segmentos
--     continuam legíveis pelo dono — 1º segmento — e pelo admin);
--   · tira 'pessoal_alterada' do CHECK (apaga antes essas notificações);
--   · derruba closed_at e o índice.

set local lock_timeout = '3s';

drop function if exists personal_task_reopen(uuid);

-- update / cancel de volta ao corpo da 0194 (sem notificação de alteração).
create or replace function personal_task_update(
  p_task uuid, p_title text,
  p_description text default null,
  p_attachments jsonb default '[]'::jsonb,
  p_company uuid default null,
  p_priority text default 'media',
  p_due timestamptz default null,
  p_remind timestamptz default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v personal_tasks := personal_task_guard(p_task, 'editar');
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
begin
  if v_title is null then
    raise exception 'Informe o título.';
  end if;
  if p_priority not in ('baixa','media','alta') then
    raise exception 'Prioridade inválida.';
  end if;
  if v.kind = 'lembrete' and p_remind is null then
    raise exception 'Informe a data e a hora do lembrete.';
  end if;
  if p_company is not null and not company_exists(p_company) then
    raise exception 'Empresa não encontrada.';
  end if;
  if p_attachments is not null and jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'Anexos inválidos.';
  end if;

  update personal_tasks set
    title = v_title,
    description = p_description,
    description_attachments = coalesce(p_attachments, '[]'::jsonb),
    company_id = p_company,
    priority = p_priority,
    due_at = case when kind = 'lembrete' then null else p_due end,
    remind_at = p_remind,
    reminded_at = case when p_remind is distinct from remind_at then null else reminded_at end
  where id = p_task;
end $$;
revoke all on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz) from public, anon;
grant execute on function personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz) to authenticated, service_role;

create or replace function personal_task_cancel(p_task uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v personal_tasks := personal_task_guard(p_task, 'cancelar');
begin
  update personal_tasks set status = 'cancelada', cancelled_at = now(),
         cancel_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = p_task;
end $$;
revoke all on function personal_task_cancel(uuid, text) from public, anon;
grant execute on function personal_task_cancel(uuid, text) to authenticated, service_role;

-- Storage de volta ao caminho {owner_id}/{uuid}/{arquivo} da 0194.
drop policy if exists personal_files_select on storage.objects;
create policy personal_files_select on storage.objects
  for select using (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (
      (storage.foldername(name))[1] = (select auth.uid()::text)
      or owner_id = (select auth.uid()::text)
      or (select is_admin())
    )
  );

drop policy if exists personal_files_insert on storage.objects;
create policy personal_files_insert on storage.objects
  for insert with check (
    bucket_id = 'personal-files'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    and (select is_internal_profile(auth.uid()))
    and is_internal_profile(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists personal_files_delete on storage.objects;
create policy personal_files_delete on storage.objects
  for delete using (
    bucket_id = 'personal-files'
    and (
      owner_id = (select auth.uid()::text)
      or (storage.foldername(name))[1] = (select auth.uid()::text)
      or (select is_admin())
    )
  );

-- Sino volta ao CHECK da 0194 (sem 'pessoal_alterada').
delete from notifications where type = 'pessoal_alterada';
alter table notifications drop constraint notifications_type_check;
alter table notifications add constraint notifications_type_check check (type = any (array[
  'mencionado','resposta_recebida','tarefa_atribuida','tarefa_recorrente_atribuida',
  'listagem_ajuste_solicitado','reuniao_convite','reuniao_cancelada',
  'empresa_onboarding','empresa_renovacao',
  'digisac_sync_auth','digisac_sync_error','digisac_sync_stalled',
  'reuniao_em_andamento','reuniao_encerrada_auto','reuniao_fora_google',
  'agenda_conta_diferente','agenda_evento_apagado',
  'pessoal_atribuida','pessoal_lembrete'
]));

drop index if exists idx_pt_closed;
alter table personal_tasks drop column if exists closed_at;
