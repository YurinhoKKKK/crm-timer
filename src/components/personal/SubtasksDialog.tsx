"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { btnPrimary, btnSecondary } from "@/lib/ui";

// Diálogo das ações da MÃE que mexem nas subtarefas:
//   concluir — "Concluir também as N subtarefas abertas?" (as vivas vão
//     junto, avisando os responsáveis) ou só a principal;
//   reabrir — "Reabrir também as N subtarefas canceladas junto com ela?"
//     (as canceladas voltam, avisando os responsáveis) ou só a principal.
// Portal no body com z-lightbox: precisa ficar ACIMA do painel de detalhes
// (z-sheet), de onde a ação costuma partir. Esc fecha SÓ o diálogo
// (captura + stopPropagation, como os popovers, para o painel não fechar
// junto).
export default function SubtasksDialog({
  open,
  mode,
  count,
  onAll,
  onOnlyMain,
  onClose,
}: {
  open: boolean;
  mode: "concluir" | "reabrir";
  count: number;
  onAll: () => void;
  onOnlyMain: () => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    panelRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const title =
    mode === "concluir"
      ? count === 1
        ? "Concluir também a subtarefa aberta?"
        : `Concluir também as ${count} subtarefas abertas?`
      : count === 1
        ? "Reabrir também a subtarefa cancelada junto com ela?"
        : `Reabrir também as ${count} subtarefas canceladas junto com ela?`;
  const body =
    mode === "concluir"
      ? '"Concluir todas" fecha tudo e avisa os responsáveis. "Só a tarefa principal" deixa cada subtarefa aberta na lista do seu responsável.'
      : '"Reabrir todas" reabre as subtarefas canceladas e avisa os responsáveis. "Só a tarefa principal" deixa as subtarefas como estão.';
  const allLabel = mode === "concluir" ? "Concluir todas" : "Reabrir todas";

  return createPortal(
    <div
      className="fixed inset-0 z-lightbox flex items-center justify-center p-4"
      data-pessoal-overlay=""
    >
      <div
        className="absolute inset-0 bg-gunmetal/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="subtasks-dialog-title"
        className="relative w-full max-w-md animate-fade-in rounded-2xl border border-line bg-surface p-5 shadow-pop outline-none motion-reduce:animate-none sm:p-6"
      >
        <h2 id="subtasks-dialog-title" className="text-base font-semibold text-fg">
          {title}
        </h2>
        <p className="mt-1.5 text-sm text-fg-muted">{body}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            Voltar
          </button>
          <button type="button" className={btnSecondary} onClick={onOnlyMain}>
            Só a tarefa principal
          </button>
          <button type="button" className={btnPrimary} onClick={onAll}>
            {allLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
