-- =====================================================================
-- CRM/Timer - Monvatti :: 0185 — Imagem de bucket privado vira referência
-- =====================================================================
-- Um token assinado gravado no HTML é um link PORTADOR: quem tiver a URL abre
-- o arquivo até ela expirar, mesmo sem login — e o editor assinava com ~10
-- anos. A partir de agora o HTML guarda só a REFERÊNCIA ao arquivo
-- (data-storage-path="bucket/caminho"); a leitura assina na hora com o mesmo
-- prazo de 1h dos anexos (app: lib/notes.ts + lib/private-image-refs.ts).
--
-- Esta migração reescreve o HTML JÁ GRAVADO nas quatro tabelas afetadas,
-- trocando a URL assinada dos buckets privados (task-files, cs-note-files)
-- pela referência. Buckets públicos (note-images/note-files) não mudam.
--
-- Conferência prévia (04/12/2026): linhas com token= —
--   task_instances.description: 1, task_instances.completion_note: 1,
--   task_templates.description: 1, cs_notes.content_html: 1,
--   cs_note_replies.body_html: 0.
--
-- BACKUP: as linhas afetadas vão para tabelas backup_0185_* (sem acesso a
-- anon/authenticated — o conteúdo do CS é admin-only). A reversão restaura a
-- partir delas: supabase/migrations/reversao/0185_reversao.sql.
-- =====================================================================

-- Reescrita de DADOS, sem efeito colateral: nenhum gatilho deve disparar
-- (auditoria de edição, eventos de histórico, sync). Fora de transação o SET
-- LOCAL vira aviso inócuo e o GUC abaixo ainda preserva os carimbos do CS.
set local session_replication_role = replica;
select set_config('app.task_checkbox', '1', true);

-- 1) Backups (apenas as linhas que serão alteradas).
create table backup_0185_task_instances as
  select id, description, completion_note from task_instances
   where description like '%/storage/v1/object/sign/%token=%'
      or completion_note like '%/storage/v1/object/sign/%token=%';
create table backup_0185_task_templates as
  select id, description from task_templates
   where description like '%/storage/v1/object/sign/%token=%';
create table backup_0185_cs_notes as
  select id, content_html from cs_notes
   where content_html like '%/storage/v1/object/sign/%token=%';
create table backup_0185_cs_note_replies as
  select id, body_html from cs_note_replies
   where body_html like '%/storage/v1/object/sign/%token=%';

revoke all on backup_0185_task_instances,
              backup_0185_task_templates,
              backup_0185_cs_notes,
              backup_0185_cs_note_replies
  from public, anon, authenticated;

-- 2) Reescrita: src="…/object/sign/<bucket>/<caminho>?token=…" vira
--    data-storage-path="<bucket>/<caminho>".
update task_instances set
  description = regexp_replace(description,
    'src="[^"]*/storage/v1/object/sign/(task-files|cs-note-files)/([^?"]+)\?[^"]*"',
    'data-storage-path="\1/\2"', 'g')
 where description like '%/storage/v1/object/sign/%token=%';

update task_instances set
  completion_note = regexp_replace(completion_note,
    'src="[^"]*/storage/v1/object/sign/(task-files|cs-note-files)/([^?"]+)\?[^"]*"',
    'data-storage-path="\1/\2"', 'g')
 where completion_note like '%/storage/v1/object/sign/%token=%';

update task_templates set
  description = regexp_replace(description,
    'src="[^"]*/storage/v1/object/sign/(task-files|cs-note-files)/([^?"]+)\?[^"]*"',
    'data-storage-path="\1/\2"', 'g')
 where description like '%/storage/v1/object/sign/%token=%';

update cs_notes set
  content_html = regexp_replace(content_html,
    'src="[^"]*/storage/v1/object/sign/(task-files|cs-note-files)/([^?"]+)\?[^"]*"',
    'data-storage-path="\1/\2"', 'g')
 where content_html like '%/storage/v1/object/sign/%token=%';

update cs_note_replies set
  body_html = regexp_replace(body_html,
    'src="[^"]*/storage/v1/object/sign/(task-files|cs-note-files)/([^?"]+)\?[^"]*"',
    'data-storage-path="\1/\2"', 'g')
 where body_html like '%/storage/v1/object/sign/%token=%';

-- 3) Conferência: nenhum token de bucket privado pode sobrar.
do $$
declare v_n bigint;
begin
  select
    (select count(*) from task_instances
      where description like '%/object/sign/task-files/%token=%'
         or description like '%/object/sign/cs-note-files/%token=%'
         or completion_note like '%/object/sign/task-files/%token=%'
         or completion_note like '%/object/sign/cs-note-files/%token=%')
  + (select count(*) from task_templates
      where description like '%/object/sign/task-files/%token=%'
         or description like '%/object/sign/cs-note-files/%token=%')
  + (select count(*) from cs_notes
      where content_html like '%/object/sign/task-files/%token=%'
         or content_html like '%/object/sign/cs-note-files/%token=%')
  + (select count(*) from cs_note_replies
      where body_html like '%/object/sign/task-files/%token=%'
         or body_html like '%/object/sign/cs-note-files/%token=%')
  into v_n;
  if v_n <> 0 then
    raise exception '0185 FALHOU: % linha(s) ainda com token de bucket privado.', v_n;
  end if;
end;
$$;
