"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import {
  ChevronsUpDown,
  ClipboardList,
  Columns3,
  LayoutList,
  Table2,
  UserRound,
} from "lucide-react";
import QuickAdd, {
  type QuickAddHandle,
  type QuickCreateInput,
} from "@/components/personal/QuickAdd";
import PersonalSection from "@/components/personal/PersonalSection";
import PersonalTableView from "@/components/personal/PersonalTableView";
import KanbanBoard from "@/components/personal/KanbanBoard";
import PersonalDetailPanel, {
  type SavingState,
} from "@/components/personal/PersonalDetailPanel";
import Popover, { PopItem } from "@/components/personal/Popover";
import {
  useReducedMotion,
  useStoredChoice,
  useStoredSet,
} from "@/components/personal/hooks";
import {
  dndAnnouncementsPtBr,
  dndInstructionsPtBr,
} from "@/components/personal/dnd-a11y";
import { btnSecondary } from "@/lib/ui";
import type { PersonalDetail, SubtaskInput } from "@/app/personal-actions";
import {
  DROPPABLE_SECTIONS,
  SECTION_TITLE,
  groupSections,
  type PersonalPatch,
  type RowTask,
  type SectionKey,
} from "@/lib/personal-format";

// A TELA do espaço pessoal (lista + tabela + painel): criação rápida no topo,
// seções recolhíveis com arrastar e soltar OU visão em tabela (alternância
// lembrada por pessoa), painel lateral de detalhes. Este componente é
// apresentacional: recebe os dados e devolve intenções; quem grava (server
// actions) é o PersonalBoard.
//
// Subtarefas (0200): a tarefa-mãe expande inline (seta à esquerda, expansão
// lembrada); subtarefa cujo recorte não mostra a mãe aparece avulsa na seção
// do prazo dela com "de [mãe]". Filtro "Participo": árvores visíveis que não
// são minhas nem criadas por mim (sou responsável de subtarefa ou do time da
// empresa).

export type PersonFilter = "minhas" | "para_outros" | "participo";

type Option = { id: string; name: string };

export default function PersonalListView({
  open,
  done,
  extra,
  doneHasMore,
  loadingMoreDone,
  viewerId,
  viewerIsAdmin,
  spaceOwnerId,
  spaceOwnerName,
  people,
  companies,
  teamCompanyIds,
  filter,
  selectedId,
  detail,
  saving,
  onFilterChange,
  onPersonChange,
  onSelect,
  onQuickCreate,
  onConclude,
  onReopen,
  onCancelTask,
  onPatch,
  onSetStatus,
  onAddSubtask,
  onReorderSubtasks,
  onReorder,
  onDropTo,
  onLoadMoreDone,
  onItemToggle,
  onItemUpdate,
  onItemDelete,
  onItemAdd,
  onItemRetry,
  onItemReorder,
  failedItemIds,
}: {
  open: RowTask[];
  done: RowTask[];
  // Fora das listas, mas necessárias à tela: mães de subtarefas e subtarefas
  // fechadas de mães abertas (aparecem dentro da mãe e no painel).
  extra: RowTask[];
  doneHasMore: boolean;
  loadingMoreDone?: boolean;
  viewerId: string;
  viewerIsAdmin: boolean;
  spaceOwnerId: string;
  spaceOwnerName: string;
  people: Option[];
  companies: Option[];
  // Empresas que EU atendo (liga o "Adicionar subtarefa" do time).
  teamCompanyIds: string[];
  filter: PersonFilter;
  selectedId: string | null;
  detail: PersonalDetail | null;
  saving: SavingState;
  onFilterChange: (f: PersonFilter) => void;
  onPersonChange: (id: string) => void;
  onSelect: (id: string | null) => void;
  onQuickCreate: (input: QuickCreateInput, openDetail: boolean) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onCancelTask: (id: string, reason: string) => void;
  onPatch: (id: string, patch: PersonalPatch) => void;
  onSetStatus: (id: string, status: "aberta" | "em_andamento") => void;
  onAddSubtask: (parentId: string, input: SubtaskInput) => void;
  onReorderSubtasks: (parentId: string, ids: string[]) => void;
  // Nova ordem manual (lista: dentro da seção; kanban: dentro da coluna).
  onReorder: (ids: string[]) => void;
  // orderedIds: a NOVA ordem da seção de destino (o item movido entra no topo),
  // para a posição visual ficar gravada junto com o prazo.
  onDropTo: (
    target: "hoje" | "semdata",
    taskId: string,
    orderedIds: string[]
  ) => void;
  onLoadMoreDone: () => void;
  onItemToggle: (itemId: string, done: boolean) => void;
  onItemUpdate: (itemId: string, content: string) => void;
  onItemDelete: (itemId: string) => void;
  // Devolve o id (de cliente, estável) do item criado, para o rascunho da
  // checklist seguir o recém-criado quando se digita em sequência.
  onItemAdd: (content: string, afterId: string | null) => string | null;
  onItemRetry: (itemId: string) => void;
  onItemReorder: (ids: string[]) => void;
  failedItemIds: ReadonlySet<string>;
}) {
  const reduced = useReducedMotion();
  const quickRef = useRef<QuickAddHandle>(null);
  const viewingOther = spaceOwnerId !== viewerId;
  const nowMs = Date.now();

  // Alternância Lista/Tabela/Kanban (lembrada por pessoa; sem preferência no
  // banco).
  const [view, setView] = useStoredChoice<"lista" | "tabela" | "kanban">(
    "crm:pessoal:view",
    "lista",
    ["lista", "tabela", "kanban"]
  );
  // Mães expandidas (lembrado).
  const [expandedIds, toggleExpanded] = useStoredSet("crm:pessoal:expandidas");

  // Resolve QUALQUER tarefa que a tela conheça (listas, extras e subtarefas
  // aninhadas) — painel, mãe de subtarefa e permissões por árvore.
  const getTask = useMemo(() => {
    const byId = new Map<string, RowTask>();
    for (const t of [...open, ...done, ...extra]) {
      byId.set(t.id, t);
      for (const s of t.subtasks) if (!byId.has(s.id)) byId.set(s.id, s);
    }
    return (id: string) => byId.get(id);
  }, [open, done, extra]);

  // Recorte da tela por filtro (a RLS já limitou o que chega). Linha de topo =
  // raiz do recorte OU subtarefa cuja mãe NÃO está no recorte (avulsa, com a
  // marca "de [mãe]"). Subtarefa de mãe exibida vive só dentro da mãe.
  const visibleOpen = useMemo(() => {
    let roots: RowTask[];
    let subs: RowTask[];
    if (viewingOther) {
      roots = open.filter((t) => !t.parentId && t.ownerId === spaceOwnerId);
      subs = open.filter((t) => t.parentId && t.ownerId === spaceOwnerId);
    } else if (filter === "para_outros") {
      roots = open.filter(
        (t) => !t.parentId && t.creatorId === viewerId && t.ownerId !== viewerId
      );
      subs = open.filter(
        (t) => t.parentId && t.creatorId === viewerId && t.ownerId !== viewerId
      );
    } else if (filter === "participo") {
      // Árvores dos outros em que eu participo (subtarefa minha ou time).
      roots = open.filter(
        (t) => !t.parentId && t.ownerId !== viewerId && t.creatorId !== viewerId
      );
      subs = [];
    } else {
      roots = open.filter((t) => !t.parentId && t.ownerId === viewerId);
      subs = open.filter((t) => t.parentId && t.ownerId === viewerId);
    }
    const rootIds = new Set(roots.map((t) => t.id));
    return [...roots, ...subs.filter((t) => !rootIds.has(t.parentId!))];
  }, [open, filter, viewingOther, spaceOwnerId, viewerId]);

  const visibleOpenRootIds = useMemo(
    () => new Set(visibleOpen.filter((t) => !t.parentId).map((t) => t.id)),
    [visibleOpen]
  );

  const visibleDone = useMemo(() => {
    let list: RowTask[];
    if (viewingOther) list = done.filter((t) => t.ownerId === spaceOwnerId);
    else if (filter === "para_outros")
      list = done.filter(
        (t) => t.creatorId === viewerId && t.ownerId !== viewerId
      );
    else if (filter === "participo")
      list = done.filter(
        (t) => !t.parentId && t.ownerId !== viewerId && t.creatorId !== viewerId
      );
    else list = done.filter((t) => t.ownerId === viewerId);
    // Subtarefa fechada de mãe exibida (viva OU finalizada na própria
    // lista): só dentro da mãe, nunca em dobro como linha avulsa.
    const doneRootIds = new Set(
      list.filter((t) => !t.parentId).map((t) => t.id)
    );
    return list.filter(
      (t) =>
        !t.parentId ||
        (!visibleOpenRootIds.has(t.parentId) && !doneRootIds.has(t.parentId))
    );
  }, [done, filter, viewingOther, spaceOwnerId, viewerId, visibleOpenRootIds]);

  const sections = useMemo(
    () => groupSections(visibleOpen, nowMs),
    // nowMs muda a cada render de propósito: o agrupamento acompanha o relógio.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleOpen]
  );

  const sectionOf = useMemo(() => {
    const map = new Map<string, SectionKey>();
    (Object.keys(sections) as (keyof typeof sections)[]).forEach((k) => {
      sections[k].forEach((t) => map.set(t.id, k));
    });
    visibleDone.forEach((t) => map.set(t.id, "concluidas"));
    return map;
  }, [sections, visibleDone]);

  // Arrasto de TAREFAS entre/dentro de seções. A ordem manual vale na lista
  // "Minhas" (um espaço só); em "para outros"/"participo" cada item pertence
  // ao espaço de OUTRA pessoa, então ali não há arrasto.
  const dragEnabled = filter === "minhas" || viewingOther;
  const [activeTask, setActiveTask] = useState<RowTask | null>(null);
  const [overSection, setOverSection] = useState<SectionKey | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Colisão: o PONTEIRO dentro de uma área (linha ou seção-alvo) decide; sem
  // acerto direto, cai no centro mais próximo (teclado usa este caminho).
  const detectCollision: CollisionDetection = (args) => {
    const within = pointerWithin(args);
    return within.length > 0 ? within : closestCenter(args);
  };

  // Leitor de tela (pt-BR): nomeia a tarefa ou a seção sob o arrasto.
  function dndLabelOf(id: string): string {
    if (id.startsWith("sec:")) {
      return `a seção ${SECTION_TITLE[id.slice(4) as SectionKey] ?? id.slice(4)}`;
    }
    return getTask(id)?.title ?? "o item";
  }

  function resolveSection(id: string): SectionKey | null {
    if (id.startsWith("sec:")) return id.slice(4) as SectionKey;
    return sectionOf.get(id) ?? null;
  }

  function handleDragStart(e: DragStartEvent) {
    const t = visibleOpen.find((x) => x.id === e.active.id);
    setActiveTask(t ?? null);
  }

  function handleDragOver(e: DragOverEvent) {
    setOverSection(e.over ? resolveSection(String(e.over.id)) : null);
  }

  function handleDragEnd(e: DragEndEvent) {
    const task = activeTask;
    setActiveTask(null);
    setOverSection(null);
    const { active, over } = e;
    if (!task || !over) return;
    const from = sectionOf.get(String(active.id));
    const to = resolveSection(String(over.id));
    if (!from || !to) return;

    if (from === to) {
      if (String(over.id).startsWith("sec:") || over.id === active.id) return;
      const list = sections[from as keyof typeof sections] ?? [];
      const oldIndex = list.findIndex((t) => t.id === active.id);
      const newIndex = list.findIndex((t) => t.id === over.id);
      if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
      onReorder(arrayMove(list, oldIndex, newIndex).map((t) => t.id));
      return;
    }

    // Entre seções: só Hoje (prazo hoje) e Sem data (remove o prazo), só
    // tarefas abertas. O movido entra no TOPO do destino e a ordem é gravada.
    if (
      task.kind === "tarefa" &&
      (to === "hoje" || to === "semdata") &&
      DROPPABLE_SECTIONS.includes(to)
    ) {
      const dest = sections[to as "hoje" | "semdata"] ?? [];
      onDropTo(to, task.id, [
        task.id,
        ...dest.map((t) => t.id).filter((id) => id !== task.id),
      ]);
    }
  }

  // Atalhos: N foca a criação rápida; Esc fecha o painel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable);
      if (e.key === "Escape") {
        // Esc em dois estágios: com um campo em edição, o primeiro Esc é do
        // CAMPO (sai e descarta). Importante: o React delega eventos no
        // document, então o stopPropagation do campo NÃO alcança este
        // listener (mesmo nó); quem garante o estágio é esta checagem.
        if (typing) return;
        if (selectedId) onSelect(null);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      // Menu, diálogo ou popover aberto (portais marcados): atalhos globais
      // NÃO disparam — digitar num seletor não pode acionar "N" etc.
      if (document.querySelector("[data-pessoal-overlay]")) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        quickRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedId, onSelect]);

  const selectedTask = (selectedId && getTask(selectedId)) || null;
  const selectedParent =
    selectedTask?.parentId ? (getTask(selectedTask.parentId) ?? null) : null;
  // Time da empresa pode criar subtarefa na árvore (empresa da raiz).
  const selectedTreeCompany = selectedTask
    ? (selectedParent ?? selectedTask).companyId
    : null;
  const teamCanAdd =
    !!selectedTreeCompany && teamCompanyIds.includes(selectedTreeCompany);

  const [personMenu, setPersonMenu] = useState(false);
  const [personQuery, setPersonQuery] = useState("");
  const filteredPeople = personQuery.trim()
    ? people.filter((p) =>
        p.name.toLowerCase().includes(personQuery.trim().toLowerCase())
      )
    : people;

  const draggingFromSection = activeTask ? sectionOf.get(activeTask.id) : null;

  const openSectionKeys: Exclude<SectionKey, "concluidas">[] = [
    "atrasadas",
    "hoje",
    "proximas",
    "semdata",
    "lembretes",
  ];

  const empty = visibleOpen.length === 0 && visibleDone.length === 0;

  return (
    // pb-24: o fim da lista nunca fica embaixo do aviso flutuante.
    <div
      className={`mx-auto w-full pb-24 ${
        view === "tabela"
          ? "max-w-[1060px]"
          : view === "kanban"
            ? "max-w-[1400px]"
            : "max-w-[680px]"
      }`}
    >
      {/* Controles: filtro (no próprio espaço), Lista/Tabela, seletor do admin */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        {!viewingOther ? (
          <div
            className="flex items-center rounded-full bg-surface-2 p-0.5"
            role="tablist"
            aria-label="Filtro do espaço pessoal"
          >
            <FilterTab
              active={filter === "minhas"}
              onClick={() => onFilterChange("minhas")}
            >
              Minhas
            </FilterTab>
            <FilterTab
              active={filter === "para_outros"}
              onClick={() => onFilterChange("para_outros")}
            >
              Criadas para outros
            </FilterTab>
            <FilterTab
              active={filter === "participo"}
              onClick={() => onFilterChange("participo")}
            >
              Participo
            </FilterTab>
          </div>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-risd/40 bg-brand-tint px-3 py-1 text-xs font-medium text-fg">
            <UserRound size={12} aria-hidden />
            Vendo como {spaceOwnerName}
          </span>
        )}

        <div className="flex items-center gap-2">
          {/* Lista / Tabela */}
          <div
            className="flex items-center rounded-full bg-surface-2 p-0.5"
            role="group"
            aria-label="Modo de exibição"
          >
            <button
              type="button"
              aria-pressed={view === "lista"}
              aria-label="Ver em lista"
              title="Lista"
              onClick={() => setView("lista")}
              className={`rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                view === "lista"
                  ? "bg-surface text-risd shadow-sm"
                  : "text-fg-subtle hover:text-fg"
              }`}
            >
              <LayoutList size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-pressed={view === "tabela"}
              aria-label="Ver em tabela"
              title="Tabela"
              onClick={() => setView("tabela")}
              className={`rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                view === "tabela"
                  ? "bg-surface text-risd shadow-sm"
                  : "text-fg-subtle hover:text-fg"
              }`}
            >
              <Table2 size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-pressed={view === "kanban"}
              aria-label="Ver em kanban"
              title="Kanban"
              onClick={() => setView("kanban")}
              className={`rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                view === "kanban"
                  ? "bg-surface text-risd shadow-sm"
                  : "text-fg-subtle hover:text-fg"
              }`}
            >
              <Columns3 size={14} aria-hidden />
            </button>
          </div>

          {viewerIsAdmin && (
            <div className="relative">
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
                onClick={() => {
                  setPersonQuery("");
                  setPersonMenu(!personMenu);
                }}
                aria-label="Ver espaço de outra pessoa"
              >
                <UserRound size={13} aria-hidden />
                {viewingOther ? spaceOwnerName : "Meu espaço"}
                <ChevronsUpDown size={12} aria-hidden className="text-fg-subtle" />
              </button>
              <Popover
                open={personMenu}
                onClose={() => setPersonMenu(false)}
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
                <div className="max-h-64 overflow-y-auto">
                  {filteredPeople.map((p) => (
                    <PopItem
                      key={p.id}
                      onClick={() => {
                        setPersonMenu(false);
                        onPersonChange(p.id);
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
                </div>
              </Popover>
            </div>
          )}
        </div>
      </div>

      <QuickAdd
        ref={quickRef}
        people={people}
        viewerId={viewerId}
        defaultOwnerId={spaceOwnerId}
        onCreate={onQuickCreate}
      />

      {empty ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-tint text-risd">
            <ClipboardList size={26} aria-hidden />
          </span>
          <div>
            <p className="text-sm font-medium text-fg">Nada por aqui ainda.</p>
            <p className="mt-0.5 text-sm text-fg-subtle">
              {filter === "participo" && !viewingOther
                ? "Nenhuma tarefa de colega em que você participa."
                : "Escreva acima e pressione Enter para criar a primeira tarefa."}
            </p>
          </div>
          <p className="text-xs text-fg-subtle">
            Atalho:{" "}
            <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-sans text-[11px]">
              N
            </kbd>{" "}
            foca a criação rápida
          </p>
        </div>
      ) : view === "kanban" ? (
        <KanbanBoard
          open={visibleOpen}
          done={visibleDone}
          doneHasMore={doneHasMore}
          loadingMoreDone={loadingMoreDone}
          onLoadMoreDone={onLoadMoreDone}
          people={people}
          viewerId={viewerId}
          viewerIsAdmin={viewerIsAdmin}
          spaceOwnerId={spaceOwnerId}
          nowMs={nowMs}
          dragEnabled={dragEnabled}
          selectedId={selectedId}
          expandedIds={expandedIds}
          onToggleExpand={toggleExpanded}
          getTask={getTask}
          onSelect={(id) => onSelect(id)}
          onConclude={onConclude}
          onReopen={onReopen}
          onSetStatus={onSetStatus}
          onPatch={onPatch}
          onReorder={onReorder}
          onReorderSubtasks={onReorderSubtasks}
          onQuickCreate={onQuickCreate}
        />
      ) : view === "tabela" ? (
        <PersonalTableView
          openRows={visibleOpen}
          doneRows={visibleDone}
          doneHasMore={doneHasMore}
          loadingMoreDone={loadingMoreDone}
          onLoadMoreDone={onLoadMoreDone}
          people={people}
          viewerId={viewerId}
          viewerIsAdmin={viewerIsAdmin}
          nowMs={nowMs}
          selectedId={selectedId}
          expandedIds={expandedIds}
          onToggleExpand={toggleExpanded}
          getTask={getTask}
          onSelect={(id) => onSelect(id)}
          onConclude={onConclude}
          onReopen={onReopen}
          onSetStatus={onSetStatus}
          onPatch={onPatch}
        />
      ) : (
        <DndContext
          id="pessoal-tarefas"
          sensors={sensors}
          collisionDetection={detectCollision}
          // Os droppables das seções-alvo são HABILITADOS no início do
          // arrasto (disabled fora dele); sem medição contínua o dnd-kit
          // não os enxerga. As seções em si ficam sempre montadas.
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
            setOverSection(null);
          }}
        >
          <div className="mt-4 space-y-5">
            {openSectionKeys.map((key) => {
              const tasks = sections[key];
              const isDropTarget =
                activeTask !== null &&
                activeTask.kind === "tarefa" &&
                DROPPABLE_SECTIONS.includes(key) &&
                draggingFromSection !== key;
              // As seções-alvo (Hoje, Sem data) ficam SEMPRE na tela, mesmo
              // vazias: NADA pode montar nem mudar de altura quando o arrasto
              // começa, senão a lista desloca e a cópia descola do cursor.
              if (tasks.length === 0 && !DROPPABLE_SECTIONS.includes(key))
                return null;
              return (
                <PersonalSection
                  key={key}
                  sectionKey={key}
                  tasks={tasks}
                  nowMs={nowMs}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  spaceOwnerId={spaceOwnerId}
                  sortable={dragEnabled}
                  droppable={isDropTarget}
                  highlight={isDropTarget && overSection === key}
                  dropHint={
                    key === "hoje"
                      ? "Soltar para marcar para hoje"
                      : "Soltar para tirar o prazo"
                  }
                  emptyHint={
                    key === "hoje"
                      ? "Nada para hoje"
                      : key === "semdata"
                        ? "Nenhuma tarefa sem data"
                        : undefined
                  }
                  selectedId={selectedId}
                  expandedIds={expandedIds}
                  onToggleExpand={toggleExpanded}
                  onOpenItem={(id) => onSelect(id)}
                  onConclude={onConclude}
                  onReopen={onReopen}
                />
              );
            })}

            {visibleDone.length > 0 && (
              <PersonalSection
                sectionKey="concluidas"
                tasks={visibleDone}
                countLabel={`${visibleDone.length}${doneHasMore ? "+" : ""}`}
                nowMs={nowMs}
                viewerId={viewerId}
                viewerIsAdmin={viewerIsAdmin}
                spaceOwnerId={spaceOwnerId}
                sortable={false}
                droppable={false}
                selectedId={selectedId}
                expandedIds={expandedIds}
                onToggleExpand={toggleExpanded}
                onOpenItem={(id) => onSelect(id)}
                onConclude={onConclude}
                onReopen={onReopen}
                footer={
                  doneHasMore ? (
                    <button
                      type="button"
                      className={`${btnSecondary} mt-2 w-full`}
                      disabled={loadingMoreDone}
                      onClick={onLoadMoreDone}
                    >
                      {loadingMoreDone ? "Carregando..." : "Ver mais"}
                    </button>
                  ) : undefined
                }
              />
            )}
          </div>

          {/* Portal no body: o overlay usa position:fixed, e QUALQUER ancestral
              com transform/filter (ex.: animação de entrada do <main>) vira o
              containing block e desloca a cópia para longe do cursor. */}
          {typeof document !== "undefined" &&
            createPortal(
              <DragOverlay dropAnimation={reduced ? null : undefined}>
                {activeTask && (
                  <div className="flex items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg shadow-pop">
                    <span className="h-[19px] w-[19px] rounded-full border-2 border-line-strong" />
                    <span className="truncate">{activeTask.title}</span>
                  </div>
                )}
              </DragOverlay>,
              document.body
            )}
        </DndContext>
      )}

      {selectedTask && (
        <PersonalDetailPanel
          key={selectedTask.id}
          task={selectedTask}
          parentTask={selectedParent}
          detail={detail}
          companies={companies}
          people={people}
          viewerId={viewerId}
          viewerIsAdmin={viewerIsAdmin}
          teamCanAdd={teamCanAdd}
          nowMs={nowMs}
          saving={saving}
          onClose={() => onSelect(null)}
          onConclude={() => onConclude(selectedTask.id)}
          onReopen={() => onReopen(selectedTask.id)}
          onCancelTask={(reason) => onCancelTask(selectedTask.id, reason)}
          onPatch={(patch) => onPatch(selectedTask.id, patch)}
          onSetStatus={(status) => onSetStatus(selectedTask.id, status)}
          onOpenTask={(id) => onSelect(id)}
          onConcludeTask={onConclude}
          onReopenTask={onReopen}
          onAddSubtask={(input) => onAddSubtask(selectedTask.id, input)}
          onReorderSubtasks={(ids) => onReorderSubtasks(selectedTask.id, ids)}
          onItemToggle={onItemToggle}
          onItemUpdate={onItemUpdate}
          onItemDelete={onItemDelete}
          onItemAdd={onItemAdd}
          onItemRetry={onItemRetry}
          onItemReorder={onItemReorder}
          failedItemIds={failedItemIds}
        />
      )}
    </div>
  );
}

function FilterTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`select-none rounded-full px-3 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
        active ? "bg-surface text-risd shadow-sm" : "text-fg-muted hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}
