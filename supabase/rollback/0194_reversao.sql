-- Reversão da 0194. ATENÇÃO: derruba personal_tasks e personal_task_items
-- COM os dados, e apaga os arquivos do bucket personal-files. As notificações
-- já geradas (pessoal_atribuida / pessoal_lembrete) são apagadas para o CHECK
-- antigo poder voltar.

select cron.unschedule('personal-reminders-scan')
 where exists (select 1 from cron.job where jobname = 'personal-reminders-scan');

drop function if exists personal_reminders_scan();
drop function if exists personal_item_delete(uuid);
drop function if exists personal_item_reorder(uuid, uuid[]);
drop function if exists personal_item_toggle(uuid, boolean);
drop function if exists personal_item_update(uuid, text);
drop function if exists personal_item_add(uuid, text);
drop function if exists personal_task_cancel(uuid, text);
drop function if exists personal_task_conclude(uuid);
drop function if exists personal_task_update(uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz);
drop function if exists personal_task_create(text, uuid, text, text, jsonb, uuid, text, timestamptz, timestamptz, text[]);
drop function if exists personal_task_guard(uuid, text);

-- Sino volta ao CHECK anterior (17 tipos). Apaga antes as notificações dos
-- tipos novos (dados desta própria funcionalidade).
delete from notifications where type in ('pessoal_atribuida','pessoal_lembrete');
alter table notifications drop constraint notifications_type_check;
alter table notifications add constraint notifications_type_check check (type = any (array[
  'mencionado','resposta_recebida','tarefa_atribuida','tarefa_recorrente_atribuida',
  'listagem_ajuste_solicitado','reuniao_convite','reuniao_cancelada',
  'empresa_onboarding','empresa_renovacao',
  'digisac_sync_auth','digisac_sync_error','digisac_sync_stalled',
  'reuniao_em_andamento','reuniao_encerrada_auto','reuniao_fora_google',
  'agenda_conta_diferente','agenda_evento_apagado'
]));

-- Storage: policies e bucket (os objetos saem pelo Storage API; o delete
-- direto abaixo é o caminho de emergência aceito na reversão).
drop policy if exists personal_files_select on storage.objects;
drop policy if exists personal_files_insert on storage.objects;
drop policy if exists personal_files_delete on storage.objects;
delete from storage.objects where bucket_id = 'personal-files';
delete from storage.buckets where id = 'personal-files';

drop table if exists personal_task_items;
drop table if exists personal_tasks;

drop function if exists is_internal_profile(uuid);
