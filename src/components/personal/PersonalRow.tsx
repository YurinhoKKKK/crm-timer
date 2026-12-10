"use client";

import { useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlarmClock, Check, GripVertical, Paperclip, XCircle } from "lucide-react";
import Avatar from "@/components/Avatar";
import {
  PRIORITY_LABEL,
  PRIORITY_STRIPE,
  relativeDue,
  type RowTask,
} from "@/lib/personal-format";
import { useReducedMotion } from "@/components/personal/hooks";

// Linha compacta da lista: círculo de concluir, título, e à direita só o que
// existir (prazo relativo, progresso da checklist, anexos, empresa, autor).
// Prioridade é um filete de cor na lateral. Arrasto pela alça à esquerda.

export default function PersonalRow({
  task,
  nowMs,
  viewerId,
  viewerIsAdmin,
  spaceOwnerId,
  sortable,
  selected,
  onOpen,
  onConclude,
  onReopen,
}: {
  task: RowTask;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  // Dono do ESPAÇO exibido: "para Fulano" só aparece na lista "criadas por mim
  // para outros" (item cujo dono não é o dono do espaço).
  spaceOwnerId: string;
  sortable: boolean;
  selected: boolean;
  onOpen: () => void;
  onConclude: () => void;
  onReopen: () => void;
}) {
  const reduced = useReducedMotion();
  const [leaving, setLeaving] = useState(false);

  const isOwner = task.ownerId === viewerId;
  const isCreator = task.creatorId === viewerId;
  const openTask = task.status === "aberta";
  const canConclude = openTask && (isOwner || viewerIsAdmin);
  const canReopen =
    viewerIsAdmin ||
    (task.status === "concluida" && isOwner) ||
    (task.status === "cancelada" && isCreator);

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id, disabled: !sortable });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: reduced ? undefined : transition,
  };

  const whenISO = task.kind === "lembrete" ? task.remindAtISO : task.dueAtISO;
  const due = whenISO ? relativeDue(whenISO, nowMs) : null;
  const items = task.items.length;
  const done = task.doneCount;
  const struck = task.status !== "aberta" || leaving;

  function concludeNow() {
    if (!canConclude || leaving) return;
    if (reduced) {
      onConclude();
      return;
    }
    setLeaving(true);
    window.setTimeout(() => {
      setLeaving(false);
      onConclude();
    }, 190);
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group relative flex items-center gap-2.5 rounded-xl py-2 pl-2 pr-3 outline-none transition-colors motion-reduce:transition-none ${
        isDragging
          ? "z-10 bg-surface shadow-pop"
          : selected
            ? "bg-surface-2/80"
            : "hover:bg-surface-2/60"
      } ${leaving ? "opacity-40" : ""} focus-visible:ring-2 focus-visible:ring-risd`}
      role="button"
      tabIndex={0}
      aria-label={`Abrir ${task.title}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      {/* filete de prioridade (só tarefas abertas; concluída fica neutra) */}
      {task.kind === "tarefa" && openTask && task.priority !== "baixa" && (
        <span
          aria-label={PRIORITY_LABEL[task.priority]}
          title={PRIORITY_LABEL[task.priority]}
          className={`absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full ${PRIORITY_STRIPE[task.priority]}`}
        />
      )}

      {/* alça de arrasto (hover/foco no desktop; sempre discreta no toque) */}
      {sortable ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Arrastar ${task.title}`}
          title="Arrastar para reordenar"
          onClick={(e) => e.stopPropagation()}
          className="-ml-1 flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-fg-subtle opacity-40 transition hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd active:cursor-grabbing sm:opacity-0 sm:group-hover:opacity-100"
        >
          <GripVertical size={14} aria-hidden />
        </button>
      ) : (
        <span className="-ml-1 w-4 shrink-0" aria-hidden />
      )}

      {/* círculo de concluir / reabrir (lembrete aberto usa o despertador) */}
      {task.kind === "lembrete" && openTask ? (
        <button
          type="button"
          disabled={!canConclude}
          aria-label={canConclude ? "Concluir lembrete" : "Só o responsável conclui"}
          title={canConclude ? "Concluir lembrete" : "Só o responsável conclui"}
          onClick={(e) => {
            e.stopPropagation();
            concludeNow();
          }}
          className={`flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-1 focus-visible:ring-offset-canvas ${
            canConclude
              ? "text-fg-subtle hover:text-emerald-500"
              : "cursor-default text-fg-subtle opacity-60"
          }`}
        >
          <AlarmClock size={17} aria-hidden />
        </button>
      ) : task.status === "cancelada" ? (
        <button
          type="button"
          disabled={!canReopen}
          aria-label={canReopen ? "Reabrir item cancelado" : "Item cancelado"}
          title={canReopen ? "Reabrir" : "Cancelada"}
          onClick={(e) => {
            e.stopPropagation();
            if (canReopen) onReopen();
          }}
          className="shrink-0 rounded-full text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-default disabled:hover:text-fg-subtle"
        >
          <XCircle size={19} aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          disabled={openTask ? !canConclude : !canReopen}
          aria-label={
            openTask
              ? canConclude
                ? "Concluir"
                : "Só o responsável conclui"
              : canReopen
                ? "Reabrir"
                : "Concluída"
          }
          title={
            openTask
              ? canConclude
                ? "Concluir"
                : "Só o responsável conclui"
              : canReopen
                ? "Reabrir"
                : "Concluída"
          }
          onClick={(e) => {
            e.stopPropagation();
            if (openTask) concludeNow();
            else if (canReopen) onReopen();
          }}
          className={`flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full border-2 transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-1 focus-visible:ring-offset-canvas ${
            struck
              ? "border-emerald-500 bg-emerald-500 text-white"
              : canConclude
                ? "border-line-strong text-transparent hover:border-emerald-500 hover:text-emerald-500"
                : "cursor-default border-line text-transparent opacity-60"
          }`}
        >
          <Check size={12} strokeWidth={3} aria-hidden />
        </button>
      )}

      {/* título com risco animado ao concluir (o risco cobre SÓ o texto) */}
      <span className="min-w-0 flex-1">
        <span className="relative inline-block max-w-full align-middle">
          <span
            className={`block truncate text-sm transition-colors motion-reduce:transition-none ${
              struck ? "text-fg-subtle" : "text-fg"
            }`}
          >
            {task.title}
          </span>
          <span
            aria-hidden
            className="absolute left-0 top-1/2 h-px -translate-y-1/2 bg-fg-subtle transition-all duration-150 motion-reduce:transition-none"
            style={{ width: struck ? "100%" : "0%" }}
          />
        </span>
      </span>

      {/* metadados: só o que existir */}
      <span className="flex shrink-0 items-center gap-2.5 text-xs text-fg-subtle">
        {due && (
          <span
            className={`tabular-nums ${
              due.overdue && openTask
                ? "font-semibold text-red-600 dark:text-red-400"
                : ""
            }`}
          >
            {due.label}
          </span>
        )}
        {items > 0 && (
          <span
            className="flex items-center gap-1.5"
            title={`Checklist: ${done} de ${items}`}
          >
            <span className="h-1 w-9 overflow-hidden rounded-full bg-line">
              <span
                className="block h-full rounded-full bg-risd transition-all duration-200 motion-reduce:transition-none"
                style={{ width: `${items ? Math.round((done / items) * 100) : 0}%` }}
              />
            </span>
            <span className="tabular-nums">
              {done}/{items}
            </span>
          </span>
        )}
        {(task.attachmentCount ?? 0) > 0 && (
          <span className="flex items-center gap-0.5" title="Com anexos">
            <Paperclip size={13} aria-hidden />
            {task.attachmentCount}
          </span>
        )}
        {task.companyName && (
          <span className="hidden max-w-[130px] truncate rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-fg-muted md:block">
            {task.companyName}
          </span>
        )}
        {task.ownerId !== spaceOwnerId ? (
          <span className="max-w-[110px] truncate text-[11px]">
            para {task.ownerName ?? "colega"}
          </span>
        ) : task.creatorId && task.creatorId !== task.ownerId ? (
          <span title={`Criada por ${task.creatorName ?? "colega"}`}>
            <Avatar
              name={task.creatorName ?? "?"}
              url={task.creatorAvatarUrl}
              size={20}
            />
          </span>
        ) : null}
        {task.status === "cancelada" && (
          <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px]">
            Cancelada
          </span>
        )}
      </span>
    </div>
  );
}
