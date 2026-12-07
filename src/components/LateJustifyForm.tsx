"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { justifyLateTask } from "@/app/late-actions";
import { inputClass } from "@/lib/ui";

// Campo de motivo + botão "Justificar" de UMA pendência. Usado na janela do
// painel e na lista "Justificar agora". A regra mora no banco (RPC
// task_justify_late): só o responsável atual, e o prazo vencido é carimbado
// lá — aqui só coleta o texto.
export default function LateJustifyForm({
  taskId,
  onDone,
  compact = false,
}: {
  taskId: string;
  // Chamado após gravar (remover a linha da lista / fechar quando zerar).
  onDone?: () => void;
  compact?: boolean;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError(null);
    const res = await justifyLateTask(taskId, reason);
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setReason("");
    onDone?.();
    router.refresh();
  }

  return (
    <form onSubmit={submit} className={compact ? "mt-2" : "mt-3"}>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Motivo do atraso (ex.: aguardando retorno do cliente)"
          aria-label="Motivo do atraso"
          className={inputClass}
        />
        <button
          type="submit"
          disabled={busy || !reason.trim()}
          className="shrink-0 rounded-lg bg-risd px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-chrysler focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? "Enviando…" : "Justificar"}
        </button>
      </div>
      {error && (
        <p className="mt-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>
      )}
    </form>
  );
}
