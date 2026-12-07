"use client";

import { useMemo, useState } from "react";
import type { TaskStatus } from "@/lib/types";
import { STATUS_META } from "@/lib/status";
import { rescheduleBadgeLabel } from "@/lib/task-due";
import { formatDuration, formatDue } from "@/lib/format";
import { ShowMore, usePaged } from "@/components/ListControls";
import LabelChips from "@/components/LabelChips";
import TaskDetailLink from "@/components/TaskDetailLink";
import TaskGroupRow from "@/components/TaskGroupRow";
import {
  groupTasks,
  type GroupStats,
  type GroupedRow,
} from "@/lib/task-grouping";
import type { Label } from "@/lib/labels";

export type TaskItem = {
  id: string;
  title: string;
  status: TaskStatus;
  due_at: string | null;
  task_date: string;
  finished_at?: string | null;
  lateSince?: string | null;
  rescheduleCount?: number;
  templateId: string | null;
  total_seconds: number;
  created_at: string;
};

type SortKey = "antiga" | "recente" | "prazo";

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "antiga", label: "Mais antiga" },
  { value: "recente", label: "Mais recente" },
  { value: "prazo", label: "Próximas do prazo" },
];

// Tarefas do colaborador numa empresa, com AGRUPAMENTO por tarefa (template):
// as ocorrências diárias condensam numa linha expansível; as abertas mais
// recentes seguem soltas e destacadas (Atrasada/Vence em breve visíveis).
// Clicar numa tarefa abre o painel de detalhe unificado; de lá, a aberta tem
// o botão "Abrir tarefa (executar)" para o timer.
export default function TaskList({
  tasks,
  labels = [],
  groupStats,
  totalCount,
}: {
  tasks: TaskItem[];
  // Etiquetas da empresa — herdadas por todas as tarefas dela.
  labels?: Label[];
  // Contagens por template (banco) para os cabeçalhos dos grupos.
  groupStats?: GroupStats[];
  // Total real de tarefas na empresa (contagem exata do banco).
  totalCount?: number;
}) {
  const [sort, setSort] = useState<SortKey>("prazo");

  const now = Date.now();
  const SOON_MS = 24 * 60 * 60 * 1000;

  const rows = useMemo(() => {
    const { active, history } = groupTasks(tasks, groupStats, { nowMs: now });

    active.sort((a, b) => {
      if (sort === "antiga") return a.created_at.localeCompare(b.created_at);
      if (sort === "recente") return b.created_at.localeCompare(a.created_at);
      // prazo: due_at ascendente, sem prazo por último
      if (!a.due_at && !b.due_at) return 0;
      if (!a.due_at) return 1;
      if (!b.due_at) return -1;
      return a.due_at.localeCompare(b.due_at);
    });
    if (sort === "antiga") history.reverse();

    const out: GroupedRow<TaskItem>[] = [
      ...active.map((item) => ({ kind: "item" as const, item })),
      ...history,
    ];
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, groupStats, sort]);

  const { visible, hasMore, remaining, showMore } = usePaged(rows);

  if (tasks.length === 0) {
    return (
      <div className="rounded-2xl border border-line bg-surface p-12 text-center text-fg-subtle shadow-card">
        Nenhuma tarefa nesta empresa.
      </div>
    );
  }

  const count = totalCount ?? tasks.length;

  function renderTask(t: TaskItem) {
    const meta = STATUS_META[t.status];
    const open = t.status !== "finalizada" && t.status !== "cancelada";
    const dueMs = t.due_at ? new Date(t.due_at).getTime() : null;
    // Atraso permanente (0186): aberta com late_since também conta.
    const overdue = open && (!!t.lateSince || (dueMs !== null && dueMs < now));
    const dueSoon = open && !overdue && dueMs !== null && dueMs - now <= SOON_MS;
    const reagendada = rescheduleBadgeLabel(t.rescheduleCount ?? 0);

    return (
      <TaskDetailLink
        taskId={t.id}
        className="group block w-full rounded-xl border border-line bg-surface p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-medium text-fg group-hover:text-risd">
            {t.title}
          </span>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${meta.badge}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
            {meta.label}
          </span>
        </div>

        {labels.length > 0 && <LabelChips labels={labels} className="mt-2" />}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
          <span>Prazo: {formatDue(t.due_at)}</span>
          <span>
            Tempo:{" "}
            <span className="font-mono tabular-nums">
              {formatDuration(t.total_seconds)}
            </span>
          </span>
          {overdue && (
            <span className="font-medium text-red-600 dark:text-red-400">
              Atrasada
            </span>
          )}
          {reagendada && (
            <span className="font-medium text-amber-600 dark:text-amber-400">
              {reagendada}
            </span>
          )}
          {dueSoon && (
            <span className="font-medium text-amber-600 dark:text-amber-400">
              Vence em breve
            </span>
          )}
        </div>
      </TaskDetailLink>
    );
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-fg-muted">
          {count} tarefa{count === 1 ? "" : "s"}
        </h2>
        <label className="flex items-center gap-2 text-sm text-fg-muted">
          Ordenar:
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm text-fg shadow-sm transition focus:border-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <ul className="space-y-3">
        {visible.map((row) =>
          row.kind === "item" ? (
            <li key={row.item.id}>{renderTask(row.item)}</li>
          ) : (
            <li key={`g-${row.group.templateId}`}>
              <TaskGroupRow group={row.group} />
            </li>
          )
        )}
      </ul>

      {hasMore && <ShowMore remaining={remaining} onClick={showMore} />}
    </div>
  );
}
