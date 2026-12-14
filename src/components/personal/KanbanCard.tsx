"use client";

import { useState, type ReactNode } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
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
import { useReducedMotion } from "@/components/personal/hooks";
import {
  dndAnnouncementsPtBr,
  dndInstructionsPtBr,
} from "@/components/personal/dnd-a11y";
import {
  EM_ANDAMENTO_CHIP,
  PRIORITY_LABEL,
  PRIORITY_STRIPE,
  isLive,
  relativeDue,
  subProgress,
  taskAbilities,
  type RowTask,
} from "@/lib/personal-format";
import type { KanbanGroupBy } from "@/lib/personal-kanban";

// Cartão do Kanban: filete de prioridade na borda esquerda (mesmo código da
// lista), círculo de concluir, título e chips só do que existir. O avatar do
// responsável fica sempre visível (visão de equipe). Subtarefas moram DENTRO
// do cartão da mãe: o chip "n/m subtarefas" expande uma lista compacta, com
// reordenação entre irmãs num DndContext próprio (a subtarefa nunca sai da
// mãe por arraste). O arrasto do cartão é pela alça, como na lista.

type CardProps = {
  task: RowTask;
  groupBy: KanbanGroupBy;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  spaceOwnerId: string;
  // A mãe, quando subtarefa (permissões por árvore).
  mother?: RowTask;
  draggable: boolean;
  selected: boolean;
  expanded: boolean;
  // Mostrar as subtarefas finalizadas na expansão (visto da barra).
  showDone: boolean;
  onToggleExpand?: () => void;
  onOpen: () => void;
  // Subtarefa avulsa: abre a mãe pelo "de [mãe]".
  onOpenParent?: () => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onOpenTask: (id: string) => void;
  onReorderSubtasks: (ids: string[]) => void;
};

export default function KanbanCard(props: CardProps) {
  const reduced = useReducedMotion();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.task.id, disabled: !props.draggable });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: reduced ? undefined : transition,
  };

  return (
    <div ref={setNodeRef} style={style} className={isDragging ? "opacity-30" : ""}>
      <CardShell
        {...props}
        handle={
          props.draggable ? (
            <button
              ref={setActivatorNodeRef}
              type="button"
              {...attributes}
              {...listeners}
              aria-label={`Arrastar ${props.task.title}`}
              title="Arrastar para mover"
              onClick={(e) => e.stopPropagation()}
              className="-mr-1 -mt-0.5 flex h-6 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-fg-subtle opacity-40 transition hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd active:cursor-grabbing sm:opacity-0 sm:group-hover:opacity-100"
            >
              <GripVertical size={14} aria-hidden />
            </button>
          ) : null
        }
      />
    </div>
  );
}

// Cópia que viaja no DragOverlay (sem hooks de sortable, sem interação).
export function KanbanCardGhost(props: {
  task: RowTask;
  groupBy: KanbanGroupBy;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  spaceOwnerId: string;
  mother?: RowTask;
}) {
  return (
    <div className="w-[272px] rotate-[1.5deg]">
      <CardShell
        {...props}
        draggable={false}
        selected={false}
        expanded={false}
        showDone={false}
        onOpen={() => {}}
        onConclude={() => {}}
        onReopen={() => {}}
        onOpenTask={() => {}}
        onReorderSubtasks={() => {}}
        handle={null}
        ghost
      />
    </div>
  );
}

function CardShell({
  task,
  groupBy,
  nowMs,
  viewerId,
  viewerIsAdmin,
  mother,
  selected,
  expanded,
  showDone,
  onToggleExpand,
  onOpen,
  onOpenParent,
  onConclude,
  onReopen,
  onOpenTask,
  onReorderSubtasks,
  handle,
  ghost = false,
}: CardProps & { handle: ReactNode; ghost?: boolean }) {
  const reduced = useReducedMotion();
  const [leaving, setLeaving] = useState(false);
  const ab = taskAbilities(task, mother, viewerId, viewerIsAdmin);
  const live = ab.live;
  const struck = !live || leaving;

  const whenISO = task.kind === "lembrete" ? task.remindAtISO : task.dueAtISO;
  const due = whenISO ? relativeDue(whenISO, nowMs) : null;
  const items = task.items.length;
  const subs = task.subtasks ?? [];
  const sub = subProgress(subs);

  function concludeNow() {
    if (!ab.canConclude || leaving) return;
    if (reduced) {
      onConclude(task.id);
      return;
    }
    setLeaving(true);
    window.setTimeout(() => {
      setLeaving(false);
      onConclude(task.id);
    }, 190);
  }

  return (
    <div
      role="button"
      tabIndex={ghost ? -1 : 0}
      aria-label={`Abrir ${task.title}`}
      onClick={ghost ? undefined : onOpen}
      onKeyDown={
        ghost
          ? undefined
          : (e) => {
              if (e.key === "Enter" && e.target === e.currentTarget) {
                e.preventDefault();
                onOpen();
              }
            }
      }
      className={`group relative rounded-xl border bg-surface p-3 pl-3.5 outline-none transition-shadow motion-reduce:transition-none ${
        ghost
          ? "border-line shadow-pop"
          : selected
            ? "border-risd/60 shadow-sm ring-1 ring-risd/40"
            : "border-line shadow-sm hover:shadow-card focus-visible:ring-2 focus-visible:ring-risd"
      } ${leaving ? "opacity-40" : ""}`}
    >
      {/* filete de prioridade (só itens vivos; mesma régua da lista) */}
      {task.kind === "tarefa" && live && task.priority !== "baixa" && (
        <span
          aria-label={PRIORITY_LABEL[task.priority]}
          title={PRIORITY_LABEL[task.priority]}
          className={`absolute bottom-2.5 left-1 top-2.5 w-[3px] rounded-full ${PRIORITY_STRIPE[task.priority]}`}
        />
      )}

      <div className="flex items-start gap-2">
        <ConcludeControl
          task={task}
          live={live}
          struck={struck}
          canConclude={ab.canConclude}
          canReopen={ab.canReopen}
          onConclude={concludeNow}
          onReopen={() => onReopen(task.id)}
        />
        <span className="min-w-0 flex-1">
          <span
            className={`block text-sm leading-snug [overflow-wrap:anywhere] ${
              struck ? "text-fg-subtle line-through" : "text-fg"
            }`}
          >
            {task.title}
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
        {handle}
      </div>

      {/* chips: só o que existir */}
      {(due ||
        items > 0 ||
        (task.attachmentCount ?? 0) > 0 ||
        task.companyName ||
        (groupBy !== "status" && task.status === "em_andamento") ||
        (groupBy !== "status" && task.status === "cancelada")) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-fg-subtle">
          {groupBy !== "status" && task.status === "em_andamento" && (
            <span className={EM_ANDAMENTO_CHIP}>Em andamento</span>
          )}
          {groupBy !== "status" && task.status === "cancelada" && (
            <span className="rounded-full border border-line bg-surface px-2 py-0.5">
              Cancelada
            </span>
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
          {items > 0 && (
            <span
              className="flex items-center gap-1.5"
              title={`Checklist: ${task.doneCount} de ${items}`}
            >
              <span className="h-1 w-8 overflow-hidden rounded-full bg-line">
                <span
                  className="block h-full rounded-full bg-risd transition-all duration-200 motion-reduce:transition-none"
                  style={{ width: `${Math.round((task.doneCount / items) * 100)}%` }}
                />
              </span>
              <span className="tabular-nums">
                {task.doneCount}/{items}
              </span>
            </span>
          )}
          {(task.attachmentCount ?? 0) > 0 && (
            <span className="flex items-center gap-0.5" title="Com anexos">
              <Paperclip size={12} aria-hidden />
              {task.attachmentCount}
            </span>
          )}
          {task.companyName && (
            <span className="max-w-[140px] truncate rounded-full border border-line bg-surface px-2 py-0.5 text-fg-muted">
              {task.companyName}
            </span>
          )}
        </div>
      )}

      {/* rodapé: chip de subtarefas + autoria à esquerda, responsável à direita */}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-[11px] text-fg-subtle">
          {subs.length > 0 && onToggleExpand && (
            <button
              type="button"
              aria-expanded={expanded}
              title={`Subtarefas: ${sub.done} de ${sub.total} concluídas`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpand();
              }}
              className="flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            >
              <ListTree size={12} aria-hidden />
              <span className="tabular-nums">
                {sub.done}/{sub.total}
              </span>
              subtarefas
              <ChevronRight
                size={11}
                aria-hidden
                className={`transition-transform duration-150 motion-reduce:transition-none ${
                  expanded ? "rotate-90" : ""
                }`}
              />
            </button>
          )}
          {task.creatorId && task.creatorId !== task.ownerId && (
            <span
              className="truncate"
              title={`Criada por ${task.creatorName ?? "colega"}`}
            >
              de {shortPersonName(task.creatorName)}
            </span>
          )}
        </span>
        <span
          className="shrink-0"
          title={`Responsável: ${task.ownerName ?? "colega"}`}
        >
          <Avatar name={task.ownerName ?? "?"} url={task.ownerAvatarUrl} size={20} />
        </span>
      </div>

      {/* subtarefas expandidas (dentro da mãe; reordenação só entre irmãs) */}
      {expanded && subs.length > 0 && (
        <SisterList
          mother={task}
          subs={subs}
          nowMs={nowMs}
          viewerId={viewerId}
          viewerIsAdmin={viewerIsAdmin}
          showDone={showDone}
          onOpenTask={onOpenTask}
          onConclude={onConclude}
          onReopen={onReopen}
          onReorder={onReorderSubtasks}
        />
      )}
    </div>
  );
}

// Círculo de concluir / despertador do lembrete / reabrir cancelada.
function ConcludeControl({
  task,
  live,
  struck,
  canConclude,
  canReopen,
  onConclude,
  onReopen,
  small = false,
}: {
  task: RowTask;
  live: boolean;
  struck: boolean;
  canConclude: boolean;
  canReopen: boolean;
  onConclude: () => void;
  onReopen: () => void;
  small?: boolean;
}) {
  if (task.kind === "lembrete" && live) {
    return (
      <button
        type="button"
        disabled={!canConclude}
        aria-label={canConclude ? "Concluir lembrete" : "Só o responsável conclui"}
        title={canConclude ? "Concluir lembrete" : "Só o responsável conclui"}
        onClick={(e) => {
          e.stopPropagation();
          onConclude();
        }}
        className={`mt-px shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
          canConclude
            ? "text-fg-subtle hover:text-emerald-500"
            : "cursor-default text-fg-subtle opacity-60"
        }`}
      >
        <AlarmClock size={small ? 15 : 17} aria-hidden />
      </button>
    );
  }
  if (task.status === "cancelada") {
    return (
      <button
        type="button"
        disabled={!canReopen}
        aria-label={canReopen ? "Reabrir item cancelado" : "Cancelada"}
        title={canReopen ? "Reabrir" : "Cancelada"}
        onClick={(e) => {
          e.stopPropagation();
          if (canReopen) onReopen();
        }}
        className="mt-px shrink-0 rounded-full text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-default disabled:hover:text-fg-subtle"
      >
        <XCircle size={small ? 15 : 17} aria-hidden />
      </button>
    );
  }
  return (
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
        if (live) onConclude();
        else if (canReopen) onReopen();
      }}
      className={`mt-0.5 flex shrink-0 items-center justify-center rounded-full border-2 transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
        small ? "h-[15px] w-[15px]" : "h-[17px] w-[17px]"
      } ${
        struck
          ? "border-emerald-500 bg-emerald-500 text-white"
          : canConclude
            ? "border-line-strong text-transparent hover:border-emerald-500 hover:text-emerald-500"
            : "cursor-default border-line text-transparent opacity-60"
      }`}
    >
      <Check size={small ? 9 : 11} strokeWidth={3} aria-hidden />
    </button>
  );
}

// Lista compacta das subtarefas dentro do cartão: título, avatar, círculo.
// DndContext PRÓPRIO (vertical, pela alça): reordena só entre irmãs vivas.
function SisterList({
  mother,
  subs,
  nowMs,
  viewerId,
  viewerIsAdmin,
  showDone,
  onOpenTask,
  onConclude,
  onReopen,
  onReorder,
}: {
  mother: RowTask;
  subs: RowTask[];
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  showDone: boolean;
  onOpenTask: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onReorder: (ids: string[]) => void;
}) {
  const live = subs.filter((s) => isLive(s.status));
  const closed = showDone ? subs.filter((s) => !isLive(s.status)) : [];
  const canManage =
    viewerIsAdmin || mother.ownerId === viewerId || mother.creatorId === viewerId;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  function handleDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = live.findIndex((s) => s.id === active.id);
    const newIndex = live.findIndex((s) => s.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    onReorder(arrayMove(live, oldIndex, newIndex).map((s) => s.id));
  }

  return (
    // pointerdown não sobe: arrastar uma irmã nunca vira arrasto do cartão.
    <div
      className="mt-2 border-t border-line/60 pt-1.5"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <DndContext
        id={`kanban-subs-${mother.id}`}
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        accessibility={{
          screenReaderInstructions: dndInstructionsPtBr,
          announcements: dndAnnouncementsPtBr(
            (id) => subs.find((s) => s.id === id)?.title ?? "a subtarefa"
          ),
        }}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={live.map((s) => s.id)}
          strategy={verticalListSortingStrategy}
          disabled={!canManage}
        >
          <div className="space-y-px">
            {live.map((s) => (
              <SisterLine
                key={s.id}
                sub={s}
                mother={mother}
                nowMs={nowMs}
                viewerId={viewerId}
                viewerIsAdmin={viewerIsAdmin}
                sortable={canManage}
                onOpen={() => onOpenTask(s.id)}
                onConclude={() => onConclude(s.id)}
                onReopen={() => onReopen(s.id)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
      {closed.length > 0 && (
        <div className="space-y-px">
          {closed.map((s) => (
            <SisterLine
              key={s.id}
              sub={s}
              mother={mother}
              nowMs={nowMs}
              viewerId={viewerId}
              viewerIsAdmin={viewerIsAdmin}
              sortable={false}
              onOpen={() => onOpenTask(s.id)}
              onConclude={() => onConclude(s.id)}
              onReopen={() => onReopen(s.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SisterLine({
  sub,
  mother,
  nowMs,
  viewerId,
  viewerIsAdmin,
  sortable,
  onOpen,
  onConclude,
  onReopen,
}: {
  sub: RowTask;
  mother: RowTask;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  sortable: boolean;
  onOpen: () => void;
  onConclude: () => void;
  onReopen: () => void;
}) {
  const reduced = useReducedMotion();
  const ab = taskAbilities(sub, mother, viewerId, viewerIsAdmin);
  const due = sub.dueAtISO ? relativeDue(sub.dueAtISO, nowMs) : null;

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: sub.id, disabled: !sortable });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: reduced ? undefined : transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      role="button"
      tabIndex={0}
      aria-label={`Abrir subtarefa ${sub.title}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          onOpen();
        }
      }}
      className={`group/sub relative flex items-center gap-1.5 rounded-lg py-1 pl-1 pr-1.5 outline-none transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-risd ${
        isDragging ? "z-10 bg-surface shadow-pop" : "hover:bg-surface-2/60"
      }`}
    >
      {sortable ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Arrastar ${sub.title}`}
          title="Arrastar para reordenar"
          onClick={(e) => e.stopPropagation()}
          className="flex h-5 w-3.5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-fg-subtle opacity-40 transition hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd active:cursor-grabbing sm:opacity-0 sm:group-hover/sub:opacity-100"
        >
          <GripVertical size={12} aria-hidden />
        </button>
      ) : (
        <span className="w-3.5 shrink-0" aria-hidden />
      )}

      <ConcludeControl
        task={sub}
        live={ab.live}
        struck={!ab.live}
        canConclude={ab.canConclude}
        canReopen={ab.canReopen}
        onConclude={onConclude}
        onReopen={onReopen}
        small
      />

      <span
        className={`min-w-0 flex-1 truncate text-xs ${
          !ab.live ? "text-fg-subtle line-through" : "text-fg"
        }`}
      >
        {sub.title}
      </span>

      {due && ab.live && (
        <span
          className={`shrink-0 text-[10px] tabular-nums ${
            due.overdue ? "font-semibold text-red-600 dark:text-red-400" : "text-fg-subtle"
          }`}
        >
          {due.label}
        </span>
      )}
      <span
        className="shrink-0"
        title={`Responsável: ${sub.ownerName ?? "colega"}`}
      >
        <Avatar name={sub.ownerName ?? "?"} url={sub.ownerAvatarUrl} size={16} />
      </span>
    </div>
  );
}
