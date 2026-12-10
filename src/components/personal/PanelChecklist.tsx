"use client";

import { useEffect, useRef, useState } from "react";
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
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  Check,
  CircleAlert,
  Eye,
  EyeOff,
  GripVertical,
  Plus,
  Trash2,
} from "lucide-react";
import { useReducedMotion, useStoredFlag } from "@/components/personal/hooks";
import {
  dndAnnouncementsPtBr,
  dndInstructionsPtBr,
} from "@/components/personal/dnd-a11y";

// Checklist do painel de detalhes: checkbox estilizado, Enter cria o próximo
// item, Backspace em item vazio apaga, clique no texto edita, alça de arrasto,
// lixeira só no hover, barra de progresso no topo e "ocultar concluídos".

export type ChecklistItem = {
  id: string;
  content: string;
  done: boolean;
  // A gravação deste item falhou (fila otimista): mostra o erro com "Tentar
  // de novo" no lugar das ações normais.
  failed?: boolean;
};

export default function PanelChecklist({
  items,
  canEdit,
  onToggle,
  onUpdate,
  onDelete,
  onAdd,
  onRetry,
  onReorder,
}: {
  items: ChecklistItem[];
  canEdit: boolean;
  onToggle: (id: string, done: boolean) => void;
  onUpdate: (id: string, content: string) => void;
  onDelete: (id: string) => void;
  // Cria após o item indicado (null = no fim). O pai insere na hora (otimista)
  // e grava numa fila em ordem; digitar rápido nunca bloqueia nem perde texto.
  // Devolve o id (de cliente, estável) do item criado.
  onAdd: (content: string, afterId: string | null) => string | null;
  // Tenta gravar de novo um item que falhou.
  onRetry: (id: string) => void;
  onReorder: (ids: string[]) => void;
}) {
  const reduced = useReducedMotion();
  const [hideDone, setHideDone] = useStoredFlag("crm:pessoal:ocultar-concluidos", false);
  // Rascunho local: um item novo sendo digitado (ainda não existe no banco).
  // O Esc descarta via ref: um blur disparado na sequência leria o estado
  // ainda não restaurado e criaria o item descartado.
  const [draftAfter, setDraftAfter] = useState<string | null | false>(false);
  const [draftText, setDraftText] = useState("");
  const draftRef = useRef<HTMLInputElement>(null);
  const draftDiscardRef = useRef(false);

  // Rascunho aberto: o PRIMEIRO Esc é dele, sempre — fecha só o campo
  // (vazio ou não), nunca o painel. Em captura no document porque o campo
  // pode remontar (ao seguir um item recém-criado) e perder o foco por um
  // instante; aí o Esc cairia no listener global, que fecharia o painel.
  useEffect(() => {
    if (draftAfter === false) return;
    // Rascunho novo: a guarda de descarte volta ao zero (o Esc desmonta o
    // campo sem blur, e a guarda armada engoliria a gravação do próximo).
    draftDiscardRef.current = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      draftDiscardRef.current = true;
      setDraftText("");
      setDraftAfter(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [draftAfter]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const done = items.filter((i) => i.done).length;
  const visible = hideDone ? items.filter((i) => !i.done) : items;

  function commitDraft(keepGoing: boolean) {
    const text = draftText.trim();
    const after = draftAfter === false ? null : draftAfter;
    if (text) {
      const createdId = onAdd(text, after);
      setDraftText("");
      if (!keepGoing) setDraftAfter(false);
      // seguir criando: no fim da lista o rascunho continua no fim; no meio,
      // ele passa a seguir o recém-criado (a ordem de digitação vale).
      else if (after !== null && createdId) setDraftAfter(createdId);
    } else {
      setDraftText("");
      setDraftAfter(false);
    }
  }

  function handleDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = items.findIndex((i) => i.id === active.id);
    const to = items.findIndex((i) => i.id === over.id);
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(items, from, to).map((i) => i.id));
  }

  const draftInput = (
    <div className="flex items-center gap-2 py-1 pl-7">
      <span
        aria-hidden
        className="h-[18px] w-[18px] shrink-0 rounded-md border-2 border-line"
      />
      <input
        ref={draftRef}
        autoFocus
        value={draftText}
        onChange={(e) => setDraftText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitDraft(true);
          } else if (e.key === "Escape") {
            // Primeiro Esc: só sai do campo (descarta o texto não confirmado);
            // o painel só fecha num segundo Esc (listener global ignora Esc
            // com campo focado).
            e.preventDefault();
            e.stopPropagation();
            draftDiscardRef.current = true;
            setDraftText("");
            setDraftAfter(false);
          } else if (e.key === "Backspace" && draftText === "") {
            e.preventDefault();
            setDraftAfter(false);
          }
        }}
        onBlur={() => {
          if (draftDiscardRef.current) {
            draftDiscardRef.current = false;
            return;
          }
          commitDraft(false);
        }}
        placeholder="Novo item"
        aria-label="Novo item da checklist"
        className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
      />
    </div>
  );

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-fg-muted">
          Checklist{" "}
          <span className="font-normal normal-case tracking-normal text-fg-subtle tabular-nums">
            {done}/{items.length}
          </span>
        </p>
        {items.some((i) => i.done) && (
          <button
            type="button"
            className="flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-fg-subtle transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            onClick={() => setHideDone(!hideDone)}
            aria-pressed={hideDone}
          >
            {hideDone ? <Eye size={12} aria-hidden /> : <EyeOff size={12} aria-hidden />}
            {hideDone ? "Mostrar concluídos" : "Ocultar concluídos"}
          </button>
        )}
      </div>

      {items.length > 0 && (
        <div className="mb-2 h-1 overflow-hidden rounded-full bg-line">
          <div
            className="h-full rounded-full bg-risd transition-all duration-200 motion-reduce:transition-none"
            style={{ width: `${items.length ? Math.round((done / items.length) * 100) : 0}%` }}
          />
        </div>
      )}

      <DndContext
        id="pessoal-checklist"
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        accessibility={{
          screenReaderInstructions: dndInstructionsPtBr,
          announcements: dndAnnouncementsPtBr(
            (id) => items.find((i) => i.id === id)?.content ?? "o item"
          ),
        }}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={visible.map((i) => i.id)}
          strategy={verticalListSortingStrategy}
          disabled={!canEdit}
        >
          <div role="list">
            {visible.map((item) => (
              <div key={item.id}>
                <ChecklistRow
                  item={item}
                  canEdit={canEdit}
                  reduced={reduced}
                  onToggle={(v) => onToggle(item.id, v)}
                  onUpdate={(text) => onUpdate(item.id, text)}
                  onDelete={() => onDelete(item.id)}
                  onRetry={() => onRetry(item.id)}
                  onEnterBelow={() => {
                    setDraftText("");
                    setDraftAfter(item.id);
                  }}
                />
                {/* rascunho logo abaixo do item de origem */}
                {canEdit && draftAfter === item.id && draftInput}
              </div>
            ))}
            {/* rascunho no fim (vindo do botão "Adicionar item") */}
            {canEdit && draftAfter === null && draftInput}
          </div>
        </SortableContext>
      </DndContext>

      {canEdit && draftAfter === false && (
        <button
          type="button"
          className="mt-0.5 flex items-center gap-2 rounded-lg px-1.5 py-1.5 text-sm text-fg-subtle transition hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          onClick={() => {
            setDraftText("");
            setDraftAfter(null);
          }}
        >
          <Plus size={15} aria-hidden />
          Adicionar item
        </button>
      )}
    </div>
  );
}

function ChecklistRow({
  item,
  canEdit,
  reduced,
  onToggle,
  onUpdate,
  onDelete,
  onRetry,
  onEnterBelow,
}: {
  item: ChecklistItem;
  canEdit: boolean;
  reduced: boolean;
  onToggle: (done: boolean) => void;
  onUpdate: (content: string) => void;
  onDelete: () => void;
  onRetry: () => void;
  onEnterBelow: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.content);
  // Esc descarta via ref: um blur na sequência não pode gravar o texto velho.
  const editDiscardRef = useRef(false);

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled: !canEdit || item.failed });

  function saveEdit(thenBelow: boolean) {
    const t = text.trim();
    setEditing(false);
    if (t && t !== item.content) onUpdate(t);
    else setText(item.content);
    if (thenBelow) onEnterBelow();
  }

  // O arrasto também pode COMEÇAR em qualquer área não interativa da linha
  // (não só na alça): quem pega rápido com o mouse não erra o alvo. Botões e
  // campos internos ficam de fora para clique continuar sendo clique.
  const rowPointerDown =
    canEdit && listeners?.onPointerDown
      ? (e: React.PointerEvent) => {
          if ((e.target as HTMLElement).closest("button,input,a")) return;
          (listeners.onPointerDown as (ev: React.PointerEvent) => void)(e);
        }
      : undefined;

  return (
    <div
      ref={setNodeRef}
      role="listitem"
      onPointerDown={rowPointerDown}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: reduced ? undefined : transition,
      }}
      className={`group/item flex select-none items-center gap-2 rounded-lg py-1 pr-1 transition-colors motion-reduce:transition-none ${
        isDragging ? "z-10 bg-surface shadow-pop" : "hover:bg-surface-2/50"
      }`}
    >
      {canEdit && !item.failed ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Arrastar item ${item.content}`}
          title="Arrastar para reordenar"
          className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-fg-subtle opacity-50 transition hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd active:cursor-grabbing group-hover/item:opacity-100"
        >
          <GripVertical size={13} aria-hidden />
        </button>
      ) : (
        <span className="w-5 shrink-0" aria-hidden />
      )}

      <button
        type="button"
        disabled={!canEdit || item.failed}
        role="checkbox"
        aria-checked={item.done}
        aria-label={`Marcar ${item.content}`}
        onClick={() => onToggle(!item.done)}
        className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border-2 transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
          item.done
            ? "border-risd bg-risd text-white"
            : "border-line-strong text-transparent hover:border-risd"
        } ${!canEdit || item.failed ? "cursor-default opacity-60" : ""}`}
      >
        <Check size={11} strokeWidth={3.5} aria-hidden />
      </button>

      {editing ? (
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              saveEdit(true);
            } else if (e.key === "Escape") {
              // Primeiro Esc sai da edição descartando; o painel só fecha num
              // segundo Esc (listener global ignora Esc com campo focado).
              e.preventDefault();
              e.stopPropagation();
              editDiscardRef.current = true;
              setText(item.content);
              setEditing(false);
            } else if (e.key === "Backspace" && text === "") {
              e.preventDefault();
              setEditing(false);
              onDelete();
            }
          }}
          onBlur={() => {
            if (editDiscardRef.current) {
              editDiscardRef.current = false;
              return;
            }
            saveEdit(false);
          }}
          aria-label="Editar item"
          className="min-w-0 flex-1 bg-transparent text-sm text-fg focus:outline-none"
        />
      ) : (
        <button
          type="button"
          disabled={!canEdit || item.failed}
          className={`min-w-0 flex-1 truncate rounded px-0.5 text-left text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
            item.done ? "text-fg-subtle line-through" : "text-fg"
          } ${canEdit && !item.failed ? "cursor-text" : "cursor-default"}`}
          onClick={() => {
            if (!canEdit || item.failed) return;
            setText(item.content);
            setEditing(true);
          }}
        >
          {item.content}
        </button>
      )}

      {item.failed ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <CircleAlert size={14} aria-hidden className="text-red-500" />
          <button
            type="button"
            className="rounded px-1.5 py-0.5 text-xs font-medium text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:text-red-400 dark:hover:bg-red-500/10"
            title="A gravação falhou. Tentar de novo"
            onClick={onRetry}
          >
            Tentar de novo
          </button>
        </span>
      ) : (
        canEdit &&
        !editing && (
          <button
            type="button"
            aria-label={`Apagar item ${item.content}`}
            title="Apagar item"
            onClick={onDelete}
            className="shrink-0 rounded p-1 text-fg-subtle opacity-0 transition hover:text-red-500 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 group-hover/item:opacity-100"
          >
            <Trash2 size={14} aria-hidden />
          </button>
        )
      )}
    </div>
  );
}
