"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateTaskInstance } from "../../actions";
import Combobox from "@/components/Combobox";
import { DateTimeField } from "@/components/DateField";
import TaskRichEditor from "@/components/TaskRichEditor";
import type { EditorUploadSession } from "@/components/company-central/NoteEditor";
import type { NoteAttachmentMeta } from "@/lib/notes";
import { inputClass, labelClass, hintClass, btnPrimary } from "@/lib/ui";

type PersonOption = { id: string; full_name: string; email: string };
type SaveStatus = "idle" | "saving" | "saved" | "error";

// ISO (UTC) -> valor de <input type="datetime-local"> no horário local.
function isoToLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

// Valor de datetime-local (horário local) -> ISO (UTC) ou null se vazio.
function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export default function TaskInstanceEditor({
  userId,
  taskId,
  companyId,
  initial,
  collaborators,
}: {
  // Quem edita (para o editor rich text da descrição).
  userId: string;
  taskId: string;
  companyId: string;
  initial: {
    title: string;
    description: string | null;
    descriptionAttachments: NoteAttachmentMeta[];
    instructions: string | null;
    due_at: string | null;
    collaborator_id: string;
  };
  collaborators: PersonOption[];
}) {
  const router = useRouter();
  const [title, setTitle] = useState(initial.title);
  // Descrição rich text (NoteEditor embutido): HTML + anexos no bucket privado
  // task-files. Texto puro antigo é convertido para parágrafos no editor.
  const [description, setDescription] = useState(initial.description ?? "");
  const [descriptionAttachments, setDescriptionAttachments] = useState<
    NoteAttachmentMeta[]
  >(initial.descriptionAttachments);
  const [descriptionUploading, setDescriptionUploading] = useState(false);
  const descriptionSessionRef = useRef<EditorUploadSession | null>(null);
  const [instructions, setInstructions] = useState(initial.instructions ?? "");
  const initialDueLocal = isoToLocalInput(initial.due_at);
  const [dueAtLocal, setDueAtLocal] = useState(initialDueLocal);
  const [collaboratorId, setCollaboratorId] = useState(initial.collaborator_id);
  // Motivo da mudança de prazo (0186): obrigatório só quando o prazo muda.
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const dueChanged = dueAtLocal !== initialDueLocal;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (dueChanged && !reason.trim()) {
      setStatus("error");
      setErrorMsg("Informe o motivo da alteração de prazo.");
      return;
    }

    setStatus("saving");
    const { error } = await updateTaskInstance(taskId, companyId, {
      title,
      description,
      descriptionAttachments,
      instructions,
      dueAt: localInputToIso(dueAtLocal),
      collaboratorId,
      reason: dueChanged ? reason.trim() : "",
    });

    if (error) {
      setStatus("error");
      setErrorMsg(error);
      return;
    }

    // Salvou: os uploads desta edição passam a pertencer à tarefa.
    descriptionSessionRef.current?.commit();
    setStatus("saved");
    startTransition(() => router.refresh());
    window.setTimeout(() => setStatus("idle"), 1500);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="ti-title" className={labelClass}>
          Título
        </label>
        <input
          id="ti-title"
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label className={labelClass}>
          Descrição <span className={hintClass}>(opcional)</span>
        </label>
        <TaskRichEditor
          userId={userId}
          companyId={companyId}
          initialContent={initial.description}
          initialAttachments={initial.descriptionAttachments}
          placeholder="Descreva a tarefa…"
          onChange={(html, isEmpty) => setDescription(isEmpty ? "" : html)}
          onAttachmentsChange={setDescriptionAttachments}
          onUploadingChange={setDescriptionUploading}
          sessionRef={descriptionSessionRef}
        />
      </div>

      <div>
        <label htmlFor="ti-instructions" className={labelClass}>
          Instruções <span className={hintClass}>(opcional)</span>
        </label>
        <textarea
          id="ti-instructions"
          rows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          className={inputClass}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={labelClass}>
            Prazo <span className={hintClass}>(opcional)</span>
          </label>
          <DateTimeField
            value={dueAtLocal}
            onChange={setDueAtLocal}
            ariaLabel="Prazo da tarefa"
          />
        </div>
        <div>
          <label htmlFor="ti-collaborator" className={labelClass}>
            Colaborador
          </label>
          <Combobox
            id="ti-collaborator"
            value={collaboratorId}
            onChange={setCollaboratorId}
            options={collaborators.map((p) => ({
              value: p.id,
              label: p.full_name || p.email,
            }))}
            ariaLabel="Colaborador"
            searchPlaceholder="Buscar colaborador…"
          />
        </div>
      </div>

      {dueChanged && (
        <div>
          <label htmlFor="ti-reason" className={labelClass}>
            Motivo da alteração de prazo{" "}
            <span className="text-red-600 dark:text-red-400" aria-hidden="true">
              *
            </span>
          </label>
          <textarea
            id="ti-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Por que o prazo mudou?"
            className={inputClass}
          />
        </div>
      )}

      {status === "error" && errorMsg && (
        <p className="text-sm text-red-600 dark:text-red-400">{errorMsg}</p>
      )}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={status === "saving" || descriptionUploading}
          title={
            descriptionUploading ? "Aguarde o envio dos anexos." : undefined
          }
          className={btnPrimary}
        >
          {status === "saving" ? "Salvando…" : "Salvar alterações"}
        </button>
        <span className="text-xs" aria-live="polite">
          {status === "saved" && <span className="text-risd">Salvo</span>}
        </span>
      </div>
    </form>
  );
}
