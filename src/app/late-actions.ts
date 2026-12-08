"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase-server";
import { timerRunningMessage } from "@/lib/timer-message";
import { loadLateCounts } from "@/lib/task-late";

// Server actions das justificativas de atraso (0190). As regras moram no
// banco (RPCs SECURITY DEFINER + gatilhos da 0191); aqui só validação de
// borda, tradução de mensagem e revalidação das telas afetadas.

// Faixa fixa do colaborador: nº de pendências do PRÓPRIO usuário. Chamada no
// mount (client); barata (uma RPC agregada).
export async function fetchMyLatePendingCount(): Promise<number> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return 0;
  const { counts } = await loadLateCounts(supabase, "mine");
  return counts.pendentes;
}

// Colaborador justifica uma pendência (RPC task_justify_late: só o
// responsável atual; missed_due_at = due_at atual carimbado no banco).
export async function justifyLateTask(
  taskId: string,
  reason: string
): Promise<{ error: string | null }> {
  if (!reason.trim()) {
    return { error: "Informe o motivo do atraso." };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const { error } = await supabase.rpc("task_justify_late", {
    p_task: taskId,
    p_reason: reason.trim(),
  });
  if (error) return { error: error.message };

  revalidatePath("/colaborador");
  revalidatePath("/colaborador/atrasos");
  revalidatePath("/atrasos-equipe");
  return { error: null };
}

// Reprograma o prazo pela janela da lista do time (0192): RPC task_reschedule
// (só admin/consultor da empresa; motivo obrigatório) — mesmo caminho que
// grava task_due_changes (gatilho da 0186) e resolve o episódio de atraso.
export async function rescheduleLateTask(
  taskId: string,
  newDueIso: string,
  reason: string
): Promise<{ error: string | null }> {
  if (!reason.trim()) {
    return { error: "Informe o motivo da alteração de prazo." };
  }
  if (!newDueIso) {
    return { error: "Informe o novo prazo." };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const { error } = await supabase.rpc("task_reschedule", {
    p_task: taskId,
    p_new_due: newDueIso,
    p_reason: reason.trim(),
  });
  if (error) return { error: error.message };

  revalidatePath("/atrasos-equipe");
  revalidatePath("/colaborador/atrasos");
  revalidatePath("/colaborador");
  return { error: null };
}

// Cancela UMA tarefa pela lista do time, via RPC task_cancel (0190): motivo
// OBRIGATÓRIO, só admin/consultor da empresa, recusa com timer aberto, e o
// motivo entra no evento tarefa_cancelada do histórico da empresa. Não
// existia fluxo de cancelamento por instância no front (cancelada só nascia
// da expiração automática 0135, intocada).
export async function cancelLateTask(
  taskId: string,
  reason: string
): Promise<{ error: string | null }> {
  if (!reason.trim()) {
    return { error: "Informe o motivo do cancelamento." };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  // Pré-checagem só pela mensagem amigável (com o nome de quem está com o
  // timer); a garantia real é da RPC.
  const { data: timerOwner } = await supabase.rpc("instance_timer_block", {
    p_task: taskId,
  });
  if (timerOwner) {
    return { error: timerRunningMessage(timerOwner as string) };
  }

  const { error } = await supabase.rpc("task_cancel", {
    p_task: taskId,
    p_reason: reason.trim(),
  });
  if (error) return { error: error.message };

  revalidatePath("/atrasos-equipe");
  revalidatePath("/admin");
  revalidatePath("/consultor");
  return { error: null };
}
