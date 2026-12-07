import type { createClient } from "@/lib/supabase-server";
import { resolvePeople } from "@/lib/creator";

// Histórico de prazos (migration 0186: task_due_changes) e etiqueta "Reagendada".
// INTERNO: nunca exposto no portal do cliente.

type Client = Awaited<ReturnType<typeof createClient>>;

// Etiqueta "Reagendada": aparece a partir de 1 adiamento; o número só a partir
// de 2 ("Reagendada 2x"). Vazio quando não houve adiamento que conte.
export function rescheduleBadgeLabel(count: number): string | null {
  if (count <= 0) return null;
  if (count === 1) return "Reagendada";
  return `Reagendada ${count}x`;
}

// Nº de ADIAMENTOS que contam para a etiqueta (new > old) por tarefa, numa ida
// só ao banco. Só 'usuario' e 'legado' contam; 'regra' (mudança de regra em
// lote) fica no histórico mas NÃO marca "Reagendada". Antecipação (new <= old)
// nunca conta. A RLS de task_due_changes escopa o que cada um lê.
export async function loadRescheduleCounts(
  supabase: Client,
  taskIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = Array.from(new Set(taskIds.filter(Boolean)));
  if (ids.length === 0) return out;
  const { data } = await supabase
    .from("task_due_changes")
    .select("task_id, old_due_at, new_due_at, source")
    .in("task_id", ids)
    .in("source", ["usuario", "legado"]);
  for (const r of (data as
    | { task_id: string; old_due_at: string | null; new_due_at: string | null; source: string }[]
    | null) ?? []) {
    if (
      r.new_due_at &&
      r.old_due_at &&
      new Date(r.new_due_at).getTime() > new Date(r.old_due_at).getTime()
    ) {
      out.set(r.task_id, (out.get(r.task_id) ?? 0) + 1);
    }
  }
  return out;
}

export type DueChangeView = {
  id: string;
  oldDueAtISO: string | null;
  newDueAtISO: string | null;
  changedByName: string;
  changedByAvatarUrl: string | null;
  changedAtISO: string;
  reason: string;
  source: "usuario" | "regra" | "legado";
};

// Histórico completo de prazos de UMA tarefa, mais recente primeiro, com os
// nomes já resolvidos. A RLS (tdc_select) devolve vazio para quem não alcança a
// tarefa.
export async function loadDueChangeHistory(
  supabase: Client,
  taskId: string
): Promise<DueChangeView[]> {
  const { data } = await supabase
    .from("task_due_changes")
    .select("id, old_due_at, new_due_at, changed_by, changed_at, reason, source")
    .eq("task_id", taskId)
    .order("changed_at", { ascending: false });

  type Row = {
    id: string;
    old_due_at: string | null;
    new_due_at: string | null;
    changed_by: string | null;
    changed_at: string;
    reason: string;
    source: "usuario" | "regra" | "legado";
  };
  const rows = (data as Row[] | null) ?? [];
  if (rows.length === 0) return [];

  const people = await resolvePeople(
    supabase,
    rows.map((r) => r.changed_by)
  );

  return rows.map((r) => ({
    id: r.id,
    oldDueAtISO: r.old_due_at,
    newDueAtISO: r.new_due_at,
    changedByName: r.changed_by
      ? people.get(r.changed_by)?.name ?? "(usuário removido)"
      : "sistema",
    changedByAvatarUrl: r.changed_by
      ? people.get(r.changed_by)?.avatarUrl ?? null
      : null,
    changedAtISO: r.changed_at,
    reason: r.reason,
    source: r.source,
  }));
}
