"use client";

import { useMemo, type MutableRefObject } from "react";
import dynamic from "next/dynamic";
import type {
  EditorStorage,
  EditorUploadSession,
} from "@/components/company-central/NoteEditor";
import type { NoteAttachmentMeta } from "@/lib/notes";
import { TASK_FILES_BUCKET } from "@/lib/task-files";
import { plainTextToHtml } from "@/lib/html-text";

// O TipTap só entra no bundle quando o formulário realmente mostra o editor.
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

// Editor rico EMBUTIDO para os campos de tarefa (descrição e resumo de
// finalização): o mesmo NoteEditor das Atualizações, apontando para o bucket
// PRIVADO task-files com caminho {company_id}/{uuid}/{arquivo} e URL assinada.
// Sem rodapé próprio: o formulário pai salva/cancela e controla a sessão de
// uploads via sessionRef (cancelou = uploads descartados; salvou = commit).
export default function TaskRichEditor({
  userId,
  companyId,
  initialContent = "",
  initialAttachments = [],
  placeholder,
  toolbarOffset = "60px",
  onChange,
  onAttachmentsChange,
  onUploadingChange,
  sessionRef,
}: {
  userId: string;
  // Sem empresa escolhida ainda: o texto é livre, mas anexos ficam bloqueados
  // (o caminho do upload precisa do company_id).
  companyId: string | null;
  // Valor como está no banco: HTML (novo) ou texto puro (antigo) — o texto puro
  // é convertido para parágrafos sem perder quebras de linha.
  initialContent?: string | null;
  initialAttachments?: NoteAttachmentMeta[];
  placeholder?: string;
  toolbarOffset?: string;
  onChange?: (html: string, isEmpty: boolean) => void;
  onAttachmentsChange?: (attachments: NoteAttachmentMeta[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  sessionRef?: MutableRefObject<EditorUploadSession | null>;
}) {
  const storage: EditorStorage = useMemo(
    () => ({
      imagesBucket: TASK_FILES_BUCKET,
      filesBucket: TASK_FILES_BUCKET,
      signed: true,
      pathPrefix: companyId || undefined,
    }),
    [companyId]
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
      onChange={onChange}
      onAttachmentsChange={onAttachmentsChange}
      onUploadingChange={onUploadingChange}
      uploadSessionRef={sessionRef}
      uploadsDisabledReason={
        companyId
          ? null
          : "Escolha a empresa antes de anexar arquivos ou imagens."
      }
    />
  );
}
