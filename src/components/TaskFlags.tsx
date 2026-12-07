import type { TaskStatus } from "@/lib/types";
import { taskIsLate } from "@/lib/status";
import { rescheduleBadgeLabel } from "@/lib/task-due";

// Etiquetas INTERNAS de uma tarefa (nunca no portal do cliente):
//   - "Atrasada": regra única (late_since / aberta vencida / concluída após o
//     prazo). Permanente.
//   - "Reagendada" / "Reagendada Nx": houve adiamento (a partir de 2 mostra o
//     número). Antecipação e mudança de regra não contam.
// Componente puro (sem hooks) — serve a listas servidor e cliente.
export default function TaskFlags({
  status,
  dueAt,
  finishedAt = null,
  lateSince = null,
  rescheduleCount = 0,
  nowMs,
  className = "",
}: {
  status: TaskStatus;
  dueAt: string | null;
  finishedAt?: string | null;
  lateSince?: string | null;
  rescheduleCount?: number;
  nowMs?: number;
  className?: string;
}) {
  const late = taskIsLate(status, dueAt, finishedAt, lateSince, nowMs);
  const reagendada = rescheduleBadgeLabel(rescheduleCount);
  if (!late && !reagendada) return null;

  return (
    <span className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}>
      {late && (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-300">
          Atrasada
        </span>
      )}
      {reagendada && (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
          {reagendada}
        </span>
      )}
    </span>
  );
}
