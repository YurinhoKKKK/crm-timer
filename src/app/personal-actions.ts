"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase-server";
import { sanitizeNoteHtml, type NoteAttachmentMeta } from "@/lib/notes";
import { looksLikeRichHtml, richTextIsEmpty } from "@/lib/html-text";
import { hydrateTaskHtmlForEdit, type TaskRichView } from "@/lib/task-content";
import { parseTaskAttachmentMeta } from "@/lib/task-files";
import {
  buildPersonalRichView,
  loadPersonalDonePage,
  sanitizePersonalAttachmentInput,
  type PersonalItemView,
  type PersonalTaskView,
} from "@/lib/personal";

// Server actions do espaço pessoal (0194). Toda escrita passa pelas RPCs
// (personal_task_* / personal_item_* / personal_subtask_create) — as regras
// de permissão vivem no banco (guarda por árvore na 0200: dono/criador da mãe
// mandam nas subtarefas; a mãe mantém dono conclui, criador cancela, admin
// tudo; time da empresa cria subtarefa).

export type PersonalInput = {
  kind: "tarefa" | "lembrete";
  ownerId: string;
  title: string;
  description: string;
  attachments: NoteAttachmentMeta[];
  companyId: string | null;
  priority: "baixa" | "media" | "alta";
  dueAtISO: string | null;
  remindAtISO: string | null;
  items?: string[];
  // Troca de responsável (SÓ subtarefa; a RPC recusa em tarefa raiz).
  newOwnerId?: string;
};

// Descrição vinda do editor → o que vai ao banco: HTML sanitizado (novo),
// texto puro (digitado sem formatação) ou null (vazio).
async function prepareDescription(raw: string): Promise<string | null> {
  if (richTextIsEmpty(raw)) return null;
  return looksLikeRichHtml(raw) ? await sanitizeNoteHtml(raw) : raw.trim();
}

export async function createPersonal(
  input: PersonalInput
): Promise<{ error: string | null; id?: string }> {
  const supabase = await createClient();
  const description = await prepareDescription(input.description);
  const metas = sanitizePersonalAttachmentInput(input.attachments, input.ownerId);
  const { data, error } = await supabase.rpc("personal_task_create", {
    p_kind: input.kind,
    p_owner: input.ownerId,
    p_title: input.title,
    p_description: description,
    p_attachments: metas,
    p_company: input.companyId,
    p_priority: input.priority,
    p_due: input.dueAtISO,
    p_remind: input.remindAtISO,
    p_items: input.items && input.items.length > 0 ? input.items : null,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null, id: data as string };
}

export async function updatePersonal(
  taskId: string,
  input: Omit<PersonalInput, "kind" | "items">
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const description = await prepareDescription(input.description);
  // Anexos já gravados continuam valendo mesmo fora da pasta do dono atual
  // (subtarefa que trocou de responsável guarda arquivos na pasta antiga).
  const { data: current } = await supabase
    .from("personal_tasks")
    .select("description_attachments")
    .eq("id", taskId)
    .maybeSingle();
  const keep = new Set(
    parseTaskAttachmentMeta(
      (current as { description_attachments: unknown } | null)
        ?.description_attachments
    ).map((a) => a.path)
  );
  const metas = sanitizePersonalAttachmentInput(
    input.attachments,
    input.ownerId,
    keep
  );
  const { error } = await supabase.rpc("personal_task_update", {
    p_task: taskId,
    p_title: input.title,
    p_description: description,
    p_attachments: metas,
    p_company: input.companyId,
    p_priority: input.priority,
    p_due: input.dueAtISO,
    p_remind: input.remindAtISO,
    p_owner: input.newOwnerId ?? null,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

// Concluir. withSubtasks = true (mãe): conclui também as subtarefas vivas,
// avisando cada responsável (fluxo do diálogo "Concluir todas").
export async function concludePersonal(
  taskId: string,
  withSubtasks = false
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_task_conclude", {
    p_task: taskId,
    p_with_subtasks: withSubtasks,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

// Status manual Aberta / Em andamento (0200). O automático (primeira
// subtarefa andando põe a mãe em andamento) é trigger no banco.
export async function setPersonalStatus(
  taskId: string,
  status: "aberta" | "em_andamento"
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_task_set_status", {
    p_task: taskId,
    p_status: status,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

export type SubtaskInput = {
  ownerId: string;
  title: string;
  dueAtISO: string | null;
  priority: "baixa" | "media" | "alta";
};

// Criação rápida de subtarefa (0200): herda a empresa da mãe; quem pode é o
// dono/criador da mãe, o admin e o time da empresa (regra na RPC).
export async function createPersonalSubtask(
  parentId: string,
  input: SubtaskInput
): Promise<{ error: string | null; id?: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("personal_subtask_create", {
    p_parent: parentId,
    p_owner: input.ownerId,
    p_title: input.title,
    p_due: input.dueAtISO,
    p_priority: input.priority,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null, id: data as string };
}

export async function cancelPersonal(
  taskId: string,
  reason: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_task_cancel", {
    p_task: taskId,
    p_reason: reason || null,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

// Ordem manual (0198): grava 1..N na ordem recebida. A RPC só toca itens que
// o usuário pode editar e que estão abertos; os demais são ignorados.
export async function reorderPersonalTasks(
  taskIds: string[]
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_task_reorder", {
    p_ids: taskIds,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

// Reabrir (0196/0202): volta concluída/cancelada para aberta. A permissão
// (dono reabre o que concluiu; criador o que cancelou; dono/criador da mãe
// nas subtarefas; admin tudo) vive na RPC. withSubtasks = true (mãe): reabre
// junto as subtarefas CANCELADAS, avisando os responsáveis (fluxo do diálogo
// "Reabrir todas").
export async function reopenPersonal(
  taskId: string,
  withSubtasks = false
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_task_reopen", {
    p_task: taskId,
    p_with_subtasks: withSubtasks,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

// "Ver mais" da seção Concluídas (0196): próxima página de fechadas do espaço
// de ownerId. offset = quantas já carregadas. A RLS limita o que volta.
export async function loadMorePersonalDone(
  ownerId: string,
  offset: number
): Promise<{ tasks: PersonalTaskView[]; hasMore: boolean; error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { tasks: [], hasMore: false, error: "Sessão expirada." };
  const { data: prof } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  const isAdmin = (prof as { role: string } | null)?.role === "admin";
  return loadPersonalDonePage(supabase, user.id, ownerId, isAdmin, offset);
}

export async function addPersonalItem(
  taskId: string,
  content: string
): Promise<{ error: string | null; id?: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("personal_item_add", {
    p_task: taskId,
    p_content: content,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null, id: data as string };
}

export async function updatePersonalItem(
  itemId: string,
  content: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_item_update", {
    p_item: itemId,
    p_content: content,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

export async function togglePersonalItem(
  itemId: string,
  done: boolean
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_item_toggle", {
    p_item: itemId,
    p_done: done,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

export async function reorderPersonalItems(
  taskId: string,
  itemIds: string[]
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_item_reorder", {
    p_task: taskId,
    p_items: itemIds,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

export async function deletePersonalItem(
  itemId: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("personal_item_delete", {
    p_item: itemId,
  });
  if (error) return { error: error.message };
  revalidatePath("/colaborador");
  revalidatePath("/pessoal");
  return { error: null };
}

export type PersonalDetail = {
  view: TaskRichView;
  // HTML pronto para EDITAR (imagens re-assinadas); null quando é texto puro.
  editHtml: string | null;
  attachmentsMeta: NoteAttachmentMeta[];
  items: PersonalItemView[];
};

// Detalhe de um item (descrição rica + anexos assinados + checklist fresca).
// A RLS de personal_tasks garante que só dono, criador e admin alcançam.
export async function getPersonalDetail(
  taskId: string
): Promise<{ error: string | null; detail?: PersonalDetail }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("personal_tasks")
    .select("id, description, description_attachments")
    .eq("id", taskId)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: "Item não encontrado." };

  const row = data as {
    description: string | null;
    description_attachments: unknown;
  };
  const [view, editHtml, itemsRes] = await Promise.all([
    buildPersonalRichView(supabase, row.description, row.description_attachments),
    hydrateTaskHtmlForEdit(supabase, row.description),
    supabase
      .from("personal_task_items")
      .select("id, position, content, done_at")
      .eq("task_id", taskId)
      .order("position", { ascending: true }),
  ]);
  const items: PersonalItemView[] = (
    (itemsRes.data as
      | { id: string; position: number; content: string; done_at: string | null }[]
      | null) ?? []
  ).map((i) => ({
    id: i.id,
    position: i.position,
    content: i.content,
    done: i.done_at !== null,
  }));
  // Metadados como estão no banco (já validados na gravação) — servem de
  // initialAttachments quando a pessoa edita a descrição.
  const metas = parseTaskAttachmentMeta(row.description_attachments);
  return {
    error: null,
    detail: {
      view,
      editHtml: looksLikeRichHtml(editHtml) ? editHtml : null,
      attachmentsMeta: metas,
      items,
    },
  };
}
