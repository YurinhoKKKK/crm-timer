"use client";

import { useMemo, type MutableRefObject } from "react";
import dynamic from "next/dynamic";
import type {
  EditorStorage,
  EditorUploadSession,
} from "@/components/company-central/NoteEditor";
import type { NoteAttachmentMeta } from "@/lib/notes";
import { PERSONAL_FILES_BUCKET } from "@/lib/personal";
import { plainTextToHtml } from "@/lib/html-text";

const NoteEditorLazy = dynamic(
  () => import("@/components/company-central/NoteEditor"),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-xl border border-line bg-surface px-3 py-6 text-sm text-fg-subtle">
        Carregando editor…
      </div>
    ),
  }
);

// Editor rico EMBUTIDO da descrição de tarefa PESSOAL (0194): mesmo NoteEditor
// das tarefas, apontando para o bucket PRIVADO personal-files com caminho
// {owner_id}/{creator_id}/{uuid}/{arquivo} e URL assinada (0196). 1º segmento =
// DONO, 2º = CRIADOR (= quem cria/edita o item): a policy deixa dono, criador e
// admin lerem/subirem, e ninguém mais.
export default function PersonalRichEditor({
  userId,
  ownerId,
  creatorId,
  initialContent = "",
  initialAttachments = [],
  placeholder,
  toolbarOffset = "60px",
  autoFocus = false,
  onChange,
  onAttachmentsChange,
  onUploadingChange,
  sessionRef,
}: {
  userId: string;
  // Sem dono escolhido ainda: texto livre, anexos bloqueados (o caminho do
  // upload precisa do owner_id).
  ownerId: string | null;
  // 2º segmento do caminho: na criação é o próprio usuário; na edição é o
  // criador do item (ou o dono, se o criador saiu do sistema).
  creatorId: string | null;
  initialContent?: string | null;
  initialAttachments?: NoteAttachmentMeta[];
  placeholder?: string;
  toolbarOffset?: string;
  // Cursor nasce dentro do editor ao montar (edição aberta por clique).
  autoFocus?: boolean;
  onChange?: (html: string, isEmpty: boolean) => void;
  onAttachmentsChange?: (attachments: NoteAttachmentMeta[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  sessionRef?: MutableRefObject<EditorUploadSession | null>;
}) {
  const storage: EditorStorage = useMemo(
    () => ({
      imagesBucket: PERSONAL_FILES_BUCKET,
      filesBucket: PERSONAL_FILES_BUCKET,
      signed: true,
      pathPrefix: ownerId && creatorId ? `${ownerId}/${creatorId}` : undefined,
    }),
    [ownerId, creatorId]
  );

  const initialHTML = useMemo(
    () => plainTextToHtml(initialContent ?? ""),
    [initialContent]
  );

  return (
    <NoteEditorLazy
      userId={userId}
      embedded
      initialHTML={initialHTML}
      initialAttachments={initialAttachments}
      showClientVisibility={false}
      showAreas={false}
      storage={storage}
      placeholder={placeholder}
      toolbarOffset={toolbarOffset}
      autoFocus={autoFocus}
      onChange={onChange}
      onAttachmentsChange={onAttachmentsChange}
      onUploadingChange={onUploadingChange}
      uploadSessionRef={sessionRef}
      uploadsDisabledReason={
        ownerId
          ? null
          : "Escolha o responsável antes de anexar arquivos ou imagens."
      }
      pathChangeNotice="O responsável mudou: os arquivos anexados foram descartados. Anexe novamente."
    />
  );
}
