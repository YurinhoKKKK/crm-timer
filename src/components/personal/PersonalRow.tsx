"use client";

import { useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlarmClock,
  Check,
  ChevronRight,
  GripVertical,
  ListTree,
  Paperclip,
  XCircle,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import { shortPersonName } from "@/lib/person-name";
import {
  EM_ANDAMENTO_CHIP,
  PRIORITY_LABEL,
  PRIORITY_STRIPE,
  isLive,
  relativeDue,
  subProgress,
  type RowTask,
} from "@/lib/personal-format";
import { useReducedMotion } from "@/components/personal/hooks";

// Linha compacta da lista: círculo de concluir, título, e à direita só o que
// existir (prazo relativo, progresso da checklist, anexos, empresa, autor,
// chip de subtarefas, chip "Em andamento"). Prioridade é um filete de cor.
// Arrasto pela alça à esquerda. Tarefa-mãe expande as subtarefas (seta).

export default function PersonalRow({
  task,
  nowMs,
  viewerId,
  viewerIsAdmin,
  spaceOwnerId,
  sortable,
  selected,
  expanded = false,
  onToggleExpand,
  onOpenParent,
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
  // Expansão das subtarefas (lembrada pela tela).
  expanded?: boolean;
  onToggleExpand?: () => void;
  // Subtarefa avulsa (mãe fora do recorte atual): "de [mãe]" abre a mãe.
  onOpenParent?: () => void;
  onOpen: () => void;
  onConclude: () => void;
  onReopen: () => void;
}) {
  const reduced = useReducedMotion();
  const [leaving, setLeaving] = useState(false);

  const isOwner = task.ownerId === viewerId;
  const isCreator = task.creatorId === viewerId;
  const live = isLive(task.status);
  const canConclude = live && (isOwner || viewerIsAdmin);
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
  const struck = !live || leaving;
  const subs = task.subtasks ?? [];
  const sub = subProgress(subs);
  const showSubChip = subs.length > 0;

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
      {/* filete de prioridade (só itens vivos; concluída fica neutra) */}
      {task.kind === "tarefa" && live && task.priority !== "baixa" && (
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

      {/* seta de expandir (só tarefa-mãe com subtarefas) */}
      {showSubChip && onToggleExpand && (
        <button
          type="button"
          aria-label={expanded ? "Recolher subtarefas" : "Expandir subtarefas"}
          aria-expanded={expanded}
          title={expanded ? "Recolher subtarefas" : "Expandir subtarefas"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand();
          }}
          className="-ml-1 flex h-6 w-5 shrink-0 items-center justify-center rounded text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
        >
          <ChevronRight
            size={14}
            aria-hidden
            className={`transition-transform duration-150 motion-reduce:transition-none ${
              expanded ? "rotate-90" : ""
            }`}
          />
        </button>
      )}

      {/* círculo de concluir / reabrir (lembrete aberto usa o despertador) */}
      {task.kind === "lembrete" && live ? (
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
          disabled={live ? !canConclude : !canReopen}
          aria-label={
            live
              ? canConclude
                ? "Concluir"
                : "Só o responsável conclui"
              : canReopen
                ? "Reabrir"
                : "Concluída"
          }
          title={
            live
              ? canConclude
                ? "Concluir"
                : "Só o responsável conclui"
              : canReopen
                ? "Reabrir"
                : "Concluída"
          }
          onClick={(e) => {
            e.stopPropagation();
            if (live) concludeNow();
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
        {/* subtarefa avulsa: de qual tarefa ela vem (abre a mãe) */}
        {task.parentId && task.parentTitle && onOpenParent && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenParent();
            }}
            title={`Abrir ${task.parentTitle}`}
            className="mt-0.5 block max-w-full truncate text-left text-[11px] text-fg-subtle underline-offset-2 transition hover:text-risd hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            de {task.parentTitle}
          </button>
        )}
      </span>

      {/* metadados: só o que existir */}
      <span className="flex shrink-0 items-center gap-2.5 text-xs text-fg-subtle">
        {task.status === "em_andamento" && (
          <span className={EM_ANDAMENTO_CHIP}>Em andamento</span>
        )}
        {due && (
          <span
            className={`tabular-nums ${
              due.overdue && live
                ? "font-semibold text-red-600 dark:text-red-400"
                : ""
            }`}
          >
            {due.label}
          </span>
        )}
        {showSubChip && (
          <button
            type="button"
            title={`Subtarefas: ${sub.done} de ${sub.total} concluídas`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand?.();
            }}
            className="flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            <ListTree size={12} aria-hidden />
            <span className="tabular-nums">
              {sub.done}/{sub.total}
            </span>
            <span className="hidden sm:inline">subtarefas</span>
          </button>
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

// Linha INDENTADA de subtarefa dentro da mãe expandida: círculo de concluir,
// título, responsável (avatar + nome curto), prazo e status. Sem arrasto na
// lista (a ordem entre irmãs se ajusta no painel da mãe).
export function SubtaskLine({
  sub,
  mother,
  nowMs,
  viewerId,
  viewerIsAdmin,
  selected,
  onOpen,
  onConclude,
  onReopen,
}: {
  sub: RowTask;
  mother: RowTask;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  selected: boolean;
  onOpen: () => void;
  onConclude: () => void;
  onReopen: () => void;
}) {
  const live = isLive(sub.status);
  const treeMgr =
    mother.ownerId === viewerId || mother.creatorId === viewerId;
  const canConclude =
    live && (sub.ownerId === viewerId || viewerIsAdmin || treeMgr);
  const canReopen =
    viewerIsAdmin ||
    treeMgr ||
    (sub.status === "concluida" && sub.ownerId === viewerId) ||
    (sub.status === "cancelada" && sub.creatorId === viewerId);
  const due = sub.dueAtISO ? relativeDue(sub.dueAtISO, nowMs) : null;
  const struck = !live;

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Abrir subtarefa ${sub.title}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`group ml-10 flex items-center gap-2.5 rounded-lg border-l-2 border-line/70 py-1.5 pl-3 pr-3 outline-none transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-risd ${
        selected ? "bg-surface-2/80" : "hover:bg-surface-2/60"
      }`}
    >
      {sub.status === "cancelada" ? (
        <button
          type="button"
          disabled={!canReopen}
          aria-label={canReopen ? "Reabrir subtarefa cancelada" : "Cancelada"}
          title={canReopen ? "Reabrir" : "Cancelada"}
          onClick={(e) => {
            e.stopPropagation();
            if (canReopen) onReopen();
          }}
          className="shrink-0 rounded-full text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-default"
        >
          <XCircle size={17} aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          disabled={live ? !canConclude : !canReopen}
          aria-label={
            live ? (canConclude ? "Concluir subtarefa" : "Sem permissão") : canReopen ? "Reabrir" : "Concluída"
          }
          title={
            live ? (canConclude ? "Concluir" : "Só o responsável conclui") : canReopen ? "Reabrir" : "Concluída"
          }
          onClick={(e) => {
            e.stopPropagation();
            if (live) {
              if (canConclude) onConclude();
            } else if (canReopen) onReopen();
          }}
          className={`flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
            struck
              ? "border-emerald-500 bg-emerald-500 text-white"
              : canConclude
                ? "border-line-strong text-transparent hover:border-emerald-500 hover:text-emerald-500"
                : "cursor-default border-line text-transparent opacity-60"
          }`}
        >
          <Check size={11} strokeWidth={3} aria-hidden />
        </button>
      )}

      <span
        className={`min-w-0 flex-1 truncate text-[13px] ${
          struck ? "text-fg-subtle line-through" : "text-fg"
        }`}
      >
        {sub.title}
      </span>

      <span className="flex shrink-0 items-center gap-2 text-[11px] text-fg-subtle">
        {sub.status === "em_andamento" && (
          <span className={EM_ANDAMENTO_CHIP}>Em andamento</span>
        )}
        {sub.status === "cancelada" && (
          <span className="rounded-full border border-line bg-surface px-2 py-0.5">
            Cancelada
          </span>
        )}
        {due && live && (
          <span
            className={`tabular-nums ${
              due.overdue ? "font-semibold text-red-600 dark:text-red-400" : ""
            }`}
          >
            {due.label}
          </span>
        )}
        <span
          className="flex items-center gap-1"
          title={`Responsável: ${sub.ownerName ?? "colega"}`}
        >
          <Avatar name={sub.ownerName ?? "?"} url={sub.ownerAvatarUrl} size={18} />
          <span className="hidden max-w-[90px] truncate sm:inline">
            {shortPersonName(sub.ownerName)}
          </span>
        </span>
      </span>
    </div>
  );
}
