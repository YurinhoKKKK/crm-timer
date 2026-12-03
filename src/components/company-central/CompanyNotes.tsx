"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import PeriodPicker from "@/components/PeriodPicker";
import { resolvePeriodValue, type PeriodConfig } from "@/lib/period";
import AttachmentList from "@/components/rich-text/Attachments";
import type { CompanyNoteView, NoteAttachmentMeta } from "@/lib/notes";
import type { NoteArea } from "@/lib/types";
import { NOTE_AREAS, lockedAreasForOrigin } from "@/lib/note-areas";
import { createClient } from "@/lib/supabase-browser";
import { syncMentions } from "@/lib/mention-actions";
import { shortPersonNameMap } from "@/lib/person-name";
import ConfirmDialog from "@/components/ConfirmDialog";
import Lightbox from "@/components/Lightbox";
import Avatar from "@/components/Avatar";
import NoteBody from "./NoteBody";
import AreaChips from "./AreaChips";
import NoteRepliesSection from "@/components/replies/NoteRepliesSection";
import { TASK_READONLY_TITLE } from "@/components/rich-text/useTaskCheckboxes";
import { toggleNoteCheckbox } from "@/components/rich-text/task-checkbox-actions";
import {
  FilterBar,
  SearchBox,
  SelectFilter,
  EmptyState,
  ShowMore,
  usePaged,
  norm,
} from "@/components/ListControls";
import { btnPrimary } from "@/lib/ui";

// O editor (TipTap) só entra no bundle quando alguém cria/edita.
const NoteEditor = dynamic(() => import("./NoteEditor"), {
  ssr: false,
  loading: () => (
    <div className="rounded-xl border border-line bg-surface p-6 text-sm text-fg-subtle shadow-card">
      Carregando editor…
    </div>
  ),
});

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Texto puro da anotação (para a busca por conteúdo).
function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ");
}

type SortKey = "recentes" | "antigas";

// Seletor de período das Atualizações. Params namespaced (n*) para coexistir na
// MESMA URL com o filtro da "Visão geral" (periodo/de/ate) sem se atropelarem.
// Padrão = Tudo (antes era "Qualquer data"). Filtra client-side por created_at.
const NOTES_PERIOD_CONFIG: PeriodConfig = {
  barShortcuts: ["ontem", "hoje", "tudo"],
  popoverShortcuts: ["7d", "30d", "este_mes", "mes_passado"],
  default: "tudo",
  params: { periodo: "nperiodo", de: "nde", ate: "nate", mes: "nmes" },
};

// Data BRT (YYYY-MM-DD) de um timestamp ISO — para comparar com start/end (datas
// puras BRT) por string, sem depender do fuso do navegador.
function brtDateOf(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

// Seção de anotações da empresa (passo 24): busca por conteúdo/autor, filtros
// (autor, período, visibilidade, anexo/imagem), ordenação e paginação; textos
// longos retraídos; imagens ampliam em lightbox; documentos anexos com
// baixar/abrir. CRUD conforme permissão — cada um edita/exclui as próprias;
// admin, qualquer uma (a RLS cn_* garante isso no banco, aqui é só a interface).
export default function CompanyNotes({
  companyId,
  userId,
  isAdmin,
  notes,
  readOnly = false,
}: {
  companyId: string;
  userId: string;
  isAdmin: boolean;
  notes: CompanyNoteView[];
  // Cargo CS: lê todas as Atualizações, sem criar, editar, excluir ou responder.
  readOnly?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CompanyNoteView | null>(null);
  const [lightbox, setLightbox] = useState<{
    images: string[];
    index: number;
  } | null>(null);

  const [query, setQuery] = useState("");
  const [author, setAuthor] = useState("");
  const [area, setArea] = useState("");
  const [visibility, setVisibility] = useState("");
  const [has, setHas] = useState("");
  const [sort, setSort] = useState<SortKey>("recentes");

  // Período (URL namespaced n*). Resolve client-side; filtra as notas por data.
  const periodValue = useMemo(
    () =>
      resolvePeriodValue(
        {
          nperiodo: searchParams.get("nperiodo") ?? undefined,
          nde: searchParams.get("nde") ?? undefined,
          nate: searchParams.get("nate") ?? undefined,
          nmes: searchParams.get("nmes") ?? undefined,
        },
        NOTES_PERIOD_CONFIG
      ),
    [searchParams]
  );

  // Nome curto por autor (primeiro + último, desempatado entre os autores da
  // lista); o nome completo segue no title e no filtro de autor.
  const authorShortNames = useMemo(
    () =>
      shortPersonNameMap(
        notes.map((n) => ({ id: n.authorId, name: n.authorName }))
      ),
    [notes]
  );

  // Pré-processa uma vez por carga: texto puro para busca + flags de conteúdo.
  const enriched = useMemo(
    () =>
      notes.map((n) => ({
        note: n,
        text: norm(`${stripTags(n.contentHtml)} ${n.authorName}`),
        hasImage: /<img[\s>]/i.test(n.contentHtml),
      })),
    [notes]
  );

  const authors = useMemo(
    () =>
      Array.from(new Set(notes.map((n) => n.authorName))).sort((a, b) =>
        a.localeCompare(b, "pt-BR")
      ),
    [notes]
  );

  const filtered = useMemo(() => {
    const q = norm(query.trim());
    const { start, end } = periodValue;
    const out = enriched
      .filter(({ note: n, text, hasImage }) => {
        if (q && !text.includes(q)) return false;
        if (author && n.authorName !== author) return false;
        if (area === "__none__" && n.areas.length > 0) return false;
        if (area && area !== "__none__" && !n.areas.includes(area as NoteArea))
          return false;
        if (start || end) {
          const d = brtDateOf(n.createdAtISO);
          if (start && d < start) return false;
          if (end && d > end) return false;
        }
        if (visibility === "cliente" && !n.visibleToClient) return false;
        if (visibility === "interna" && n.visibleToClient) return false;
        if (has === "anexo" && n.attachments.length === 0) return false;
        if (has === "imagem" && !hasImage) return false;
        return true;
      })
      .map(({ note }) => note);
    out.sort((a, b) => {
      const cmp = a.createdAtISO.localeCompare(b.createdAtISO);
      return sort === "antigas" ? cmp : -cmp;
    });
    return out;
  }, [enriched, query, author, area, periodValue, visibility, has, sort]);

  const { visible, hasMore, remaining, showMore } = usePaged(filtered);

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function createNote(
    html: string,
    visibleToClient: boolean,
    attachments: NoteAttachmentMeta[],
    areas: NoteArea[]
  ) {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("company_notes")
      .insert({
        company_id: companyId,
        author_id: userId,
        content_html: html,
        visible_to_client: visibleToClient,
        attachments,
      })
      .select("id")
      .single();
    if (error) return { error: error.message };
    if (areas.length > 0) {
      const { error: aErr } = await supabase
        .from("company_note_areas")
        .insert(areas.map((area) => ({ note_id: data.id, area })));
      if (aErr) return { error: aErr.message };
    }
    // Menções extraídas/validadas no servidor a partir do conteúdo salvo.
    await syncMentions("atualizacao", data.id);
    setCreating(false);
    refresh();
  }

  async function updateNote(
    id: string,
    html: string,
    visibleToClient: boolean,
    attachments: NoteAttachmentMeta[],
    areas: NoteArea[]
  ) {
    const supabase = createClient();
    const { error } = await supabase
      .from("company_notes")
      .update({
        content_html: html,
        visible_to_client: visibleToClient,
        attachments,
      })
      .eq("id", id);
    if (error) return { error: error.message };
    // Reconcilia as áreas por DIFERENÇA (não apaga tudo): remove só as que saíram
    // e insere as novas (upsert ignorando duplicadas). A área travada de uma nota
    // origin='traffic' ('trafego') está sempre na seleção, então nunca é apagada
    // — o que o gatilho de proteção recusaria.
    let del = supabase.from("company_note_areas").delete().eq("note_id", id);
    if (areas.length > 0) del = del.not("area", "in", `(${areas.join(",")})`);
    const { error: delErr } = await del;
    if (delErr) return { error: delErr.message };
    if (areas.length > 0) {
      const { error: aErr } = await supabase
        .from("company_note_areas")
        .upsert(
          areas.map((area) => ({ note_id: id, area })),
          { onConflict: "note_id,area", ignoreDuplicates: true }
        );
      if (aErr) return { error: aErr.message };
    }
    await syncMentions("atualizacao", id);
    setEditingId(null);
    refresh();
  }

  async function deleteNote(note: CompanyNoteView) {
    const supabase = createClient();
    const { error } = await supabase
      .from("company_notes")
      .delete()
      .eq("id", note.id);
    if (error) return { error: error.message };
    // Melhor esforço: limpa os arquivos anexos do Storage (a política só deixa
    // apagar da própria pasta; se não der — ex.: admin apagando nota alheia —
    // o arquivo órfão fica, sem quebrar nada).
    const paths = note.attachments.map((a) => a.path);
    if (paths.length > 0) {
      void supabase.storage.from("note-files").remove(paths);
    }
    refresh();
  }

  const canManage = (n: CompanyNoteView) =>
    !readOnly && (isAdmin || n.authorId === userId);

  return (
    <section>
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-fg-muted">
          {notes.length === 0
            ? "Nenhuma atualização ainda."
            : filtered.length === notes.length
              ? `${notes.length} atualizaç${notes.length === 1 ? "ão" : "ões"}`
              : `${filtered.length} de ${notes.length} atualizações`}
        </p>
        {!readOnly && !creating && (
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setCreating(true);
            }}
            className={btnPrimary}
          >
            Nova atualização
          </button>
        )}
      </div>

      {creating && (
        <div className="mb-4">
          <NoteEditor
            userId={userId}
            mentionContext={{ sourceType: "atualizacao", companyId }}
            onSave={createNote}
            onCancel={() => setCreating(false)}
          />
        </div>
      )}

      {notes.length > 0 && (
        <div className="mb-3">
          <PeriodPicker
            value={periodValue}
            config={NOTES_PERIOD_CONFIG}
            extraParams={{ aba: "notes" }}
          />
        </div>
      )}

      {notes.length > 0 && (
        <FilterBar>
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Buscar nas atualizações…"
          />
          <SelectFilter
            value={author}
            onChange={setAuthor}
            allLabel="Todos os autores"
            ariaLabel="Filtrar por autor"
            options={authors.map((a) => ({ value: a, label: a }))}
          />
          <SelectFilter
            value={area}
            onChange={setArea}
            allLabel="Qualquer área"
            ariaLabel="Filtrar por área"
            options={[
              ...NOTE_AREAS.map((a) => ({ value: a.value, label: a.label })),
              { value: "__none__", label: "Sem área" },
            ]}
          />
          <SelectFilter
            value={visibility}
            onChange={setVisibility}
            allLabel="Qualquer visibilidade"
            ariaLabel="Filtrar por visibilidade"
            options={[
              { value: "interna", label: "Internas" },
              { value: "cliente", label: "Visíveis ao cliente" },
            ]}
          />
          <SelectFilter
            value={has}
            onChange={setHas}
            allLabel="Qualquer conteúdo"
            ariaLabel="Filtrar por conteúdo"
            options={[
              { value: "anexo", label: "Com anexo" },
              { value: "imagem", label: "Com imagem" },
            ]}
          />
          <SelectFilter
            value={sort}
            onChange={(v) => setSort(v as SortKey)}
            allLabel="Mais recentes"
            ariaLabel="Ordenar"
            options={[{ value: "antigas", label: "Mais antigas" }]}
          />
        </FilterBar>
      )}

      {notes.length === 0 && !creating ? (
        <EmptyState>
          Registre aqui resumos de reunião, planos de ação e observações sobre a
          empresa.
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState>Nenhuma atualização corresponde aos filtros.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {visible.map((n) => (
            <li
              key={n.id}
              className="rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5"
            >
              {editingId === n.id ? (
                <NoteEditor
                  userId={userId}
                  initialHTML={n.contentHtml}
                  initialVisible={n.visibleToClient}
                  initialAttachments={n.attachments.map(
                    ({ path, name, size, mime }) => ({ path, name, size, mime })
                  )}
                  initialAreas={n.areas}
                  lockedAreas={lockedAreasForOrigin(n.origin)}
                  mentionContext={{ sourceType: "atualizacao", companyId }}
                  saveLabel="Salvar alterações"
                  onSave={(html, vis, atts, areas) =>
                    updateNote(n.id, html, vis, atts, areas)
                  }
                  onCancel={() => setEditingId(null)}
                />
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                    <span
                      title={n.authorName}
                      className="inline-flex items-center gap-1.5 font-medium text-fg"
                    >
                      <Avatar
                        name={n.authorName}
                        url={n.authorAvatarUrl}
                        size={22}
                      />
                      {authorShortNames.get(n.authorId) ?? n.authorName}
                    </span>
                    <span className="text-fg-subtle">
                      em {formatDateTime(n.createdAtISO)}
                    </span>
                    {n.visibleToClient ? (
                      <span className="rounded-full bg-brand-tint px-2 py-0.5 font-medium text-risd">
                        Visível ao cliente
                      </span>
                    ) : (
                      <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-fg-muted">
                        Interna
                      </span>
                    )}
                    {canManage(n) && (
                      <span className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setCreating(false);
                            setEditingId(n.id);
                          }}
                          className="rounded-md px-2 py-1 font-medium text-fg-muted transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleting(n)}
                          className="rounded-md px-2 py-1 font-medium text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:text-red-400 dark:hover:bg-red-500/10"
                        >
                          Excluir
                        </button>
                      </span>
                    )}
                  </div>

                  {n.areas.length > 0 && (
                    <AreaChips areas={n.areas} className="mb-2" />
                  )}

                  <NoteBody
                    html={n.contentHtml}
                    onImageClick={(images, index) =>
                      setLightbox({ images, index })
                    }
                    canEditTasks={canManage(n)}
                    taskReadOnlyTitle={TASK_READONLY_TITLE}
                    onToggleTask={(index, checked) =>
                      toggleNoteCheckbox(
                        n.id,
                        n.updatedAtISO ?? n.createdAtISO,
                        index,
                        checked
                      )
                    }
                  />

                  <AttachmentList items={n.attachments} />

                  {n.updatedAtISO && (
                    <p className="mt-2 flex items-center gap-1 text-xs italic text-fg-subtle">
                      Editado por{" "}
                      {n.updatedByName && (
                        <Avatar
                          name={n.updatedByName}
                          url={n.updatedByAvatarUrl}
                          size={16}
                        />
                      )}
                      {n.updatedByName ?? "—"} em{" "}
                      {formatDateTime(n.updatedAtISO)}
                    </p>
                  )}

                  <NoteRepliesSection
                    noteId={n.id}
                    companyId={companyId}
                    userId={userId}
                    replyCount={n.replyCount}
                    onChanged={refresh}
                    readOnly={readOnly}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {hasMore && <ShowMore remaining={remaining} onClick={showMore} />}

      {lightbox && (
        <Lightbox
          images={lightbox.images}
          index={lightbox.index}
          onClose={() => setLightbox(null)}
          onNavigate={(i) =>
            setLightbox((prev) => (prev ? { ...prev, index: i } : prev))
          }
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => (deleting ? deleteNote(deleting) : undefined)}
        title="Excluir atualização"
        description={
          deleting ? (
            <>
              A atualização de <strong>{deleting.authorName}</strong> de{" "}
              {formatDateTime(deleting.createdAtISO)} será removida
              permanentemente
              {deleting.attachments.length > 0
                ? `, junto com ${deleting.attachments.length} anexo${
                    deleting.attachments.length === 1 ? "" : "s"
                  }`
                : ""}
              .
            </>
          ) : undefined
        }
        confirmLabel="Excluir"
      />
    </section>
  );
}
