import type { PersonalPriority } from "@/lib/personal";
import {
  PRIORITY_DOT,
  SECTION_TITLE,
  compareManualOrder,
  dropToTodayIso,
  isLive,
  nextMonday9,
  sectionOfTask,
  type RowTask,
} from "@/lib/personal-format";

// Helpers PUROS do Kanban do espaço pessoal: montagem das colunas por
// agrupamento e a regra do que acontece ao soltar um cartão em outra coluna.
// Os baldes de Prazo são EXATAMENTE os da lista (sectionOfTask), para as
// contagens baterem entre as visões.

export type KanbanGroupBy = "status" | "prazo" | "prioridade" | "responsavel";

export const KANBAN_GROUPS: { key: KanbanGroupBy; label: string }[] = [
  { key: "status", label: "Status" },
  { key: "prazo", label: "Prazo" },
  { key: "prioridade", label: "Prioridade" },
  { key: "responsavel", label: "Responsável" },
];

export type KanbanColumnDef = {
  key: string;
  title: string;
  // Bolinha de cor do cabeçalho (coluna de responsável usa avatar).
  dot: string;
  // Cartões vivos, na ordem manual; finalizados exibidos depois, apagados.
  live: RowTask[];
  closed: RowTask[];
  // "+" do cabeçalho (cria já com o valor da coluna).
  canCreate: boolean;
  // Coluna de responsável: a pessoa dela.
  person?: { id: string; name: string | null; avatarUrl: string | null };
  // Concluída (agrupando por status): recolhível, vem fechada por padrão.
  collapsible?: boolean;
};

// Em qual coluna do agrupamento atual a tarefa cai.
export function kanbanColumnOf(
  t: RowTask,
  groupBy: KanbanGroupBy,
  nowMs: number
): string {
  switch (groupBy) {
    case "status":
      return t.status;
    case "prazo":
      return sectionOfTask(t, nowMs);
    case "prioridade":
      return t.priority;
    case "responsavel":
      return t.ownerId;
  }
}

const STATUS_DOT: Record<string, string> = {
  aberta: "bg-line-strong",
  em_andamento: "bg-sky-500",
  concluida: "bg-emerald-500",
  cancelada: "bg-fg-subtle",
};

const PRAZO_DOT: Record<string, string> = {
  atrasadas: "bg-red-500",
  hoje: "bg-amber-400",
  proximas: "bg-risd",
  semdata: "bg-line-strong",
  lembretes: "bg-violet-500",
};

// Monta as colunas do quadro. open/done já vêm no recorte da tela (filtro de
// pessoa + busca); done só entra fora do agrupamento por status quando
// "Mostrar finalizadas" está ligado (por status a coluna Concluída existe
// sempre e Cancelada é que depende do visto).
export function buildKanbanColumns(
  groupBy: KanbanGroupBy,
  open: RowTask[],
  done: RowTask[],
  showDone: boolean,
  nowMs: number
): KanbanColumnDef[] {
  const liveSorted = open.slice().sort(compareManualOrder);

  if (groupBy === "status") {
    const col = (key: string, title: string, canCreate: boolean): KanbanColumnDef => ({
      key,
      title,
      dot: STATUS_DOT[key],
      live: liveSorted.filter((t) => t.status === key),
      closed: done.filter((t) => t.status === key),
      canCreate,
    });
    const cols = [
      col("aberta", "Aberta", true),
      col("em_andamento", "Em andamento", true),
      { ...col("concluida", "Concluída", false), collapsible: true },
    ];
    if (showDone) cols.push(col("cancelada", "Cancelada", false));
    return cols;
  }

  const doneShown = showDone ? done : [];

  if (groupBy === "prazo") {
    const keys = ["atrasadas", "hoje", "proximas", "semdata", "lembretes"] as const;
    const hasLembrete =
      liveSorted.some((t) => t.kind === "lembrete") ||
      doneShown.some((t) => t.kind === "lembrete");
    return keys
      .filter((k) => k !== "lembretes" || hasLembrete)
      .map((k) => ({
        key: k,
        title: SECTION_TITLE[k],
        dot: PRAZO_DOT[k],
        live: liveSorted.filter((t) => sectionOfTask(t, nowMs) === k),
        closed: doneShown.filter((t) => sectionOfTask(t, nowMs) === k),
        canCreate: k === "hoje" || k === "proximas" || k === "semdata",
      }));
  }

  if (groupBy === "prioridade") {
    const keys: PersonalPriority[] = ["alta", "media", "baixa"];
    const label: Record<PersonalPriority, string> = {
      alta: "Alta",
      media: "Média",
      baixa: "Baixa",
    };
    return keys.map((k) => ({
      key: k,
      title: label[k],
      dot: PRIORITY_DOT[k],
      live: liveSorted.filter((t) => t.priority === k),
      closed: doneShown.filter((t) => t.priority === k),
      canCreate: true,
    }));
  }

  // responsavel: uma coluna por pessoa que tem cartão no recorte atual.
  const byOwner = new Map<
    string,
    { person: NonNullable<KanbanColumnDef["person"]>; live: RowTask[]; closed: RowTask[] }
  >();
  const ensure = (t: RowTask) => {
    let e = byOwner.get(t.ownerId);
    if (!e) {
      e = {
        person: { id: t.ownerId, name: t.ownerName, avatarUrl: t.ownerAvatarUrl },
        live: [],
        closed: [],
      };
      byOwner.set(t.ownerId, e);
    }
    if (!e.person.avatarUrl && t.ownerAvatarUrl)
      e.person.avatarUrl = t.ownerAvatarUrl;
    return e;
  };
  for (const t of liveSorted) ensure(t).live.push(t);
  for (const t of doneShown) ensure(t).closed.push(t);
  return Array.from(byOwner.values())
    .sort((a, b) =>
      (a.person.name ?? "").localeCompare(b.person.name ?? "", "pt-BR")
    )
    .map((e) => ({
      key: e.person.id,
      title: e.person.name ?? "Sem nome",
      dot: "bg-line-strong",
      live: e.live,
      closed: e.closed,
      canCreate: true,
      person: e.person,
    }));
}

// O que soltar um cartão em OUTRA coluna significa. null = nada a fazer.
export type KanbanDropAction =
  | { type: "status"; status: "aberta" | "em_andamento" }
  | { type: "concluir" }
  | { type: "reabrir" }
  | { type: "due"; iso: string | null }
  | { type: "priority"; priority: PersonalPriority }
  | { type: "owner"; ownerId: string }
  | { type: "refuse"; reason: string };

export function kanbanDropAction(
  task: RowTask,
  groupBy: KanbanGroupBy,
  toKey: string,
  nowMs: number
): KanbanDropAction | null {
  const fromKey = kanbanColumnOf(task, groupBy, nowMs);
  if (fromKey === toKey) return null;

  if (groupBy === "status") {
    if (task.status === "cancelada")
      return { type: "refuse", reason: "Canceladas voltam pelo menu." };
    if (toKey === "cancelada")
      return { type: "refuse", reason: "Cancelar é pelo menu, com um motivo." };
    if (toKey === "concluida") {
      if (!isLive(task.status)) return null;
      return { type: "concluir" };
    }
    if (toKey === "em_andamento") {
      if (task.kind === "lembrete")
        return { type: "refuse", reason: "Lembrete não tem andamento." };
      if (task.status === "concluida")
        return { type: "refuse", reason: "Solte em Aberta para reabrir." };
      return { type: "status", status: "em_andamento" };
    }
    if (toKey === "aberta") {
      if (task.status === "concluida") return { type: "reabrir" };
      return { type: "status", status: "aberta" };
    }
    return null;
  }

  if (groupBy === "prazo") {
    if (task.kind === "lembrete")
      return {
        type: "refuse",
        reason: "O horário do lembrete muda pelo cartão.",
      };
    if (toKey === "lembretes")
      return { type: "refuse", reason: "Só lembretes ficam aqui." };
    if (toKey === "atrasadas")
      return { type: "refuse", reason: "Atrasadas não recebe cartão." };
    if (toKey === "hoje") return { type: "due", iso: dropToTodayIso(nowMs) };
    if (toKey === "proximas") return { type: "due", iso: nextMonday9(nowMs) };
    if (toKey === "semdata") return { type: "due", iso: null };
    return null;
  }

  if (groupBy === "prioridade") {
    if (task.kind === "lembrete")
      return { type: "refuse", reason: "Lembrete não tem prioridade." };
    return { type: "priority", priority: toKey as PersonalPriority };
  }

  // responsavel
  if (!task.parentId)
    return { type: "refuse", reason: "Só subtarefas mudam de responsável" };
  return { type: "owner", ownerId: toKey };
}
