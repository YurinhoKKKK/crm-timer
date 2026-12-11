"use client";

import { type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { ChevronRight } from "lucide-react";
import PersonalRow, { SubtaskLine } from "@/components/personal/PersonalRow";
import { useStoredFlag } from "@/components/personal/hooks";
import {
  SECTION_TITLE,
  type RowTask,
  type SectionKey,
} from "@/lib/personal-format";

// Seção recolhível da lista (Hoje, Atrasadas, Próximas, Sem data, Lembretes,
// Concluídas): cabeçalho discreto com contagem, linhas ordenáveis e, quando a
// seção aceita receber uma tarefa arrastada (Hoje, Sem data), o realce de
// destino durante o arrasto.
//
// REGRA DE OURO do arrasto: NADA aqui muda de altura quando ele começa. O
// DragOverlay ancora na posição medida do item; qualquer elemento que monta
// ou cresce nesse instante empurra a lista e descola a cópia do cursor. Por
// isso o realce de destino é SÓ cor (na própria seção) e a linha de seção
// vazia tem altura fixa, trocando apenas texto e cor durante o arrasto.

export default function PersonalSection({
  sectionKey,
  tasks,
  countLabel,
  nowMs,
  viewerId,
  viewerIsAdmin,
  spaceOwnerId,
  sortable,
  droppable,
  highlight = false,
  dropHint,
  emptyHint,
  selectedId,
  expandedIds,
  onToggleExpand,
  onOpenItem,
  onConclude,
  onReopen,
  footer,
}: {
  sectionKey: SectionKey;
  tasks: RowTask[];
  // Contagem exibida (Concluídas usa "50+" quando há mais páginas).
  countLabel?: string;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  spaceOwnerId: string;
  sortable: boolean;
  // Aceita soltar a tarefa que está sendo arrastada agora (Hoje, Sem data,
  // vinda de outra seção). Decidido pela tela, que conhece o arrasto ativo.
  droppable: boolean;
  // O arrasto está em cima desta seção (realce de destino).
  highlight?: boolean;
  // Texto do realce de destino ("Soltar para marcar para hoje").
  dropHint?: string;
  // Linha compacta mostrada quando a seção está vazia ("Nada para hoje").
  // Presente = a seção fica SEMPRE visível, mesmo sem tarefas, com a mesma
  // altura antes e durante o arrasto.
  emptyHint?: string;
  selectedId: string | null;
  // Mães com subtarefas EXPANDIDAS (lembrado pela tela em localStorage).
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  onOpenItem: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  footer?: ReactNode;
}) {
  const [collapsed, setCollapsed] = useStoredFlag(
    `crm:pessoal:sec:${sectionKey}`,
    sectionKey === "concluidas"
  );
  const { setNodeRef } = useDroppable({
    id: `sec:${sectionKey}`,
    disabled: !droppable,
  });

  return (
    // Realce de destino: SÓ cor (nunca tamanho) na própria seção, inclusive
    // recolhida (o cabeçalho ganha o anel e o drop funciona do mesmo jeito).
    <section
      ref={setNodeRef}
      className={`rounded-xl transition-colors motion-reduce:transition-none ${
        highlight ? "bg-brand-tint/60 ring-2 ring-risd/40" : ""
      }`}
    >
      <button
        type="button"
        className="mb-0.5 flex w-full select-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-surface-2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
        onClick={() => setCollapsed(!collapsed)}
        aria-expanded={!collapsed}
      >
        <ChevronRight
          size={13}
          aria-hidden
          className={`text-fg-subtle transition-transform duration-150 motion-reduce:transition-none ${
            collapsed ? "" : "rotate-90"
          }`}
        />
        <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-fg-muted">
          {SECTION_TITLE[sectionKey]}
        </span>
        <span className="text-[11px] tabular-nums text-fg-subtle">
          {countLabel ?? tasks.length}
        </span>
      </button>

      {!collapsed && (
        <SortableContext
          items={tasks.map((t) => t.id)}
          strategy={verticalListSortingStrategy}
          disabled={!sortable}
        >
          <div className="space-y-px">
            {tasks.map((t) => (
              <div key={t.id}>
                <PersonalRow
                  task={t}
                  nowMs={nowMs}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  spaceOwnerId={spaceOwnerId}
                  sortable={sortable}
                  selected={selectedId === t.id}
                  expanded={expandedIds.has(t.id)}
                  onToggleExpand={
                    t.subtasks.length > 0 ? () => onToggleExpand(t.id) : undefined
                  }
                  onOpenParent={
                    t.parentId ? () => onOpenItem(t.parentId!) : undefined
                  }
                  onOpen={() => onOpenItem(t.id)}
                  onConclude={() => onConclude(t.id)}
                  onReopen={() => onReopen(t.id)}
                />
                {t.subtasks.length > 0 && expandedIds.has(t.id) && (
                  <div className="space-y-px pb-1">
                    {t.subtasks.map((s) => (
                      <SubtaskLine
                        key={s.id}
                        sub={s}
                        mother={t}
                        nowMs={nowMs}
                        viewerId={viewerId}
                        viewerIsAdmin={viewerIsAdmin}
                        selected={selectedId === s.id}
                        onOpen={() => onOpenItem(s.id)}
                        onConclude={() => onConclude(s.id)}
                        onReopen={() => onReopen(s.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </SortableContext>
      )}

      {/* Seção vazia: linha compacta de ALTURA FIXA, presente antes, durante
          e depois do arrasto; só o texto e a cor mudam com o arrasto ativo. */}
      {!collapsed && tasks.length === 0 && emptyHint && (
        <p
          className={`flex h-9 items-center justify-center rounded-xl border border-dashed px-3 text-xs transition-colors motion-reduce:transition-none ${
            highlight
              ? "border-risd/60 text-risd"
              : droppable
                ? "border-line text-fg-subtle"
                : "border-line/60 text-fg-subtle/80"
          }`}
        >
          {droppable ? (dropHint ?? "Soltar aqui") : emptyHint}
        </p>
      )}

      {!collapsed && footer}
    </section>
  );
}
