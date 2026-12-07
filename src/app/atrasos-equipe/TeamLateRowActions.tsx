"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { btnSecondary, inputClass } from "@/lib/ui";
import { cancelLateTask, markJustificationSeen } from "@/app/late-actions";

// Ações de uma linha da lista do time: "Marcar como vista" (RPC), "Alterar
// prazo" (abre o fluxo atual, com motivo) e "Cancelar tarefa" (com
// confirmação; o banco limita a admin/consultor da empresa via RLS).
export default function TeamLateRowActions({
  taskId,
  justificationId,
  seen,
  editHref,
  taskOpen,
}: {
  taskId: string;
  justificationId: string | null;
  seen: boolean;
  // Rota de edição do cargo (consultor: editor da instância; admin: editor do
  // modelo). null = sem rota (ex.: admin sem template).
  editHref: string | null;
  taskOpen: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  async function markSeen() {
    if (!justificationId || busy) return;
    setBusy(true);
    setError(null);
    const res = await markJustificationSeen(justificationId);
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    startTransition(() => router.refresh());
  }

  async function cancelTask() {
    if (busy || !cancelReason.trim()) return;
    setBusy(true);
    setError(null);
    const res = await cancelLateTask(taskId, cancelReason);
    setBusy(false);
    setConfirming(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        {justificationId && !seen && (
          <button
            type="button"
            onClick={markSeen}
            disabled={busy}
            className="rounded-lg bg-risd px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-chrysler focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "Salvando…" : "Marcar como vista"}
          </button>
        )}
        {taskOpen && editHref && (
          <Link href={editHref} className={btnSecondary}>
            Alterar prazo
          </Link>
        )}
        {taskOpen && !confirming && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={busy}
            className="rounded-lg border border-red-300/60 bg-surface px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10"
          >
            Cancelar tarefa
          </button>
        )}
      </div>
      {confirming && (
        <div className="mt-2 rounded-lg border border-red-300/60 bg-red-50 p-2.5 text-xs dark:border-red-500/30 dark:bg-red-500/10">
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
              onClick={cancelTask}
              disabled={busy || !cancelReason.trim()}
              className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
            >
              {busy ? "Cancelando…" : "Confirmar cancelamento"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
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
