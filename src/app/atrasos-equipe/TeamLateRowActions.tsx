"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { inputClass, labelClass } from "@/lib/ui";
import { DateTimeField } from "@/components/DateField";
import { cancelLateTask, rescheduleLateTask } from "@/app/late-actions";

// Ações de uma linha da lista do time (0192): o consultor resolve uma
// pendência de DUAS formas, sempre com motivo escrito:
//   - "Alterar prazo": janela na própria lista (novo prazo + motivo), via
//     task_reschedule — mesmo caminho que grava task_due_changes;
//   - "Cancelar tarefa": confirmação com motivo, via task_cancel.
// Não existe "marcar como vista".

// Valor do DateTimeField (wall-clock local "AAAA-MM-DDTHH:mm") -> ISO UTC.
function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export default function TeamLateRowActions({
  taskId,
  taskOpen,
}: {
  taskId: string;
  taskOpen: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"idle" | "reschedule" | "cancel">("idle");
  const [newDueLocal, setNewDueLocal] = useState("");
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  if (!taskOpen) return null;

  function openMode(next: "reschedule" | "cancel") {
    setError(null);
    setMode(next);
  }

  async function doReschedule() {
    const iso = localInputToIso(newDueLocal);
    if (busy || !iso || !rescheduleReason.trim()) return;
    setBusy(true);
    setError(null);
    const res = await rescheduleLateTask(taskId, iso, rescheduleReason);
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setMode("idle");
    setNewDueLocal("");
    setRescheduleReason("");
    startTransition(() => router.refresh());
  }

  async function doCancel() {
    if (busy || !cancelReason.trim()) return;
    setBusy(true);
    setError(null);
    const res = await cancelLateTask(taskId, cancelReason);
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setMode("idle");
    setCancelReason("");
    startTransition(() => router.refresh());
  }

  return (
    <div className="mt-2">
      {mode === "idle" && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openMode("reschedule")}
            className="rounded-lg bg-risd px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-chrysler focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            Alterar prazo
          </button>
          <button
            type="button"
            onClick={() => openMode("cancel")}
            className="rounded-lg border border-red-300/60 bg-surface px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10"
          >
            Cancelar tarefa
          </button>
        </div>
      )}

      {mode === "reschedule" && (
        <div className="mt-1 rounded-lg border border-risd/40 bg-surface-2/40 p-3">
          <p className="text-xs font-semibold text-fg">Alterar prazo</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelClass}>
                Novo prazo <span className="text-red-500">*</span>
              </label>
              <DateTimeField
                value={newDueLocal}
                onChange={setNewDueLocal}
                ariaLabel="Novo prazo"
              />
            </div>
            <div>
              <label className={labelClass}>
                Motivo da alteração de prazo <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={rescheduleReason}
                onChange={(e) => setRescheduleReason(e.target.value)}
                placeholder="Por que o prazo mudou?"
                className={inputClass}
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={doReschedule}
              disabled={busy || !newDueLocal || !rescheduleReason.trim()}
              className="rounded-lg bg-risd px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-chrysler disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? "Salvando…" : "Salvar novo prazo"}
            </button>
            <button
              type="button"
              onClick={() => setMode("idle")}
              disabled={busy}
              className="rounded-lg px-3 py-1.5 text-xs text-fg-muted transition hover:text-fg"
            >
              Voltar
            </button>
          </div>
        </div>
      )}

      {mode === "cancel" && (
        <div className="mt-1 rounded-lg border border-red-300/60 bg-red-50 p-2.5 text-xs dark:border-red-500/30 dark:bg-red-500/10">
          <p className="text-red-700 dark:text-red-300">
            Cancelar esta tarefa? Ela sai das pendências e fica registrada como
            cancelada no histórico da empresa, com o motivo.
          </p>
          <input
            type="text"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Motivo do cancelamento (obrigatório)"
            aria-label="Motivo do cancelamento"
            className={`mt-2 ${inputClass}`}
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={doCancel}
              disabled={busy || !cancelReason.trim()}
              className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
            >
              {busy ? "Cancelando…" : "Confirmar cancelamento"}
            </button>
            <button
              type="button"
              onClick={() => setMode("idle")}
              disabled={busy}
              className="rounded-lg px-3 py-1 text-fg-muted transition hover:text-fg"
            >
              Voltar
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>
      )}
    </div>
  );
}
