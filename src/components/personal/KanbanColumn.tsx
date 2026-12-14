"use client";

import { useRef, useState, type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { ChevronRight, Plus } from "lucide-react";
import Avatar from "@/components/Avatar";
import KanbanCard from "@/components/personal/KanbanCard";
import { shortPersonName } from "@/lib/person-name";
import type { RowTask } from "@/lib/personal-format";
import type { KanbanColumnDef, KanbanGroupBy } from "@/lib/personal-kanban";

// Coluna do Kanban: cabeçalho com cor, contagem e "+" (criação rápida já com
// o valor da coluna), corpo com rolagem vertical própria e os cartões numa
// SortableContext. Largura fixa; em tela estreita cada coluna ocupa quase a
// tela (snap). REGRA DE OURO do arrasto, herdada da lista: nada muda de
// altura quando ele começa — realce de destino é só cor, e o aviso de recusa
// é um balão ABSOLUTO (fora do fluxo). A coluna Concluída abre recolhida:
// vira uma tira estreita que continua aceitando soltar.

export default function KanbanColumn({
  col,
  groupBy,
  nowMs,
  viewerId,
  viewerIsAdmin,
  spaceOwnerId,
  showDone,
  countLabel,
  highlight,
  refuseReason,
  collapsed = false,
  onToggleCollapsed,
  selectedId,
  expandedIds,
  onToggleExpand,
  getTask,
  draggableOf,
  onSelect,
  onConclude,
  onReopen,
  onReorderSubtasks,
  onCreate,
  footer,
}: {
  col: KanbanColumnDef;
  groupBy: KanbanGroupBy;
  nowMs: number;
  viewerId: string;
  viewerIsAdmin: boolean;
  spaceOwnerId: string;
  showDone: boolean;
  // Contagem exibida (Concluída usa "50+" quando há mais páginas).
  countLabel?: string;
  // Destino do arrasto atual: aceita (cor da marca) ou recusa (aviso).
  highlight: "ok" | "refuse" | null;
  refuseReason: string | null;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  selectedId: string | null;
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  getTask: (id: string) => RowTask | undefined;
  draggableOf: (t: RowTask) => boolean;
  onSelect: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onReorderSubtasks: (motherId: string, ids: string[]) => void;
  onCreate: (title: string) => void;
  footer?: ReactNode;
}) {
  const { setNodeRef } = useDroppable({ id: `col:${col.key}` });
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const total = col.live.length + col.closed.length;
  const ring =
    highlight === "ok"
      ? "ring-2 ring-risd/50 bg-brand-tint/50"
      : highlight === "refuse"
        ? "ring-2 ring-red-400/60"
        : "";

  function submitDraft() {
    const t = draft.trim();
    if (!t) return;
    onCreate(t);
    setDraft("");
    inputRef.current?.focus();
  }

  // Concluída recolhida: tira estreita, clicável, que continua recebendo.
  if (col.collapsible && collapsed) {
    return (
      <section
        ref={setNodeRef}
        className={`flex min-h-[220px] w-10 shrink-0 snap-center flex-col items-center rounded-2xl border border-line/60 bg-surface-2/50 py-2 transition-colors motion-reduce:transition-none ${ring}`}
      >
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={false}
          title={`Expandir ${col.title}`}
          className="flex h-full w-full flex-col items-center gap-2 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
        >
          <ChevronRight size={13} aria-hidden className="text-fg-subtle" />
          <span
            aria-hidden
            className={`h-2 w-2 shrink-0 rounded-full ${col.dot}`}
          />
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-fg-muted [writing-mode:vertical-rl]">
            {col.title}
          </span>
          <span className="text-[11px] tabular-nums text-fg-subtle">
            {countLabel ?? total}
          </span>
        </button>
      </section>
    );
  }

  return (
    <section
      ref={setNodeRef}
      aria-label={`Coluna ${col.title}`}
      className={`relative flex max-h-[calc(100dvh-16.5rem)] w-[82vw] shrink-0 snap-center flex-col rounded-2xl border border-line/60 bg-surface-2/50 sm:w-[288px] ${ring} transition-colors motion-reduce:transition-none`}
    >
      {/* cabeçalho */}
      <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-2.5">
        {col.person ? (
          <Avatar
            name={col.person.name ?? "?"}
            url={col.person.avatarUrl}
            size={18}
          />
        ) : (
          <span
            aria-hidden
            className={`h-2 w-2 shrink-0 rounded-full ${col.dot}`}
          />
        )}
        <span
          className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-[0.12em] text-fg-muted"
          title={col.title}
        >
          {col.person ? shortPersonName(col.person.name) : col.title}
          {col.person?.id === viewerId && (
            <span className="font-normal normal-case tracking-normal text-fg-subtle">
              {" "}
              (eu)
            </span>
          )}
        </span>
        <span className="text-[11px] tabular-nums text-fg-subtle">
          {countLabel ?? total}
        </span>
        <span className="flex-1" />
        {col.collapsible && onToggleCollapsed && (
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-expanded
            title={`Recolher ${col.title}`}
            className="flex h-6 w-6 items-center justify-center rounded-full text-fg-subtle transition hover:bg-surface hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            <ChevronRight size={13} aria-hidden className="rotate-90" />
          </button>
        )}
        {col.canCreate ? (
          <button
            type="button"
            onClick={() => {
              setComposing(true);
              requestAnimationFrame(() => inputRef.current?.focus());
            }}
            aria-label={`Criar tarefa em ${col.title}`}
            title={`Criar em ${col.title}`}
            className="flex h-6 w-6 items-center justify-center rounded-full text-fg-subtle transition hover:bg-surface hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            <Plus size={14} aria-hidden />
          </button>
        ) : (
          // Sem "+" nem botão de recolher (Lembretes, Atrasadas, Cancelada):
          // o espaço fica reservado para o cabeçalho ter a MESMA altura e o
          // mesmo alinhamento das outras colunas.
          !(col.collapsible && onToggleCollapsed) && (
            <span aria-hidden className="h-6 w-6 shrink-0" />
          )
        )}
      </div>

      {/* criação rápida da coluna */}
      {composing && (
        <div className="px-2 pb-1.5">
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitDraft();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDraft("");
                setComposing(false);
              }
            }}
            onBlur={() => {
              if (!draft.trim()) setComposing(false);
            }}
            placeholder={`Nova tarefa em ${col.title}`}
            aria-label={`Nova tarefa em ${col.title}`}
            className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd/25"
          />
          <p className="mt-0.5 px-1 text-[10px] text-fg-subtle">
            Enter cria na coluna; Esc fecha
          </p>
        </div>
      )}

      {/* corpo com rolagem própria */}
      <div className="min-h-[56px] flex-1 space-y-2 overflow-y-auto overscroll-contain px-2 pb-2 pt-0.5">
        <SortableContext
          items={col.live.map((t) => t.id)}
          strategy={verticalListSortingStrategy}
        >
          {col.live.map((t) => (
            <KanbanCard
              key={t.id}
              task={t}
              groupBy={groupBy}
              nowMs={nowMs}
              viewerId={viewerId}
              viewerIsAdmin={viewerIsAdmin}
              spaceOwnerId={spaceOwnerId}
              mother={t.parentId ? getTask(t.parentId) : undefined}
              draggable={draggableOf(t)}
              selected={selectedId === t.id}
              expanded={expandedIds.has(t.id)}
              showDone={showDone}
              onToggleExpand={
                t.subtasks.length > 0 ? () => onToggleExpand(t.id) : undefined
              }
              onOpen={() => onSelect(t.id)}
              onOpenParent={
                t.parentId ? () => onSelect(t.parentId!) : undefined
              }
              onConclude={onConclude}
              onReopen={onReopen}
              onOpenTask={onSelect}
              onReorderSubtasks={(ids) => onReorderSubtasks(t.id, ids)}
            />
          ))}
        </SortableContext>

        {col.closed.map((t) => (
          <div key={t.id} className="opacity-75">
            <KanbanCard
              task={t}
              groupBy={groupBy}
              nowMs={nowMs}
              viewerId={viewerId}
              viewerIsAdmin={viewerIsAdmin}
              spaceOwnerId={spaceOwnerId}
              mother={t.parentId ? getTask(t.parentId) : undefined}
              draggable={draggableOf(t)}
              selected={selectedId === t.id}
              expanded={expandedIds.has(t.id)}
              showDone={showDone}
              onToggleExpand={
                t.subtasks.length > 0 ? () => onToggleExpand(t.id) : undefined
              }
              onOpen={() => onSelect(t.id)}
              onOpenParent={
                t.parentId ? () => onSelect(t.parentId!) : undefined
              }
              onConclude={onConclude}
              onReopen={onReopen}
              onOpenTask={onSelect}
              onReorderSubtasks={(ids) => onReorderSubtasks(t.id, ids)}
            />
          </div>
        ))}

        {/* estado vazio de ALTURA FIXA: presente antes e durante o arrasto */}
        {total === 0 && !composing && (
          <p
            className={`flex h-9 items-center justify-center rounded-xl border border-dashed px-3 text-center text-xs transition-colors motion-reduce:transition-none ${
              highlight === "ok"
                ? "border-risd/60 text-risd"
                : "border-line text-fg-subtle"
            }`}
          >
            {highlight === "ok"
              ? "Solte aqui"
              : col.canCreate
                ? "Nada aqui. Crie no +"
                : "Nada aqui"}
          </p>
        )}

        {footer}
      </div>

      {/* recusa durante o arrasto: balão absoluto, fora do fluxo */}
      {highlight === "refuse" && refuseReason && (
        <p className="pointer-events-none absolute inset-x-2 bottom-2 z-10 rounded-lg border border-red-300/60 bg-surface px-2 py-1.5 text-center text-xs font-medium text-red-600 shadow-pop dark:border-red-500/40 dark:text-red-400">
          {refuseReason}
        </p>
      )}
    </section>
  );
}
