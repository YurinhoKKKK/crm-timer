-- 0203: cargo CS escreve nas Atualizações das empresas (company_notes).
--
-- Decisão: o cs passa a ter o MESMO alcance do consultor nas Atualizações,
-- mas em TODAS as empresas (ele já lê tudo pela 0183): cria, edita e exclui
-- as PRÓPRIAS; não toca nas dos outros. Admin segue gerenciando tudo.
--
-- Mecânica: ESTENDE as políticas existentes com o ramo do cs via ALTER
-- POLICY (nenhuma política paralela que afrouxe o resto; as expressões
-- antigas são mantidas na íntegra e ganham só o "or ... cs"). Aditiva;
-- reversão em supabase/rollback/0203_cs_company_notes_write.sql.
--
-- Nada muda em RPCs/gatilhos/notificações: toggle_note_checkbox é SECURITY
-- INVOKER (a RLS daqui é a barreira; a action já trata o cs como autor
-- comum, sem poder de admin); sync_content_mentions e mentionable_users
-- usam user_reaches_company, que já alcança o cs em qualquer empresa;
-- notify_mention/notify_note_reply são agnósticos de cargo.

begin;
set local lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- company_notes: INSERT (autor = ele mesmo, qualquer empresa), UPDATE e
-- DELETE (só as próprias).
-- ---------------------------------------------------------------------------

alter policy cn_insert on public.company_notes
  with check (
    author_id = (select auth.uid())
    and (
      (select is_admin())
      or company_id in (select my_consultant_companies())
      or company_id in (select my_collaborator_companies())
      or (
        board_area_for_role((select auth_role())) is not null
        and note_origin_area(origin) = board_area_for_role((select auth_role()))
        and (company_id in (select my_traffic_companies())
          or company_id in (select my_dev_companies()))
      )
      or (select auth_role()) = 'cs'::user_role
    )
  );

alter policy cn_update on public.company_notes
  using (
    (select is_admin())
    or (author_id = (select auth.uid())
        and (company_id in (select my_consultant_companies())
          or company_id in (select my_collaborator_companies())))
    or (author_id = (select auth.uid())
        and board_area_for_role((select auth_role())) is not null
        and (company_id in (select my_traffic_companies())
          or company_id in (select my_dev_companies()))
        and note_has_area(id, board_area_for_role((select auth_role()))))
    or (author_id = (select auth.uid()) and (select auth_role()) = 'cs'::user_role)
  )
  with check (
    (select is_admin())
    or (author_id = (select auth.uid())
        and (company_id in (select my_consultant_companies())
          or company_id in (select my_collaborator_companies())))
    or (author_id = (select auth.uid())
        and board_area_for_role((select auth_role())) is not null
        and (company_id in (select my_traffic_companies())
          or company_id in (select my_dev_companies()))
        and note_has_area(id, board_area_for_role((select auth_role()))))
    or (author_id = (select auth.uid()) and (select auth_role()) = 'cs'::user_role)
  );

alter policy cn_delete on public.company_notes
  using (
    (select is_admin())
    or (author_id = (select auth.uid())
        and (select auth_role()) = any (array['consultor', 'colaborador', 'cs']::user_role[]))
  );

-- ---------------------------------------------------------------------------
-- company_note_areas: INSERT e DELETE quando a nota é dele (espelho do ramo
-- do consultor, sem a exigência de vínculo — o cs alcança todas).
-- ---------------------------------------------------------------------------

alter policy cna_insert on public.company_note_areas
  with check (
    exists (
      select 1 from company_notes n
      where n.id = company_note_areas.note_id
        and (
          (select is_admin())
          or (n.author_id = (select auth.uid())
              and (n.company_id in (select my_consultant_companies())
                or n.company_id in (select my_collaborator_companies())))
          or (n.author_id = (select auth.uid())
              and board_area_for_role((select auth_role())) is not null
              and (n.company_id in (select my_traffic_companies())
                or n.company_id in (select my_dev_companies())))
          or (n.author_id = (select auth.uid())
              and (select auth_role()) = 'cs'::user_role)
        )
    )
  );

alter policy cna_delete on public.company_note_areas
  using (
    exists (
      select 1 from company_notes n
      where n.id = company_note_areas.note_id
        and (
          (select is_admin())
          or (n.author_id = (select auth.uid())
              and (n.company_id in (select my_consultant_companies())
                or n.company_id in (select my_collaborator_companies())))
          or (n.author_id = (select auth.uid())
              and board_area_for_role((select auth_role())) is not null
              and (n.company_id in (select my_traffic_companies())
                or n.company_id in (select my_dev_companies())))
          or (n.author_id = (select auth.uid())
              and (select auth_role()) = 'cs'::user_role)
        )
    )
  );

-- ---------------------------------------------------------------------------
-- company_note_replies: INSERT para o cs (autor = ele mesmo) em qualquer
-- nota que ele lê (cn_select_cs dá todas). UPDATE já é por autor: intacto.
-- ---------------------------------------------------------------------------

alter policy cnr_insert on public.company_note_replies
  with check (
    author_id = (select auth.uid())
    and exists (
      select 1 from company_notes n
      where n.id = company_note_replies.note_id
        and (
          (select is_admin())
          or n.company_id in (select my_consultant_companies())
          or n.company_id in (select my_collaborator_companies())
          or (board_area_for_role((select auth_role())) is not null
              and (n.company_id in (select my_traffic_companies())
                or n.company_id in (select my_dev_companies()))
              and note_has_area(n.id, board_area_for_role((select auth_role()))))
          or (select auth_role()) = 'cs'::user_role
        )
    )
  );

commit;
