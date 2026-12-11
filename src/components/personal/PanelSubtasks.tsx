"use client";

import { useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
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
  CalendarDays,
  Check,
  Flag,
  GripVertical,
  Plus,
  UserRound,
  XCircle,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import Popover, { PopItem } from "@/components/personal/Popover";
import DateMenu from "@/components/personal/DateMenu";
import { useReducedMotion } from "@/components/personal/hooks";
import {
  dndAnnouncementsPtBr,
  dndInstructionsPtBr,
} from "@/components/personal/dnd-a11y";
import { shortPersonName } from "@/lib/person-name";
import type { PersonalPriority } from "@/lib/personal";
import type { SubtaskInput } from "@/app/personal-actions";
import {
  EM_ANDAMENTO_CHIP,
  PRIORITY_LABEL,
  PRIORITY_STRIPE,
  isLive,
  relativeDue,
  type RowTask,
} from "@/lib/personal-format";

// Seção Subtarefas do painel da tarefa-mãe: lista com arrasto entre irmãs
// (quem manda na árvore), conclusão pelo círculo e criação rápida no fim
// (título + Enter; atalhos de responsável, prazo e prioridade; o responsável
// padrão é quem cria). Subtarefa não sai da mãe: o arrasto é só vertical.

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

const chipBase =
  "flex h-7 shrink-0 select-none items-center gap-1.5 rounded-full px-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd";
const chipOff = `${chipBase} text-fg-subtle hover:bg-surface-2 hover:text-fg`;
const chipOn = `${chipBase} bg-brand-tint text-risd`;

export default function PanelSubtasks({
  mother,
  subs,
  people,
  viewerId,
  viewerIsAdmin,
  nowMs,
  canManage,
  canAdd,
  onOpen,
  onConclude,
  onReopen,
  onAdd,
  onReorder,
}: {
  mother: RowTask;
  subs: RowTask[];
  people: { id: string; name: string }[];
  viewerId: string;
  viewerIsAdmin: boolean;
  nowMs: number;
  // Dono/criador da mãe ou admin: reordena e mexe em qualquer subtarefa.
  canManage: boolean;
  // Pode criar subtarefa (inclui o time da empresa).
  canAdd: boolean;
  onOpen: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onAdd: (input: SubtaskInput) => void;
  onReorder: (ids: string[]) => void;
}) {
  const reduced = useReducedMotion();
  const live = subs.filter((s) => isLive(s.status));
  const closed = subs.filter((s) => !isLive(s.status));
  // Finalizadas (concluídas e canceladas) ficam recolhidas numa linha só;
  // abertas e em andamento sempre visíveis.
  const [showClosed, setShowClosed] = useState(false);
  const doneCount = subs.filter((s) => s.status === "concluida").length;
  const counted = subs.filter((s) => s.status !== "cancelada").length;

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

  // ----- criação rápida -----
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [ownerId, setOwnerId] = useState(viewerId);
  const [dueISO, setDueISO] = useState<string | null>(null);
  const [priority, setPriority] = useState<PersonalPriority>("media");
  const [menu, setMenu] = useState<null | "pessoa" | "prazo" | "prioridade">(null);
  const [personQuery, setPersonQuery] = useState("");

  const owner = people.find((p) => p.id === ownerId);
  const filteredPeople = personQuery.trim()
    ? people.filter((p) =>
        p.name.toLowerCase().includes(personQuery.trim().toLowerCase())
      )
    : people;

  function closeMenus() {
    setMenu(null);
    inputRef.current?.focus();
  }

  function submit() {
    const t = title.trim();
    if (!t) return;
    onAdd({ ownerId, title: t, dueAtISO: dueISO, priority });
    setTitle("");
    setDueISO(null);
    setPriority("media");
    setOwnerId(viewerId);
    inputRef.current?.focus();
  }

  const dndLabelOf = (id: string) =>
    subs.find((s) => s.id === id)?.title ?? "a subtarefa";

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-fg-muted">
          Subtarefas
        </p>
        {counted > 0 && (
          <span className="text-[11px] tabular-nums text-fg-subtle">
            {doneCount}/{counted}
          </span>
        )}
      </div>

      {subs.length > 0 && (
        <DndContext
          id={`pessoal-subs-${mother.id}`}
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis]}
          accessibility={{
            screenReaderInstructions: dndInstructionsPtBr,
            announcements: dndAnnouncementsPtBr(dndLabelOf),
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
                <SubRow
                  key={s.id}
                  sub={s}
                  mother={mother}
                  nowMs={nowMs}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  sortable={canManage}
                  reduced={reduced}
                  onOpen={() => onOpen(s.id)}
                  onConclude={() => onConclude(s.id)}
                  onReopen={() => onReopen(s.id)}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {closed.length > 0 && (
        <div className="mt-0.5">
          <button
            type="button"
            onClick={() => setShowClosed(!showClosed)}
            aria-expanded={showClosed}
            className="flex w-full select-none items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-[11px] font-medium text-fg-subtle transition hover:bg-surface-2/60 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            <ChevronRight
              size={12}
              aria-hidden
              className={`transition-transform duration-150 motion-reduce:transition-none ${
                showClosed ? "rotate-90" : ""
              }`}
            />
            {closed.length === 1 ? "1 finalizada" : `${closed.length} finalizadas`}
          </button>
          {showClosed && (
            <div className="space-y-px">
              {closed.map((s) => (
                <SubRow
                  key={s.id}
                  sub={s}
                  mother={mother}
                  nowMs={nowMs}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  sortable={false}
                  reduced={reduced}
                  onOpen={() => onOpen(s.id)}
                  onConclude={() => onConclude(s.id)}
                  onReopen={() => onReopen(s.id)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {canAdd && (
        <div className="mt-1.5">
          <div className="flex items-center gap-1 rounded-xl border border-dashed border-line px-2.5 py-1 transition focus-within:border-risd focus-within:ring-2 focus-within:ring-risd/25">
            <Plus size={15} className="shrink-0 text-risd" aria-hidden />
            <input
              ref={inputRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                } else if (e.key === "Escape") {
                  // Primeiro Esc sai do campo (o texto fica); o próximo Esc,
                  // já sem campo focado, fecha o painel.
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="Adicionar subtarefa"
              aria-label="Adicionar subtarefa"
              className="h-8 min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            <div className="flex shrink-0 items-center gap-0.5">
              <div className="relative">
                <button
                  type="button"
                  className={ownerId === viewerId ? chipOff : chipOn}
                  aria-label="Responsável da subtarefa"
                  title="Responsável da subtarefa"
                  onClick={() => {
                    setPersonQuery("");
                    setMenu(menu === "pessoa" ? null : "pessoa");
                  }}
                >
                  <UserRound size={14} aria-hidden />
                  {ownerId !== viewerId && owner && (
                    <span>{firstName(owner.name)}</span>
                  )}
                </button>
                <Popover
                  open={menu === "pessoa"}
                  onClose={closeMenus}
                  align="right"
                  width="w-64"
                >
                  <input
                    value={personQuery}
                    onChange={(e) => setPersonQuery(e.target.value)}
                    placeholder="Buscar pessoa"
                    aria-label="Buscar pessoa"
                    className="mb-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none"
                    autoFocus
                  />
                  <div className="max-h-56 overflow-y-auto">
                    {filteredPeople.map((p) => (
                      <PopItem
                        key={p.id}
                        onClick={() => {
                          setOwnerId(p.id);
                          closeMenus();
                        }}
                      >
                        <span className="min-w-0 truncate">
                          {p.name}
                          {p.id === viewerId && (
                            <span className="text-fg-subtle"> (eu)</span>
                          )}
                        </span>
                      </PopItem>
                    ))}
                    {filteredPeople.length === 0 && (
                      <p className="px-2.5 py-2 text-sm text-fg-subtle">
                        Ninguém com esse nome.
                      </p>
                    )}
                  </div>
                </Popover>
              </div>

              <div className="relative">
                <button
                  type="button"
                  className={dueISO ? chipOn : chipOff}
                  aria-label="Prazo da subtarefa"
                  title="Prazo da subtarefa"
                  onClick={() => setMenu(menu === "prazo" ? null : "prazo")}
                >
                  <CalendarDays size={14} aria-hidden />
                  {dueISO && <span>{relativeDue(dueISO, nowMs).label}</span>}
                </button>
                <DateMenu
                  open={menu === "prazo"}
                  onClose={closeMenus}
                  kind="prazo"
                  valueISO={dueISO}
                  onPick={setDueISO}
                  align="right"
                />
              </div>

              <div className="relative">
                <button
                  type="button"
                  className={priority === "media" ? chipOff : chipOn}
                  aria-label="Prioridade da subtarefa"
                  title="Prioridade da subtarefa"
                  onClick={() => setMenu(menu === "prioridade" ? null : "prioridade")}
                >
                  <Flag size={14} aria-hidden />
                  {priority !== "media" && (
                    <span>{priority === "alta" ? "Alta" : "Baixa"}</span>
                  )}
                </button>
                <Popover
                  open={menu === "prioridade"}
                  onClose={closeMenus}
                  align="right"
                  width="w-44"
                >
                  {(["baixa", "media", "alta"] as const).map((p) => (
                    <PopItem
                      key={p}
                      onClick={() => {
                        setPriority(p);
                        closeMenus();
                      }}
                    >
                      {PRIORITY_LABEL[p]}
                    </PopItem>
                  ))}
                </Popover>
              </div>
            </div>
          </div>
          <p className="mt-1 px-1 text-[11px] text-fg-subtle">
            Enter cria a subtarefa para {owner ? firstName(owner.name) : "você"}
          </p>
        </div>
      )}
    </div>
  );
}

function SubRow({
  sub,
  mother,
  nowMs,
  viewerId,
  viewerIsAdmin,
  sortable,
  reduced,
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
  reduced: boolean;
  onOpen: () => void;
  onConclude: () => void;
  onReopen: () => void;
}) {
  const live = isLive(sub.status);
  const treeMgr = mother.ownerId === viewerId || mother.creatorId === viewerId;
  const canConclude =
    live && (sub.ownerId === viewerId || viewerIsAdmin || treeMgr);
  const canReopen =
    viewerIsAdmin ||
    treeMgr ||
    (sub.status === "concluida" && sub.ownerId === viewerId) ||
    (sub.status === "cancelada" && sub.creatorId === viewerId);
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
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`group relative flex items-center gap-2 rounded-lg py-1.5 pl-1.5 pr-2 outline-none transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-risd ${
        isDragging ? "z-10 bg-surface shadow-pop" : "hover:bg-surface-2/60"
      }`}
    >
      {live && sub.priority !== "baixa" && (
        <span
          aria-label={PRIORITY_LABEL[sub.priority]}
          title={PRIORITY_LABEL[sub.priority]}
          className={`absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full ${PRIORITY_STRIPE[sub.priority]}`}
        />
      )}
      {sortable ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Arrastar ${sub.title}`}
          title="Arrastar para reordenar"
          onClick={(e) => e.stopPropagation()}
          className="flex h-5 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-fg-subtle opacity-40 transition hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd active:cursor-grabbing sm:opacity-0 sm:group-hover:opacity-100"
        >
          <GripVertical size={13} aria-hidden />
        </button>
      ) : (
        <span className="w-4 shrink-0" aria-hidden />
      )}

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
            !live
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
          !live ? "text-fg-subtle line-through" : "text-fg"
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
          <span className="hidden max-w-[80px] truncate sm:inline">
            {shortPersonName(sub.ownerName)}
          </span>
        </span>
      </span>
    </div>
  );
}
