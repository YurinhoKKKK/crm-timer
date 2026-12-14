-- Reversão da 0203: tira o ramo do cs das políticas de escrita de
-- company_notes / company_note_areas / company_note_replies, restaurando as
-- expressões exatamente como eram (0183 e anteriores). O SELECT do cs
-- (cn_select_cs etc.) não é tocado.

begin;
set local lock_timeout = '3s';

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
  );

alter policy cn_delete on public.company_notes
  using (
    (select is_admin())
    or (author_id = (select auth.uid())
        and (select auth_role()) = any (array['consultor', 'colaborador']::user_role[]))
  );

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
        )
    )
  );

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
        )
    )
  );

commit;
