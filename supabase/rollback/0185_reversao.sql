-- =====================================================================
-- REVERSÃO da 0185 (imagem de bucket privado como referência)
-- =====================================================================
-- Restaura o HTML original (com as URLs assinadas antigas) a partir dos
-- backups e remove as tabelas de backup. ATENÇÃO: os tokens restaurados podem
-- já ter expirado (os do editor novo duram 1h); a reversão só faz sentido
-- revertendo JUNTO o código do app (sanitizador e leitura), que voltaria a
-- gravar e exibir URLs assinadas.
-- =====================================================================

set local session_replication_role = replica;
select set_config('app.task_checkbox', '1', true);

update task_instances t
   set description = b.description,
       completion_note = b.completion_note
  from backup_0185_task_instances b
 where b.id = t.id;

update task_templates t
   set description = b.description
  from backup_0185_task_templates b
 where b.id = t.id;

update cs_notes t
   set content_html = b.content_html
  from backup_0185_cs_notes b
 where b.id = t.id;

update cs_note_replies t
   set body_html = b.body_html
  from backup_0185_cs_note_replies b
 where b.id = t.id;

drop table if exists backup_0185_task_instances;
drop table if exists backup_0185_task_templates;
drop table if exists backup_0185_cs_notes;
drop table if exists backup_0185_cs_note_replies;
