"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase-server";
import type { TaskKind } from "@/lib/types";
import {
  applyCompanyStandards,
  applyStandardCompanies,
  type CompanyStandardAssignment,
  type StandardCompanyAssignment,
} from "@/lib/standard-link";

// Revalida todas as telas afetadas por uma mudança de vínculo empresa↔padrão.
function revalidateLinkPaths(companyId?: string) {
  revalidatePath("/admin");
  revalidatePath("/admin/tarefas");
  revalidatePath("/admin/instancias");
  revalidatePath("/admin/empresas");
  revalidatePath("/consultor");
  if (companyId) {
    revalidatePath(`/admin/empresas/${companyId}`);
    revalidatePath(`/consultor/${companyId}`);
  }
}

// ---------------------------------------------------------------------------
// Passo 15 — Tarefas padrão (catálogo reutilizável)
// ---------------------------------------------------------------------------
// Duas famílias de ação:
//  1. CRUD do catálogo (standard_tasks) — só admin (a RLS st_admin_all reforça).
//  2. Atribuição a uma empresa — admin e consultor (a RLS de task_templates
//     reforça o escopo). Ao atribuir nasce um task_template ligado à padrão.
// ---------------------------------------------------------------------------

function normalize(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// ---------------------------------------------------------------------------
// 1. Catálogo (admin)
// ---------------------------------------------------------------------------

export type StandardTaskInput = {
  title: string;
  description: string;
  instructions: string;
  kind: TaskKind;
  dueTime: string; // HH:MM (opcional)
  weekdays: number[]; // 0-6 (só "diaria")
  active?: boolean; // aplicado na edição
  // Motivo da mudança de prazo (0186): cobrado só quando o horário muda e há
  // ocorrências abertas. Mudança de regra: source 'regra', não conta Reagendada.
  reason?: string;
};

type StandardFields = {
  title: string;
  description: string | null;
  instructions: string | null;
  kind: TaskKind;
  due_time: string | null;
  weekdays: number[];
};

function validateStandardInput(
  input: StandardTaskInput
): { error: string } | { fields: StandardFields } {
  const title = input.title.trim();
  if (!title) return { error: "Informe o título da tarefa padrão." };
  if (input.kind !== "unica" && input.kind !== "diaria") {
    return { error: "Tipo de tarefa inválido." };
  }

  const weekdays = Array.from(new Set(input.weekdays)).sort((a, b) => a - b);
  if (input.kind === "diaria" && weekdays.length === 0) {
    return { error: "Selecione ao menos um dia da semana." };
  }
  if (weekdays.some((d) => d < 0 || d > 6)) {
    return { error: "Dia da semana inválido." };
  }

  return {
    fields: {
      title,
      description: normalize(input.description),
      instructions: normalize(input.instructions),
      kind: input.kind,
      due_time: normalize(input.dueTime),
      weekdays: input.kind === "diaria" ? weekdays : [],
    },
  };
}

export async function createStandardTask(
  input: StandardTaskInput,
  // Direção 1 — já atribuir a padrão recém-criada às empresas escolhidas.
  companyAssignments: StandardCompanyAssignment[] = []
): Promise<{ error: string | null; id?: string }> {
  const result = validateStandardInput(input);
  if ("error" in result) return { error: result.error };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const { data, error } = await supabase
    .from("standard_tasks")
    .insert({ ...result.fields, created_by: user.id })
    .select("id")
    .single();

  if (error || !data) {
    return { error: error?.message ?? "Não foi possível criar a tarefa padrão." };
  }

  if (companyAssignments.length > 0) {
    const linkErr = await applyStandardCompanies(
      supabase,
      user.id,
      data.id,
      companyAssignments
    );
    if (linkErr) {
      return {
        error: `Padrão criada, mas falhou ao atribuir às empresas: ${linkErr}`,
        id: data.id,
      };
    }
    revalidateLinkPaths();
  }

  revalidatePath("/admin/tarefas");
  return { error: null, id: data.id };
}

// Direção 1 — sincroniza em quais empresas uma tarefa padrão está atribuída
// (usado na edição da padrão). Reusa o mesmo núcleo do vínculo vivo.
export async function setStandardTaskCompanies(
  standardId: string,
  assignments: StandardCompanyAssignment[]
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const linkErr = await applyStandardCompanies(
    supabase,
    user.id,
    standardId,
    assignments
  );
  if (linkErr) return { error: linkErr };

  revalidateLinkPaths();
  return { error: null };
}

// Atualiza a padrão e propaga (sync_standard_task) para os templates ligados e
// suas instâncias ainda a_fazer, em todas as empresas. Finalizadas ficam
// congeladas (garantido pela função no banco).
export async function updateStandardTask(
  standardId: string,
  input: StandardTaskInput
): Promise<{ error: string | null }> {
  const result = validateStandardInput(input);
  if ("error" in result) return { error: result.error };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const { error } = await supabase
    .from("standard_tasks")
    .update({ ...result.fields, active: input.active ?? true })
    .eq("id", standardId);

  if (error) return { error: error.message };

  // Propaga com o motivo (0186): tarefa padrão é mudança de regra (source
  // 'regra'); o gatilho só cobra o motivo se o prazo das ocorrências mudar.
  const { error: syncError } = await supabase.rpc("sync_standard_task", {
    p_standard: standardId,
    p_reason: input.reason ?? "",
  });
  if (syncError) {
    return { error: syncError.message };
  }

  revalidatePath("/admin/tarefas");
  revalidatePath("/admin");
  revalidatePath("/admin/instancias");
  return { error: null };
}

// Exclui a padrão do catálogo. O FK standard_task_id é ON DELETE SET NULL:
// as tarefas já atribuídas/executadas nas empresas permanecem intactas (só
// perdem o vínculo vivo — não recebem mais atualizações da padrão).
export async function deleteStandardTask(
  standardId: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const { error } = await supabase
    .from("standard_tasks")
    .delete()
    .eq("id", standardId);

  if (error) return { error: error.message };

  revalidatePath("/admin/tarefas");
  return { error: null };
}

// Ativa/desativa VÁRIOS moldes do catálogo de uma vez (reestruturação de
// tarefas). NÃO altera nenhuma tarefa que já usa o molde: só liga/desliga a
// disponibilidade dele para ESCOLHER (o molde inativo some dos seletores de criar
// tarefa/cadastro da empresa; ver applyCompanyStandards, que "blinda" os vínculos
// de molde inativo). Sem sync_standard_task de propósito — desativar um molde não
// deve propagar nada às tarefas existentes. RLS st_admin_all autoriza (só admin).
// Devolve quantos moldes foram afetados para a confirmação/feedback.
export async function setStandardTasksActive(
  standardIds: string[],
  active: boolean
): Promise<{ error: string | null; count: number }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sessão expirada. Faça login novamente.", count: 0 };
  }

  const ids = Array.from(new Set(standardIds.filter(Boolean)));
  if (ids.length === 0) return { error: null, count: 0 };

  const { data, error } = await supabase
    .from("standard_tasks")
    .update({ active })
    .in("id", ids)
    .select("id");

  if (error) return { error: error.message, count: 0 };

  // Some/aparece nos seletores de molde (central da empresa e cadastro).
  revalidateLinkPaths();
  return { error: null, count: (data as { id: string }[] | null)?.length ?? 0 };
}

// Propaga a situação (ativo/inativo) de UM molde para as tarefas que nasceram
// dele nas empresas. É a segunda ação, distinta de desativar o molde no catálogo:
// aqui as PRÓPRIAS tarefas param (ou voltam) de ocorrer.
//
// Feita SEMPRE por critério (standard_task_id), num único UPDATE — o navegador
// nunca manda lista de ids. NADA é apagado: só liga/desliga a geração futura
// (o cron e os gatilhos de "ocorrência de hoje" filtram active=true); instâncias,
// horas e relatos já existentes ficam intactos.
//
// `active_source='catalog'` marca a ORIGEM desta mudança — é o que permite, na
// reativação, distinguir os desativados pela propagação dos desativados
// INDIVIDUALMENTE (que devem ser preservados). O gatilho 0078 lê essa origem e
// registra o evento próprio (desativada/reativada pelo catálogo) no histórico de
// cada empresa afetada. Devolve QUANTAS tarefas foram de fato alteradas, vindo do
// resultado da operação. A RLS tt_update autoriza (is_admin() ⇒ todas).
//
// Ao REATIVAR, `onlyCatalog=true` reativa apenas as que a propagação desativou
// (active_source='catalog'), preservando as desativadas individualmente.
export async function propagateStandardActive(
  standardId: string,
  active: boolean,
  onlyCatalog = false
): Promise<{ error: string | null; count: number }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sessão expirada. Faça login novamente.", count: 0 };
  }
  if (!standardId) return { error: null, count: 0 };

  // Só as tarefas no estado OPOSTO ao alvo (desativar ⇒ as ativas; reativar ⇒ as
  // inativas). Assim o count reflete exatamente o que mudou.
  let query = supabase
    .from("task_templates")
    .update({ active, active_source: "catalog" })
    .eq("standard_task_id", standardId)
    .eq("active", !active);

  // Ao reativar, opcionalmente restringe às desativadas pela propagação.
  if (active && onlyCatalog) {
    query = query.eq("active_source", "catalog");
  }

  const { data, error } = await query.select("id");
  if (error) return { error: error.message, count: 0 };

  revalidateLinkPaths();
  revalidatePath("/admin/instancias");
  return { error: null, count: (data as { id: string }[] | null)?.length ?? 0 };
}

// Exclui VÁRIOS moldes do catálogo de uma vez. O FK standard_task_id é ON DELETE
// SET NULL: as tarefas, instâncias, horas e relatos das empresas que usavam os
// moldes PERMANECEM intactos — só perdem o vínculo vivo (deixam de receber
// atualizações do molde). RLS st_admin_all autoriza (só admin). Devolve quantos
// moldes saíram do catálogo.
export async function deleteStandardTasks(
  standardIds: string[]
): Promise<{ error: string | null; count: number }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sessão expirada. Faça login novamente.", count: 0 };
  }

  const ids = Array.from(new Set(standardIds.filter(Boolean)));
  if (ids.length === 0) return { error: null, count: 0 };

  const { data, error } = await supabase
    .from("standard_tasks")
    .delete()
    .in("id", ids)
    .select("id");

  if (error) return { error: error.message, count: 0 };

  revalidateLinkPaths();
  return { error: null, count: (data as { id: string }[] | null)?.length ?? 0 };
}

// ---------------------------------------------------------------------------
// 2. Atribuição a uma empresa (admin + consultor)
// ---------------------------------------------------------------------------

export type StandardAssignment = CompanyStandardAssignment;

// Direção 2 — sincroniza quais tarefas padrão a empresa usa. Toda a lógica
// (criar vínculo, trocar responsável, desativar quem saiu — respeitando o
// vínculo vivo e a regra de aparição no dia) mora no núcleo compartilhado.
// A RLS de task_templates garante que consultor só mexe nas empresas dele.
export async function setCompanyStandardTasks(
  companyId: string,
  assignments: StandardAssignment[]
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const linkErr = await applyCompanyStandards(
    supabase,
    user.id,
    companyId,
    assignments
  );
  if (linkErr) return { error: linkErr };

  revalidateLinkPaths(companyId);
  return { error: null };
}
