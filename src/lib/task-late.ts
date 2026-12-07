import type { createClient } from "@/lib/supabase-server";
import { resolvePeople } from "@/lib/creator";
import { avatarUrl } from "@/lib/avatar";
import type { TaskStatus } from "@/lib/types";

// Justificativas de atraso (migration 0190) — INTERNO, nunca no portal do
// cliente. A justificativa é POR PRAZO VENCIDO (task_id + missed_due_at), não
// por tarefa; tarefas padrão diárias nunca pedem justificativa (mas seguem
// contando como atraso). As 4 etapas dos contadores:
//   pendentes     — aberta + vencida + sem justificativa do prazo atual
//   aguardando    — justificada, ainda não vista pelo consultor
//   reprogramadas — atrasou (late_since), prazo novo ainda não venceu
//   concluidas    — finalizadas com atraso no mês corrente

type Client = Awaited<ReturnType<typeof createClient>>;

export type LateScope = "mine" | "team";
export type LateStage = "pendentes" | "aguardando" | "reprogramadas" | "concluidas";

export const LATE_STAGE_ORDER: LateStage[] = [
  "pendentes",
  "aguardando",
  "reprogramadas",
  "concluidas",
];

export const LATE_STAGE_META: Record<
  LateStage,
  { mineLabel: string; teamLabel: string; hint: string; dot: string; value: string }
> = {
  pendentes: {
    mineLabel: "Justificar agora",
    teamLabel: "Sem justificativa",
    hint: "Prazo vencido sem justificativa",
    dot: "bg-red-500",
    value: "text-red-600 dark:text-red-400",
  },
  aguardando: {
    mineLabel: "Aguardando o consultor",
    teamLabel: "Justificativas novas",
    hint: "Justificada, ainda não vista",
    dot: "bg-amber-500",
    value: "text-amber-600 dark:text-amber-400",
  },
  reprogramadas: {
    mineLabel: "Reprogramadas em andamento",
    teamLabel: "Reprogramadas em andamento",
    hint: "Atrasou, novo prazo ainda corre",
    dot: "bg-sky-500",
    value: "text-sky-600 dark:text-sky-400",
  },
  concluidas: {
    mineLabel: "Concluídas com atraso no mês",
    teamLabel: "Concluídas com atraso no mês",
    hint: "Finalizadas após o prazo no mês",
    dot: "bg-emerald-500",
    value: "text-emerald-600 dark:text-emerald-400",
  },
};

export function normalizeLateStage(value: string | undefined): LateStage {
  return (LATE_STAGE_ORDER as string[]).includes(value ?? "")
    ? (value as LateStage)
    : "pendentes";
}

export type LateCounts = Record<LateStage, number>;

type CountsRow = {
  pendentes: number;
  aguardando: number;
  reprogramadas: number;
  concluidas: number;
};

export async function loadLateCounts(
  supabase: Client,
  scope: LateScope,
  filters?: { collaboratorId?: string | null; companyId?: string | null }
): Promise<{ error: string | null; counts: LateCounts }> {
  const { data, error } = await supabase.rpc("late_counts", {
    p_scope: scope,
    p_collaborator: filters?.collaboratorId || null,
    p_company: filters?.companyId || null,
  });
  const row = (data as CountsRow[] | null)?.[0];
  return {
    error: error?.message ?? null,
    counts: {
      pendentes: Number(row?.pendentes ?? 0),
      aguardando: Number(row?.aguardando ?? 0),
      reprogramadas: Number(row?.reprogramadas ?? 0),
      concluidas: Number(row?.concluidas ?? 0),
    },
  };
}

export type LateJustificationInfo = {
  id: string;
  missedDueAtISO: string;
  reason: string;
  context: "pendente" | "ao_finalizar";
  byName: string;
  byAvatarUrl: string | null;
  atISO: string;
  seenByName: string | null;
  seenAtISO: string | null;
};

export type LateListItem = {
  id: string;
  title: string;
  status: TaskStatus;
  dueAtISO: string | null;
  lateSinceISO: string | null;
  finishedAtISO: string | null;
  companyId: string;
  companyName: string;
  collaboratorId: string | null;
  collaboratorName: string;
  collaboratorAvatarUrl: string | null;
  templateId: string | null;
  justification: LateJustificationInfo | null;
};

type ListRow = {
  id: string;
  title: string;
  status: TaskStatus;
  due_at: string | null;
  late_since: string | null;
  finished_at: string | null;
  company_id: string;
  company_name: string | null;
  collaborator_id: string | null;
  collaborator_name: string | null;
  collaborator_avatar_path: string | null;
  template_id: string | null;
  j_id: string | null;
  j_missed_due_at: string | null;
  j_reason: string | null;
  j_context: "pendente" | "ao_finalizar" | null;
  j_by: string | null;
  j_at: string | null;
  j_seen_by: string | null;
  j_seen_at: string | null;
};

// Teto de escala (Passo 18): busca CAP+1 para saber se há mais.
export const LATE_LIST_CAP = 300;

export async function loadLateList(
  supabase: Client,
  scope: LateScope,
  stage: LateStage,
  filters?: { collaboratorId?: string | null; companyId?: string | null }
): Promise<{ error: string | null; items: LateListItem[]; truncated: boolean }> {
  const { data, error } = await supabase.rpc("late_list", {
    p_scope: scope,
    p_stage: stage,
    p_collaborator: filters?.collaboratorId || null,
    p_company: filters?.companyId || null,
    p_limit: LATE_LIST_CAP + 1,
  });
  if (error) return { error: error.message, items: [], truncated: false };

  const allRows = (data as ListRow[]) ?? [];
  const truncated = allRows.length > LATE_LIST_CAP;
  const rows = truncated ? allRows.slice(0, LATE_LIST_CAP) : allRows;

  // Quem justificou / quem viu: nomes resolvidos em LOTE (display_profiles).
  const people = await resolvePeople(
    supabase,
    rows.flatMap((r) => [r.j_by, r.j_seen_by])
  );

  const items: LateListItem[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    dueAtISO: r.due_at,
    lateSinceISO: r.late_since,
    finishedAtISO: r.finished_at,
    companyId: r.company_id,
    companyName: r.company_name ?? "(empresa removida)",
    collaboratorId: r.collaborator_id,
    collaboratorName: r.collaborator_name ?? "(sem responsável)",
    collaboratorAvatarUrl: avatarUrl(r.collaborator_avatar_path),
    templateId: r.template_id,
    justification:
      r.j_id && r.j_missed_due_at && r.j_reason && r.j_context && r.j_at
        ? {
            id: r.j_id,
            missedDueAtISO: r.j_missed_due_at,
            reason: r.j_reason,
            context: r.j_context,
            byName: r.j_by
              ? people.get(r.j_by)?.name ?? "(usuário removido)"
              : "sistema",
            byAvatarUrl: r.j_by ? people.get(r.j_by)?.avatarUrl ?? null : null,
            atISO: r.j_at,
            seenByName: r.j_seen_by
              ? people.get(r.j_seen_by)?.name ?? "(usuário removido)"
              : null,
            seenAtISO: r.j_seen_at,
          }
        : null,
  }));

  return { error: null, items, truncated };
}

// --- Justificativas de UMA tarefa (detalhe / TaskDetailSheet) ---------------
export type TaskJustificationView = {
  id: string;
  missedDueAtISO: string;
  reason: string;
  context: "pendente" | "ao_finalizar";
  byName: string;
  byAvatarUrl: string | null;
  atISO: string;
  seenByName: string | null;
  seenAtISO: string | null;
};

export async function loadTaskJustifications(
  supabase: Client,
  taskId: string
): Promise<TaskJustificationView[]> {
  const { data } = await supabase
    .from("task_late_justifications")
    .select("id, missed_due_at, reason, context, justified_by, justified_at, seen_by, seen_at")
    .eq("task_id", taskId)
    .order("missed_due_at", { ascending: false });

  type Row = {
    id: string;
    missed_due_at: string;
    reason: string;
    context: "pendente" | "ao_finalizar";
    justified_by: string | null;
    justified_at: string;
    seen_by: string | null;
    seen_at: string | null;
  };
  const rows = (data as Row[] | null) ?? [];
  if (rows.length === 0) return [];

  const people = await resolvePeople(
    supabase,
    rows.flatMap((r) => [r.justified_by, r.seen_by])
  );

  return rows.map((r) => ({
    id: r.id,
    missedDueAtISO: r.missed_due_at,
    reason: r.reason,
    context: r.context,
    byName: r.justified_by
      ? people.get(r.justified_by)?.name ?? "(usuário removido)"
      : "sistema",
    byAvatarUrl: r.justified_by
      ? people.get(r.justified_by)?.avatarUrl ?? null
      : null,
    atISO: r.justified_at,
    seenByName: r.seen_by ? people.get(r.seen_by)?.name ?? "(usuário removido)" : null,
    seenAtISO: r.seen_at,
  }));
}

// "há 3 dias" / "há 5 horas" / "há 20 minutos" — quanto tempo o prazo venceu.
export function sinceLabel(iso: string | null, nowMs?: number): string {
  if (!iso) return "";
  const diffMs = (nowMs ?? Date.now()) - new Date(iso).getTime();
  if (diffMs <= 0) return "";
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 60) return `há ${Math.max(1, minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return `há ${days} dias`;
}
