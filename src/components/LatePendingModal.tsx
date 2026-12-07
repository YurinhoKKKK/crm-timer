"use client";

import { useState } from "react";
import LateJustifyForm from "@/components/LateJustifyForm";
import { formatDue } from "@/lib/format";
import { sinceLabel } from "@/lib/task-late";

export type LatePendingModalItem = {
  id: string;
  title: string;
  companyName: string;
  dueAtISO: string | null;
};

// Janela de cobrança ao ENTRAR no painel do colaborador (0190): lista as
// pendências com campo de motivo por tarefa. "Depois" adia (estado local —
// volta na próxima entrada no painel, quando o componente remonta). Não
// bloqueia o trabalho: dá para adiar sempre; a faixa fixa continua cobrando.
export default function LatePendingModal({
  items,
}: {
  items: LatePendingModalItem[];
}) {
  const [open, setOpen] = useState(items.length > 0);
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());

  if (!open) return null;
  const pending = items.filter((i) => !doneIds.has(i.id));
  if (pending.length === 0) return null;

  return (
    <div className="fixed inset-0 z-overlay flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-gunmetal/50 backdrop-blur-sm"
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Prazos vencidos sem justificativa"
        className="relative flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-pop"
      >
        <div className="border-b border-line p-5">
          <h2 className="text-base font-semibold text-fg">
            {pending.length === 1
              ? "1 prazo vencido sem justificativa"
              : `${pending.length} prazos vencidos sem justificativa`}
          </h2>
          <p className="mt-1 text-sm text-fg-muted">
            Escreva o motivo de cada atraso. O consultor acompanha as
            justificativas e decide o próximo passo. Isso não trava o seu
            trabalho.
          </p>
        </div>

        <ul className="flex-1 space-y-3 overflow-y-auto p-5">
          {pending.map((item) => (
            <li
              key={item.id}
              className="rounded-xl border border-line bg-surface-2/50 p-3"
            >
              <p className="font-medium text-fg">{item.title}</p>
              <p className="mt-0.5 text-xs text-fg-subtle">
                {item.companyName} · Prazo: {formatDue(item.dueAtISO)}
                {sinceLabel(item.dueAtISO) && (
                  <span className="font-medium text-red-600 dark:text-red-400">
                    {" "}
                    · vencido {sinceLabel(item.dueAtISO)}
                  </span>
                )}
              </p>
              <LateJustifyForm
                taskId={item.id}
                compact
                onDone={() =>
                  setDoneIds((prev) => new Set(prev).add(item.id))
                }
              />
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-end gap-2 border-t border-line p-4">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-fg-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            Depois
          </button>
        </div>
      </div>
    </div>
  );
}
