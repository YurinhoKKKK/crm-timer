"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Eye, Lock, PencilLine, X } from "lucide-react";
import type { CompanyNoteView, NoteAttachmentMeta } from "@/lib/notes";
import type { NoteArea } from "@/lib/types";
import { createClient } from "@/lib/supabase-browser";
import { syncMentions } from "@/lib/mention-actions";
import { shortPersonNameMap } from "@/lib/person-name";
import Avatar from "@/components/Avatar";
import ConfirmDialog from "@/components/ConfirmDialog";
import Lightbox from "@/components/Lightbox";
import NoteBody from "@/components/company-central/NoteBody";
import AreaChips from "@/components/company-central/AreaChips";
import AttachmentList from "@/components/rich-text/Attachments";
import { lockedAreasForOrigin } from "@/lib/note-areas";
import NoteRepliesSection from "@/components/replies/NoteRepliesSection";
import { TASK_READONLY_TITLE } from "@/components/rich-text/useTaskCheckboxes";
import { toggleNoteCheckbox } from "@/components/rich-text/task-checkbox-actions";
import { getPanelNotes } from "./notes-panel-actions";
import type { NotesSource } from "./notes-source";

// O editor (TipTap) só entra no bundle quando o painel de fato abre e este
// módulo é avaliado — e ainda assim carregado sob demanda, para não pesar nem a
// primeira pintura do painel. Nada disso toca a lista de empresas / o painel do
// consultor (o próprio NotesPanel já é importado via next/dynamic pelo balão).
const NoteEditor = dynamic(
  () => import("@/components/company-central/NoteEditor"),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-xl border border-line bg-surface p-6 text-sm text-fg-subtle shadow-card">
        Carregando editor…
      </div>
    ),
  }
);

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

// Painel lateral de atalho para as anotações de uma empresa (mesmo espírito do
// balão de atualizações do Monday): ler as últimas e escrever uma nova sem sair
// da lista. Reusa o MESMO editor rich text da aba de Anotações (upload de
// imagem/arquivo inclusos) e a MESMA barreira de permissão (RLS cn_*).
//
// Segurança do visible_to_client: toda anotação nasce interna (o NoteEditor já
// começa com o toggle desmarcado); tornar visível ao cliente exige confirmação
// explícita antes de gravar. Ninguém apaga anotação por aqui.
export default function NotesPanel({
  companyId,
  companyName,
  userId,
  isAdmin,
  notesHref,
  onClose,
  onCountChange,
  source,
  areaFilter,
  lockedArea,
  origin,
  showFullTab = true,
  readOnly = false,
}: {
  companyId: string;
  companyName: string;
  userId: string;
  isAdmin: boolean;
  // Painel só de leitura (cargos sem escrita nas Atualizações): sem escrever,
  // editar ou responder — a RLS recusaria de qualquer forma. O cargo CS
  // escreve desde a 0203 (cria/edita/exclui as próprias; isAdmin fica false).
  readOnly?: boolean;
  // Rota da aba completa de Anotações da empresa (admin ou consultor).
  notesHref: string;
  onClose: () => void;
  // Avisa o balão para atualizar a contagem sem recarregar a tela (delta).
  onCountChange: (delta: number) => void;
  // Fonte alternativa (CS). Ausente = Atualizações normais (company_notes).
  source?: NotesSource;
  // Variação "Tráfego" sobre a fonte COMPANY (nunca com `source`): são as
  // Atualizações normais da empresa, mas o painel (a) lista só as que têm a área
  // `areaFilter`; (b) trava `lockedArea` no editor; (c) grava `origin` nas novas.
  areaFilter?: NoteArea;
  lockedArea?: NoteArea;
  origin?: string;
  showFullTab?: boolean;
}) {
  const router = useRouter();
  // Termos exibidos: "atualização(ões)" (padrão) ou "atualização(ões) do CS".
  const termS = source?.termSingular ?? "atualização";
  const termP = source?.termPlural ?? "atualizações";
  // Contexto de @menção do painel por ÁREA: 'trafego' usa 'atualizacao_trafego'
  // (lista o Gestor de Tráfego) e 'site' usa 'atualizacao_site' (lista o
  // Desenvolvedor); qualquer outra área segue 'atualizacao' normal (admins + quem
  // alcança a empresa). Isso afeta só a LISTA do @; a gravação (syncMentions)
  // continua como 'atualizacao'/'atualizacao_resposta' (são company_notes normais).
  const noteMentionType:
    | "atualizacao"
    | "atualizacao_trafego"
    | "atualizacao_site"
    | undefined = source
    ? undefined
    : areaFilter === "trafego"
      ? "atualizacao_trafego"
      : areaFilter === "site"
        ? "atualizacao_site"
        : "atualizacao";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<CompanyNoteView[]>([]);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [navPending, startNav] = useTransition();
  const [lightbox, setLightbox] = useState<{
    images: string[];
    index: number;
  } | null>(null);

  // Nome curto por autor (primeiro + último, desempatado entre os autores
  // carregados); o nome completo segue no title.
  const authorShortNames = useMemo(
    () =>
      shortPersonNameMap(
        notes.map((n) => ({ id: n.authorId, name: n.authorName }))
      ),
    [notes]
  );

  // Gate de confirmação de "visível ao cliente": o save do editor espera esta
  // promessa; confirmar resolve true, cancelar/fechar resolve false.
  const [confirmVisible, setConfirmVisible] = useState(false);
  const confirmResolver = useRef<((ok: boolean) => void) | null>(null);
  function askVisibleConfirm(): Promise<boolean> {
    return new Promise((resolve) => {
      confirmResolver.current = resolve;
      setConfirmVisible(true);
    });
  }
  function resolveConfirm(ok: boolean) {
    const r = confirmResolver.current;
    confirmResolver.current = null;
    setConfirmVisible(false);
    r?.(ok);
  }

  const loadNotes = useCallback(async () => {
    const res = source ? await source.loadNotes(companyId) : await getPanelNotes(companyId);
    // Variação Tráfego: lista só as Atualizações da empresa que têm a área.
    if (res.notes && areaFilter) {
      return { ...res, notes: res.notes.filter((n) => n.areas.includes(areaFilter)) };
    }
    return res;
  }, [companyId, source, areaFilter]);

  const reload = useCallback(async () => {
    const res = await loadNotes();
    if (res.error) {
      setError(res.error);
    } else {
      setError(null);
      setNotes(res.notes ?? []);
    }
  }, [loadNotes]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadNotes().then((res) => {
      if (!active) return;
      if (res.error) setError(res.error);
      else setNotes(res.notes ?? []);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [loadNotes]);

  // Fechar por Esc (clique fora é o backdrop). Não fecha enquanto o diálogo de
  // confirmação está aberto — lá o Esc pertence ao diálogo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmResolver.current) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Ação DENTRO de painel = button com router.push em useTransition, nunca <a>
  // (regra do passo 32.2).
  function openFullTab() {
    startNav(() => router.push(notesHref));
  }

  // Grava (cria ou edita) via supabase-browser sob a RLS — o author_id é sempre
  // o próprio usuário (o banco reforça author_id = auth.uid()). Se for salvar
  // como visível ao cliente, confirma antes.
  async function persist(
    id: string | null,
    html: string,
    visibleToClient: boolean,
    attachments: NoteAttachmentMeta[],
    areas: NoteArea[]
  ): Promise<{ error?: string | null }> {
    // Fonte CS: sem "visível ao cliente", sem áreas, sem confirmação. As escritas
    // vão por server action (RLS admin-only + menções restritas a admins).
    if (source) {
      const res = id
        ? await source.updateNote(id, html, attachments)
        : await source.createNote(companyId, html, attachments);
      if (res.error) return { error: res.error };
      if (id) setEditingId(null);
      else {
        setCreating(false);
        onCountChange(1);
      }
      await reload();
      return { error: null };
    }

    if (visibleToClient) {
      const ok = await askVisibleConfirm();
      // Cancelou a publicação: mantém o editor aberto, sem gravar.
      if (!ok) return { error: null };
    }
    const supabase = createClient();
    if (id) {
      const { error } = await supabase
        .from("company_notes")
        .update({
          content_html: html,
          visible_to_client: visibleToClient,
          attachments,
        })
        .eq("id", id);
      if (error) return { error: error.message };
      // Reconcilia as áreas por DIFERENÇA (não apaga tudo): remove só as que
      // saíram e insere as novas (upsert ignorando duplicadas). Assim a área
      // TRAVADA ('trafego', sempre na seleção) nunca é apagada — o que o gatilho
      // de proteção recusaria.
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
      await reload();
      return { error: null };
    }
    const { data, error } = await supabase
      .from("company_notes")
      .insert({
        company_id: companyId,
        author_id: userId,
        content_html: html,
        visible_to_client: visibleToClient,
        attachments,
        // Variação Tráfego: marca a origem (o gatilho garante a área 'trafego').
        origin: origin ?? null,
      })
      .select("id")
      .single();
    if (error) return { error: error.message };
    if (areas.length > 0) {
      // upsert ignorando duplicados: a área travada ('trafego') pode já ter sido
      // inserida pelo gatilho AFTER INSERT (origin='traffic').
      const { error: aErr } = await supabase
        .from("company_note_areas")
        .upsert(
          areas.map((area) => ({ note_id: data.id, area })),
          { onConflict: "note_id,area", ignoreDuplicates: true }
        );
      if (aErr) return { error: aErr.message };
    }
    await syncMentions("atualizacao", data.id);
    setCreating(false);
    onCountChange(1); // atualiza o balão sem recarregar a tela
    await reload();
    return { error: null };
  }

  const canManage = (n: CompanyNoteView) =>
    !readOnly && (isAdmin || n.authorId === userId);

  return createPortal(
    // z-overlay (50): escala de camadas do passo 32.2 (tailwind.config.ts).
    <div className="fixed inset-0 z-overlay flex justify-end">
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${termP[0].toUpperCase()}${termP.slice(1)} de ${companyName}`}
        // Largura ~48% em telas grandes (referência: painel de atualizações do
        // Monday), com teto para não esticar em ultrawide; tela cheia no estreito.
        className="relative flex h-full w-full flex-col overflow-hidden bg-surface shadow-pop sm:w-[48%] sm:max-w-[860px]"
      >
        <header className="flex items-start justify-between gap-3 border-b border-line p-5">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-wide text-fg-subtle">
              {source ? "Atualizações do CS" : "Atualizações"}
            </p>
            <h2 className="truncate text-lg font-semibold text-fg">
              {companyName}
            </h2>
            {/* A aba completa só existe nas Atualizações normais e para quem
                acessa a central da empresa (o Gestor de Tráfego não). */}
            {!source && showFullTab && (
              <button
                type="button"
                onClick={openFullTab}
                disabled={navPending}
                className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-risd transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-60"
              >
                {navPending ? "Abrindo…" : "Abrir aba completa de Atualizações →"}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="shrink-0 rounded-lg border border-line bg-surface px-2.5 py-1 text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4">
          {/* Escrever uma nova anotação (o objetivo do atalho). */}
          {readOnly ? null : creating ? (
            <div className="mb-4">
              <NoteEditor
                userId={userId}
                toolbarOffset="0px"
                showClientVisibility={!source}
                showAreas={!source}
                lockedAreas={lockedArea ? [lockedArea] : []}
                storage={source?.editorStorage}
                mentionContext={{
                  sourceType: source ? source.mentionNoteType : noteMentionType!,
                  companyId,
                }}
                onSave={(html, vis, atts, areas) =>
                  persist(null, html, vis, atts, areas)
                }
                onCancel={() => setCreating(false)}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setCreating(true);
              }}
              className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-surface-2/40 px-4 py-3 text-sm font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            >
              <PencilLine size={16} />
              Escrever {termS}
            </button>
          )}

          {loading ? (
            <p className="py-8 text-center text-sm text-fg-subtle">Carregando…</p>
          ) : error ? (
            <div className="py-8 text-center">
              <p className="text-sm text-red-600 dark:text-red-400">
                Não foi possível carregar as {termP}.
              </p>
              <p className="mt-1 text-xs text-fg-subtle">{error}</p>
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  reload().finally(() => setLoading(false));
                }}
                className="mt-3 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
              >
                Tentar de novo
              </button>
            </div>
          ) : notes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line bg-surface-2/30 p-6 text-center text-sm text-fg-subtle">
              {readOnly
                ? `Nenhuma ${termS} ainda.`
                : `Nenhuma ${termS} ainda. Escreva a primeira: resumos de reunião, planos de ação e observações sobre o cliente.`}
            </div>
          ) : (
            <ul className="space-y-3">
              {notes.map((n) => (
                <li
                  key={n.id}
                  className="rounded-xl border border-line bg-surface p-4 shadow-card"
                >
                  {editingId === n.id ? (
                    <NoteEditor
                      userId={userId}
                      toolbarOffset="0px"
                      initialHTML={n.contentHtml}
                      initialVisible={n.visibleToClient}
                      initialAttachments={n.attachments.map(
                        ({ path, name, size, mime }) => ({
                          path,
                          name,
                          size,
                          mime,
                        })
                      )}
                      initialAreas={n.areas}
                      lockedAreas={lockedAreasForOrigin(n.origin)}
                      mentionContext={{
                        sourceType: source ? source.mentionNoteType : noteMentionType!,
                        companyId,
                      }}
                      saveLabel="Salvar alterações"
                      onSave={(html, vis, atts, areas) =>
                        persist(n.id, html, vis, atts, areas)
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
                        {/* Marcação INEQUÍVOCA, com texto e não só cor: uma
                            anotação visível ao cliente aparece no portal. */}
                        {n.visibleToClient ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                            <Eye size={12} />
                            Visível ao cliente
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 px-2 py-0.5 text-fg-muted">
                            <Lock size={12} />
                            Interna
                          </span>
                        )}
                        {canManage(n) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCreating(false);
                              setEditingId(n.id);
                            }}
                            className="ml-auto rounded-md px-2 py-1 font-medium text-fg-muted transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
                          >
                            Editar
                          </button>
                        )}
                      </div>

                      {n.areas.length > 0 && (
                        <AreaChips areas={n.areas} size="xs" className="mb-2" />
                      )}

                      {/* Recolhe anotações longas por ALTURA, com degradê e "Ler
                          mais"/"Ler menos"; clicar numa imagem abre o lightbox.
                          Mesmo componente da aba (só muda o rótulo do botão). */}
                      <NoteBody
                        html={n.contentHtml}
                        className="rich-text note-view text-sm"
                        moreLabel="Ler mais"
                        lessLabel="Ler menos"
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

                      <AttachmentList items={n.attachments} compact />

                      {n.updatedAtISO && (
                        <p className="mt-2 flex items-center gap-1 text-xs italic text-fg-subtle">
                          Editado por {n.updatedByName ?? "—"} em{" "}
                          {formatDateTime(n.updatedAtISO)}
                        </p>
                      )}

                      <NoteRepliesSection
                        noteId={n.id}
                        companyId={companyId}
                        userId={userId}
                        replyCount={n.replyCount}
                        onChanged={() => void reload()}
                        readOnly={readOnly}
                        source={source}
                        mentionSourceOverride={
                          source
                            ? undefined
                            : areaFilter === "trafego"
                              ? "atualizacao_trafego"
                              : areaFilter === "site"
                                ? "atualizacao_site"
                                : undefined
                        }
                      />
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      {/* Confirmação explícita antes de publicar ao cliente (o risco de errar é
          maior num atalho de escrita rápida). */}
      <ConfirmDialog
        open={confirmVisible}
        tone="primary"
        title="Tornar esta atualização visível ao cliente?"
        description={
          <>
            Ela aparecerá no <strong>portal do cliente</strong> de{" "}
            <strong>{companyName}</strong>. Atualizações internas são o padrão —
            confirme apenas se o cliente deve mesmo ler este conteúdo.
          </>
        }
        confirmLabel="Sim, publicar ao cliente"
        cancelLabel="Manter interna"
        onClose={() => resolveConfirm(false)}
        onConfirm={() => resolveConfirm(true)}
      />

      {/* z-lightbox (100) fica ACIMA do painel (z-overlay 50); o Esc do Lightbox
          usa captura + stopImmediatePropagation, então fecha só a imagem. */}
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
    </div>,
    document.body
  );
}
