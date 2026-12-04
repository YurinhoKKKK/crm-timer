"use client";

import { useState } from "react";
import NoteBody from "@/components/company-central/NoteBody";
import AttachmentList from "@/components/rich-text/Attachments";
import Lightbox from "@/components/Lightbox";
import type { TaskRichView } from "@/lib/task-content";

// Leitura da descrição e do resumo de finalização de uma tarefa — MESMO
// componente de leitura das Atualizações (NoteBody + AttachmentList + Lightbox):
// imagens embutidas (clique amplia) e lista de anexos com URL assinada.
// Conteúdo antigo em texto puro continua como sempre foi: escapado pelo React e
// com quebras de linha (whitespace-pre-wrap). Checklists são somente leitura
// aqui (a tarefa se edita nos formulários próprios).
export default function TaskRichContent({
  view,
  textClassName = "text-sm text-fg whitespace-pre-wrap",
  compactAttachments = false,
}: {
  view: TaskRichView;
  textClassName?: string;
  compactAttachments?: boolean;
}) {
  const [lightbox, setLightbox] = useState<{
    images: string[];
    index: number;
  } | null>(null);

  if (!view.html && !view.text && view.attachments.length === 0) return null;

  return (
    <div>
      {view.html ? (
        <NoteBody
          html={view.html}
          onImageClick={(images, index) => setLightbox({ images, index })}
          taskReadOnlyTitle="As caixas de seleção são somente leitura aqui."
        />
      ) : view.text ? (
        <p className={textClassName}>{view.text}</p>
      ) : null}
      <AttachmentList items={view.attachments} compact={compactAttachments} />
      {lightbox && (
        <Lightbox
          images={lightbox.images}
          index={lightbox.index}
          onClose={() => setLightbox(null)}
          onNavigate={(i) => setLightbox((s) => (s ? { ...s, index: i } : s))}
        />
      )}
    </div>
  );
}
