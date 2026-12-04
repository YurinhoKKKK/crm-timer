"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase-server";
import { timerRunningMessage } from "@/lib/timer-message";
import { looksLikeRichHtml, richTextIsEmpty } from "@/lib/html-text";
import { sanitizeNoteHtml, type NoteAttachmentMeta } from "@/lib/notes";
import { sanitizeTaskAttachmentInput } from "@/lib/task-files";

type UpdateTaskInstanceInput = {
  title: string;
  description: string;
  // Anexos da descrição rich text (bucket privado task-files).
  descriptionAttachments?: NoteAttachmentMeta[];
  instructions: string;
  dueAt: string | null; // ISO (UTC) ou null
  collaboratorId: string;
};

function normalize(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Edita os dados de uma task_instance (NÃO altera o status — esse continua a
// cargo do fluxo do timer). A RLS (ti_update_collaborator) garante que o
// consultor só consegue editar instâncias das empresas atribuídas a ele;
// como o company_id não muda, trocar o colaborador continua autorizado.
export async function updateTaskInstance(
  taskId: string,
  companyId: string,
  input: UpdateTaskInstanceInput
): Promise<{ error: string | null }> {
  const title = input.title.trim();
  if (!title) {
    return { error: "Informe o título da tarefa." };
  }
  if (!input.collaboratorId) {
    return { error: "Selecione o colaborador." };
  }

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sessão expirada. Faça login novamente." };
  }

  // Trava de timer (decisão 2): recusa a edição se a ocorrência tiver trecho
  // aberto (time_entries.ended_at is null). A validação é no banco; aqui só
  // traduz o nome para a mensagem.
  const { data: timerOwner } = await supabase.rpc("instance_timer_block", {
    p_task: taskId,
  });
  if (timerOwner) {
    return { error: timerRunningMessage(timerOwner as string) };
  }

  // Descrição: vazia vira null; HTML do editor é sanitizado ANTES de gravar
  // (mesmo DOMPurify das anotações); texto puro antigo segue como texto puro.
  const description = richTextIsEmpty(input.description)
    ? null
    : looksLikeRichHtml(input.description)
      ? await sanitizeNoteHtml(input.description)
      : normalize(input.description);

  const { error } = await supabase
    .from("task_instances")
    .update({
      title,
      description,
      description_attachments: sanitizeTaskAttachmentInput(
        input.descriptionAttachments,
        companyId
      ),
      instructions: normalize(input.instructions),
      due_at: input.dueAt,
      collaborator_id: input.collaboratorId,
    })
    .eq("id", taskId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/consultor/${companyId}`);
  revalidatePath(`/consultor/${companyId}/${taskId}`);
  return { error: null };
}
