"use client";

import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { ChevronsUpDown, Columns3, Search } from "lucide-react";
import KanbanColumn from "@/components/personal/KanbanColumn";
import { KanbanCardGhost } from "@/components/personal/KanbanCard";
import Popover, { PopItem } from "@/components/personal/Popover";
import { useToast } from "@/components/personal/PersonalToasts";
import {
  useReducedMotion,
  useStoredChoice,
  useStoredFlag,
} from "@/components/personal/hooks";
import {
  dndAnnouncementsPtBr,
  dndInstructionsPtBr,
} from "@/components/personal/dnd-a11y";
import { shortPersonName } from "@/lib/person-name";
import { btnSecondary } from "@/lib/ui";
import type { QuickCreateInput } from "@/components/personal/QuickAdd";
import {
  dropToTodayIso,
  nextMonday9,
  taskAbilities,
  type PersonalPatch,
  type RowTask,
} from "@/lib/personal-format";
import {
  KANBAN_GROUPS,
  buildKanbanColumns,
  kanbanDropAction,
  type KanbanGroupBy,
} from "@/lib/personal-kanban";

// Quadro Kanban do espaço pessoal (terceira visão): colunas por Status
// (padrão), Prazo, Prioridade ou Responsável, com o seletor "Agrupar por"
// lembrado por pessoa. Recebe o MESMO recorte da lista/tabela (filtro de
// pessoa, visão do admin) e devolve intenções ao PersonalBoard; busca e
// "Mostrar finalizadas" são locais, como na tabela. Arrastar dentro da
// coluna reordena (personal_task_reorder); entre colunas muda o campo
// agrupado (status, prazo, prioridade, responsável de subtarefa), sempre
// otimista com reversão por recarga em erro.

type Option = { id: string; name: string };

export default function KanbanBoard({
  open,
  done,
  doneHasMore,
  loadingMoreDone,
  onLoadMoreDone,
  people,
  viewerId,
  viewerIsAdmin,
  spaceOwnerId,
  nowMs,
  dragEnabled,
  selectedId,
  expandedIds,
  onToggleExpand,
  getTask,
  onSelect,
  onConclude,
  onReopen,
  onSetStatus,
  onPatch,
  onReorder,
  onReorderSubtasks,
  onQuickCreate,
}: {
  // Linhas de topo do recorte atual (raízes + subtarefas avulsas), vivas.
  open: RowTask[];
  // Finalizadas do recorte.
  done: RowTask[];
  doneHasMore: boolean;
  loadingMoreDone?: boolean;
  onLoadMoreDone: () => void;
  people: Option[];
  viewerId: string;
  viewerIsAdmin: boolean;
  spaceOwnerId: string;
  nowMs: number;
  // Ordem manual gravável (espaço próprio ou admin vendo como).
  dragEnabled: boolean;
  selectedId: string | null;
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  getTask: (id: string) => RowTask | undefined;
  onSelect: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onSetStatus: (id: string, status: "aberta" | "em_andamento") => void;
  onPatch: (id: string, patch: PersonalPatch) => void;
  onReorder: (ids: string[]) => void;
  onReorderSubtasks: (motherId: string, ids: string[]) => void;
  onQuickCreate: (input: QuickCreateInput, openDetail: boolean) => void;
}) {
  const reduced = useReducedMotion();
  const toast = useToast();

  // Agrupamento lembrado por pessoa (mesmo desenho da alternância de visão).
  const [groupBy, setGroupBy] = useStoredChoice<KanbanGroupBy>(
    "crm:pessoal:kanban:grupo",
    "status",
    ["status", "prazo", "prioridade", "responsavel"]
  );
  const [groupMenu, setGroupMenu] = useState(false);
  const [query, setQuery] = useState("");
  const [showDone, setShowDone] = useState(false);
  // Concluída recolhida por padrão (só existe agrupando por status).
  const [doneCollapsed, setDoneCollapsed] = useStoredFlag(
    "crm:pessoal:kanban:concluida",
    true
  );

  const q = query.trim().toLowerCase();
  const matches = (t: RowTask) =>
    !q ||
    t.title.toLowerCase().includes(q) ||
    t.subtasks.some((s) => s.title.toLowerCase().includes(q));

  const filteredOpen = useMemo(() => open.filter(matches), [open, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const filteredDone = useMemo(() => done.filter(matches), [done, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const columns = useMemo(
    () =>
      buildKanbanColumns(groupBy, filteredOpen, filteredDone, showDone, nowMs),
    // nowMs muda a cada render de propósito: os baldes seguem o relógio.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groupBy, filteredOpen, filteredDone, showDone]
  );

  // Coluna de cada cartão (para resolver o destino do arrasto).
  const colOfCard = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of columns) {
      for (const t of c.live) map.set(t.id, c.key);
      for (const t of c.closed) map.set(t.id, c.key);
    }
    return map;
  }, [columns]);

  // ----- arrastar e soltar -----
  const [activeTask, setActiveTask] = useState<RowTask | null>(null);
  const [overCol, setOverCol] = useState<{
    key: string;
    state: "ok" | "refuse";
    reason: string | null;
  } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const detectCollision: CollisionDetection = (args) => {
    const within = pointerWithin(args);
    return within.length > 0 ? within : closestCenter(args);
  };

  function resolveColKey(id: string): string | null {
    if (id.startsWith("col:")) return id.slice(4);
    return colOfCard.get(id) ?? null;
  }

  function dndLabelOf(id: string): string {
    if (id.startsWith("col:")) {
      const c = columns.find((x) => x.key === id.slice(4));
      return `a coluna ${c?.title ?? id.slice(4)}`;
    }
    return getTask(id)?.title ?? "o cartão";
  }

  function motherOf(t: RowTask): RowTask | undefined {
    return t.parentId ? getTask(t.parentId) : undefined;
  }

  // Quem pode pegar o cartão: vivos para reordenar/mover; concluída só no
  // agrupamento por status (soltar em Aberta reabre); cancelada nunca.
  function draggableOf(t: RowTask): boolean {
    if (t.status === "cancelada") return false;
    const ab = taskAbilities(t, motherOf(t), viewerId, viewerIsAdmin);
    if (!ab.live)
      return groupBy === "status" && t.status === "concluida" && ab.canReopen;
    return dragEnabled || ab.canEdit || ab.canConclude;
  }

  function handleDragStart(e: DragStartEvent) {
    const id = String(e.active.id);
    setActiveTask(getTask(id) ?? null);
  }

  function handleDragOver(e: DragOverEvent) {
    if (!e.over || !activeTask) {
      setOverCol(null);
      return;
    }
    const to = resolveColKey(String(e.over.id));
    if (!to) {
      setOverCol(null);
      return;
    }
    const action = kanbanDropAction(activeTask, groupBy, to, nowMs);
    if (!action) {
      setOverCol(null);
      return;
    }
    setOverCol(
      action.type === "refuse"
        ? { key: to, state: "refuse", reason: action.reason }
        : { key: to, state: "ok", reason: null }
    );
  }

  function handleDragEnd(e: DragEndEvent) {
    const task = activeTask;
    setActiveTask(null);
    setOverCol(null);
    const { active, over } = e;
    if (!task || !over) return;
    const from = colOfCard.get(String(active.id));
    const to = resolveColKey(String(over.id));
    if (!from || !to) return;

    // Dentro da coluna: reordena e grava (só no espaço com ordem própria).
    if (from === to) {
      if (!dragEnabled) return;
      if (String(over.id).startsWith("col:") || over.id === active.id) return;
      const col = columns.find((c) => c.key === from);
      if (!col) return;
      const oldIndex = col.live.findIndex((t) => t.id === active.id);
      const newIndex = col.live.findIndex((t) => t.id === over.id);
      if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
      onReorder(arrayMove(col.live, oldIndex, newIndex).map((t) => t.id));
      return;
    }

    const action = kanbanDropAction(task, groupBy, to, nowMs);
    if (!action) return;

    // O movido entra no TOPO do destino (quando a ordem manual é gravável).
    const reorderTop = () => {
      if (!dragEnabled) return;
      const dest = columns.find((c) => c.key === to);
      if (!dest) return;
      const ids = [task.id, ...dest.live.map((t) => t.id).filter((x) => x !== task.id)];
      if (ids.length > 1) onReorder(ids);
    };

    switch (action.type) {
      case "refuse":
        toast({ text: action.reason, tone: "error" });
        return;
      case "concluir":
        onConclude(task.id);
        return;
      case "reabrir":
        onReopen(task.id);
        reorderTop();
        return;
      case "status":
        onSetStatus(task.id, action.status);
        reorderTop();
        return;
      case "due":
        onPatch(task.id, { dueAtISO: action.iso });
        reorderTop();
        return;
      case "priority":
        onPatch(task.id, { priority: action.priority });
        reorderTop();
        return;
      case "owner": {
        const name = people.find((p) => p.id === action.ownerId)?.name ?? null;
        onPatch(task.id, { ownerId: action.ownerId });
        reorderTop();
        toast({
          text: `Subtarefa agora é de ${shortPersonName(name)}. O novo responsável é avisado.`,
          tone: "ok",
        });
        return;
      }
    }
  }

  // ----- "+" da coluna: cria já com o valor dela -----
  function createInColumn(colKey: string, title: string) {
    const input: QuickCreateInput = {
      kind: "tarefa",
      title,
      ownerId: spaceOwnerId,
      dueAtISO: null,
      remindAtISO: null,
    };
    if (groupBy === "status" && colKey === "em_andamento")
      input.startInProgress = true;
    else if (groupBy === "prazo") {
      if (colKey === "hoje") input.dueAtISO = dropToTodayIso(Date.now());
      else if (colKey === "proximas") input.dueAtISO = nextMonday9(Date.now());
    } else if (groupBy === "prioridade")
      input.priority = colKey as QuickCreateInput["priority"];
    else if (groupBy === "responsavel") input.ownerId = colKey;
    onQuickCreate(input, false);
  }

  // ----- indicador de coluna (uma por vez no celular) -----
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeDot, setActiveDot] = useState(0);
  function handleBoardScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const kids = Array.from(el.children) as HTMLElement[];
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    kids.forEach((k, i) => {
      const d = Math.abs(k.offsetLeft - el.offsetLeft - el.scrollLeft);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    setActiveDot(best);
  }
  function scrollToCol(i: number) {
    const el = scrollRef.current;
    const kid = el?.children[i] as HTMLElement | undefined;
    if (!el || !kid) return;
    el.scrollTo({
      left: kid.offsetLeft - el.offsetLeft,
      behavior: reduced ? "auto" : "smooth",
    });
  }

  const groupLabel =
    KANBAN_GROUPS.find((g) => g.key === groupBy)?.label ?? "Status";

  return (
    <div className="mt-4">
      {/* controles do quadro: agrupar por, busca, finalizadas */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <button
            type="button"
            className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            onClick={() => setGroupMenu(!groupMenu)}
            aria-label="Agrupar as colunas por"
          >
            <Columns3 size={13} aria-hidden />
            Agrupar por: {groupLabel}
            <ChevronsUpDown size={12} aria-hidden className="text-fg-subtle" />
          </button>
          <Popover open={groupMenu} onClose={() => setGroupMenu(false)} width="w-48">
            {KANBAN_GROUPS.map((g) => (
              <PopItem
                key={g.key}
                onClick={() => {
                  setGroupBy(g.key);
                  setGroupMenu(false);
                }}
              >
                <span className={g.key === groupBy ? "font-semibold text-risd" : ""}>
                  {g.label}
                </span>
              </PopItem>
            ))}
          </Popover>
        </div>

        <label className="relative ml-auto">
          <Search
            size={13}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por título"
            aria-label="Buscar por título"
            className="h-8 w-44 rounded-full border border-line bg-surface pl-8 pr-3 text-xs text-fg placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none"
          />
        </label>

        <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-fg-muted">
          <input
            type="checkbox"
            checked={showDone}
            onChange={(e) => setShowDone(e.target.checked)}
            className="h-3.5 w-3.5 accent-risd"
          />
          Mostrar finalizadas
        </label>
      </div>

      <DndContext
        id="pessoal-kanban"
        sensors={sensors}
        collisionDetection={detectCollision}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        accessibility={{
          screenReaderInstructions: dndInstructionsPtBr,
          announcements: dndAnnouncementsPtBr(dndLabelOf),
        }}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={() => {
          setActiveTask(null);
          setOverCol(null);
        }}
      >
        <div
          ref={scrollRef}
          onScroll={handleBoardScroll}
          className="flex snap-x snap-mandatory items-start gap-3 overflow-x-auto overscroll-x-contain pb-3 sm:snap-none"
        >
          {columns.map((col) => (
            <KanbanColumn
              key={col.key}
              col={col}
              groupBy={groupBy}
              nowMs={nowMs}
              viewerId={viewerId}
              viewerIsAdmin={viewerIsAdmin}
              spaceOwnerId={spaceOwnerId}
              showDone={showDone}
              countLabel={
                col.key === "concluida" && doneHasMore
                  ? `${col.live.length + col.closed.length}+`
                  : undefined
              }
              highlight={overCol?.key === col.key ? overCol.state : null}
              refuseReason={overCol?.key === col.key ? overCol.reason : null}
              collapsed={col.collapsible ? doneCollapsed : false}
              onToggleCollapsed={
                col.collapsible
                  ? () => setDoneCollapsed(!doneCollapsed)
                  : undefined
              }
              selectedId={selectedId}
              expandedIds={expandedIds}
              onToggleExpand={onToggleExpand}
              getTask={getTask}
              draggableOf={draggableOf}
              onSelect={onSelect}
              onConclude={onConclude}
              onReopen={onReopen}
              onReorderSubtasks={onReorderSubtasks}
              onCreate={(title) => createInColumn(col.key, title)}
              footer={
                col.key === "concluida" && doneHasMore ? (
                  <button
                    type="button"
                    className={`${btnSecondary} w-full`}
                    disabled={loadingMoreDone}
                    onClick={onLoadMoreDone}
                  >
                    {loadingMoreDone ? "Carregando..." : "Ver mais"}
                  </button>
                ) : undefined
              }
            />
          ))}
        </div>

        {/* indicador de coluna no celular */}
        <div className="mt-1 flex justify-center gap-1.5 sm:hidden">
          {columns.map((col, i) => (
            <button
              key={col.key}
              type="button"
              aria-label={`Ir para a coluna ${col.title}`}
              title={col.title}
              onClick={() => scrollToCol(i)}
              className={`h-1.5 rounded-full transition-all motion-reduce:transition-none ${
                i === activeDot ? "w-4 bg-risd" : "w-1.5 bg-line-strong"
              }`}
            />
          ))}
        </div>

        {/* Ver mais finalizadas fora do agrupamento por status */}
        {groupBy !== "status" && showDone && doneHasMore && (
          <button
            type="button"
            className={`${btnSecondary} mt-2 w-full`}
            disabled={loadingMoreDone}
            onClick={onLoadMoreDone}
          >
            {loadingMoreDone ? "Carregando..." : "Ver mais finalizadas"}
          </button>
        )}

        {/* Portal no body: ancestral com transform deslocaria o overlay. */}
        {typeof document !== "undefined" &&
          createPortal(
            <DragOverlay dropAnimation={reduced ? null : undefined}>
              {activeTask && (
                <KanbanCardGhost
                  task={activeTask}
                  groupBy={groupBy}
                  nowMs={nowMs}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  spaceOwnerId={spaceOwnerId}
                  mother={motherOf(activeTask)}
                />
              )}
            </DragOverlay>,
            document.body
          )}
      </DndContext>
    </div>
  );
}
