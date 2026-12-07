"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { TaskStatus, ListingMarketplace } from "@/lib/types";
import type { ListingBrandRef, ListingResultView } from "@/lib/listing";
import ListingResultsView from "@/components/ListingResultsView";
import MarketplaceBadge from "@/components/MarketplaceBadge";
import TaskRichEditor from "@/components/TaskRichEditor";
import TaskRichContent from "@/components/TaskRichContent";
import type { EditorUploadSession } from "@/components/company-central/NoteEditor";
import type { NoteAttachmentMeta } from "@/lib/notes";
import type { TaskRichView } from "@/lib/task-content";
import { buildTaskMediaList } from "@/lib/task-files";
import { htmlToPlainText } from "@/lib/html-text";
import {
  TIMER_SYNC_EVENT,
  emitTimerSync,
  emitMeetingTimerSync,
  type TimerSyncDetail,
} from "@/lib/timer-sync";
import { fetchMyOpenMeetingTimer } from "@/app/meeting-timer-actions";
// Mesmos helpers do indicador global: uma fonte de verdade só (passo 28.1).
import { formatClock, parseStartedAt, taskElapsedSeconds } from "@/lib/timer";
import {
  startTimer,
  pauseTimer,
  finishTask,
  finishListingTask,
  type ListingResultInput,
} from "../../actions";

function comboKey(brandId: string, mk: ListingMarketplace): string {
  return `${brandId}|${mk}`;
}

export default function Timer({
  userId,
  taskId,
  companyId,
  status,
  totalSeconds,
  openStartedAt,
  lateReasonRequired = false,
  completionView,
  listing,
  listingResults,
}: {
  // Quem executa (para o editor rich text do resumo).
  userId: string;
  taskId: string;
  companyId: string;
  status: TaskStatus;
  totalSeconds: number;
  openStartedAt: string | null;
  // Tarefa vencida (não padrão diária) sem justificativa do prazo atual
  // (0190/0191): finalizar passa a exigir o motivo do atraso — o banco
  // recusa sem ele, a tela coleta.
  lateReasonRequired?: boolean;
  // Resumo da finalização PRONTO para exibir (HTML sanitizado + anexos com URL
  // assinada, ou texto puro antigo) — montado no servidor.
  completionView: TaskRichView | null;
  // Quando presente, a tarefa é uma LISTAGEM: a finalização captura os links por
  // combinação marca × marketplace (passo 22.1), não o resumo simples.
  listing?: { brands: ListingBrandRef[]; marketplaces: ListingMarketplace[] } | null;
  // Resultados já capturados (para exibir na tarefa finalizada).
  listingResults?: ListingResultView[];
}) {
  const router = useRouter();
  const isListing = !!listing;
  const [localStatus, setLocalStatus] = useState<TaskStatus>(status);
  const [base, setBase] = useState(totalSeconds);
  const [startedAtMs, setStartedAtMs] = useState<number | null>(() =>
    parseStartedAt(openStartedAt)
  );
  const running = startedAtMs !== null;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  // Resumo rich text (NoteEditor embutido): HTML + anexos + sessão de uploads
  // (cancelar a finalização descarta os uploads do Storage).
  const [note, setNote] = useState("");
  const [noteEmpty, setNoteEmpty] = useState(true);
  const [noteAttachments, setNoteAttachments] = useState<NoteAttachmentMeta[]>(
    []
  );
  const [noteUploading, setNoteUploading] = useState(false);
  const noteSessionRef = useRef<EditorUploadSession | null>(null);
  // Texto do resumo recém-enviado (exibição imediata até o refresh trazer a
  // view completa do servidor).
  const [justFinishedText, setJustFinishedText] = useState<string | null>(null);
  // Motivo do atraso (0190): obrigatório quando lateReasonRequired.
  const [lateReason, setLateReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  // Decisão 5 / ajuste 4: iniciar a tarefa encerra o timer de reunião aberto —
  // guarda o título da reunião para pedir confirmação antes.
  const [pendingMeeting, setPendingMeeting] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // Estado da captura de links da listagem (uma entrada por marca × marketplace).
  const [linkByKey, setLinkByKey] = useState<Record<string, string>>({});
  const [notDoneByKey, setNotDoneByKey] = useState<Record<string, boolean>>({});
  const [reasonByKey, setReasonByKey] = useState<Record<string, string>>({});

  const combos = listing
    ? listing.brands.flatMap((b) =>
        listing.marketplaces.map((mk) => ({
          key: comboKey(b.id, mk),
          brandId: b.id,
          brandName: b.name,
          marketplace: mk,
        }))
      )
    : [];

  // Cada combinação precisa de link OU (não feita + justificativa).
  const listingValid =
    combos.length > 0 &&
    combos.every((c) => {
      if (notDoneByKey[c.key]) return (reasonByKey[c.key] ?? "").trim().length > 0;
      return (linkByKey[c.key] ?? "").trim().length > 0;
    });

  // Tique de 1s enquanto rodando (o tempo autoritativo vem do servidor ao pausar).
  useEffect(() => {
    if (!running) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  // Derivado a cada tick, nunca acumulado (passo 28.1).
  const elapsed = taskElapsedSeconds(base, startedAtMs, nowMs);

  // Se o indicador global pausar ESTA tarefa (pill no rodapé), sincroniza o
  // cronômetro da tela na hora — sem isso ele continuaria correndo visualmente.
  useEffect(() => {
    function onSync(e: Event) {
      const detail = (e as CustomEvent<TimerSyncDetail>).detail;
      if (!detail || detail.taskId !== taskId || detail.source === "page") return;
      if (detail.action === "pause") {
        if (typeof detail.totalSeconds === "number") setBase(detail.totalSeconds);
        setStartedAtMs(null);
      }
    }
    window.addEventListener(TIMER_SYNC_EVENT, onSync);
    return () => window.removeEventListener(TIMER_SYNC_EVENT, onSync);
  }, [taskId]);

  const finalized = localStatus === "finalizada";
  const canceled = localStatus === "cancelada";

  async function proceedStart() {
    setPendingMeeting(null);
    setError(null);
    setBusy(true);
    const { error: err, startedAt } = await startTimer(taskId);
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    setStartedAtMs(parseStartedAt(startedAt) ?? Date.now());
    setLocalStatus("iniciada");
    emitTimerSync({ taskId, action: "start", source: "page" });
    // Iniciar a tarefa encerrou o timer de reunião aberto (decisão 5) — avisa o
    // indicador global para soltá-lo na hora.
    emitMeetingTimerSync();
    startTransition(() => router.refresh());
  }

  async function handleStart() {
    setError(null);
    // Se houver timer de reunião aberto, confirma antes (ele será encerrado).
    const open = await fetchMyOpenMeetingTimer();
    if (open) {
      setPendingMeeting(open.title ?? "reunião em andamento");
      return;
    }
    await proceedStart();
  }

  async function handlePause() {
    setError(null);
    setBusy(true);
    const { error: err, totalSeconds: total } = await pauseTimer(taskId);
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    if (typeof total === "number") setBase(total);
    setStartedAtMs(null);
    emitTimerSync({ taskId, action: "pause", totalSeconds: total, source: "page" });
    startTransition(() => router.refresh());
  }

  // Limite do envio ao WhatsApp: até 10 mídias (imagens do texto + arquivos).
  const mediaCount = buildTaskMediaList(note, noteAttachments).length;

  // Motivo do atraso pendente trava o finalizar no cliente (o banco também
  // recusa, pelo gatilho da 0191).
  const lateBlocked = lateReasonRequired && !lateReason.trim();

  async function handleFinish(send: boolean) {
    setError(null);
    setWarning(null);
    if (lateBlocked) {
      setError("Informe o motivo do atraso para finalizar.");
      return;
    }
    if (send && mediaCount > 10) {
      setError(
        `São ${mediaCount} anexos; o envio ao WhatsApp aceita até 10. Remova anexos ou finalize sem envio.`
      );
      return;
    }
    setBusy(true);
    const {
      error: err,
      totalSeconds: total,
      warning: warn,
    } = await finishTask(
      taskId,
      companyId,
      note,
      noteAttachments,
      send,
      lateReasonRequired ? lateReason.trim() : undefined
    );
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    // Finalizou: os uploads do resumo pertencem à tarefa.
    noteSessionRef.current?.commit();
    setJustFinishedText(htmlToPlainText(note));
    if (typeof total === "number") setBase(total);
    setStartedAtMs(null);
    setLocalStatus("finalizada");
    setFinishing(false);
    if (warn) setWarning(warn);
    emitTimerSync({ taskId, action: "finish", totalSeconds: total, source: "page" });
    startTransition(() => router.refresh());
  }

  async function handleFinishListing(send: boolean) {
    setError(null);
    setWarning(null);
    if (lateBlocked) {
      setError("Informe o motivo do atraso para finalizar.");
      return;
    }
    if (send && mediaCount > 10) {
      setError(
        `São ${mediaCount} anexos; o envio ao WhatsApp aceita até 10. Remova anexos ou finalize sem envio.`
      );
      return;
    }
    const results: ListingResultInput[] = combos.map((c) =>
      notDoneByKey[c.key]
        ? {
            brandId: c.brandId,
            brandName: c.brandName,
            marketplace: c.marketplace,
            reason: reasonByKey[c.key],
          }
        : {
            brandId: c.brandId,
            brandName: c.brandName,
            marketplace: c.marketplace,
            link: linkByKey[c.key],
          }
    );
    setBusy(true);
    const {
      error: err,
      totalSeconds: total,
      warning: warn,
    } = await finishListingTask(
      taskId,
      companyId,
      results,
      note,
      noteAttachments,
      send,
      lateReasonRequired ? lateReason.trim() : undefined
    );
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    noteSessionRef.current?.commit();
    setJustFinishedText(htmlToPlainText(note));
    if (typeof total === "number") setBase(total);
    setStartedAtMs(null);
    setLocalStatus("finalizada");
    setFinishing(false);
    if (warn) setWarning(warn);
    emitTimerSync({ taskId, action: "finish", totalSeconds: total, source: "page" });
    startTransition(() => router.refresh());
  }

  // Campo "Motivo do atraso" (0190): aparece nas duas finalizações quando a
  // tarefa está vencida sem justificativa do prazo atual.
  const lateReasonField = lateReasonRequired ? (
    <div className="mt-4">
      <p className="mb-1.5 block text-sm font-medium text-fg">
        Motivo do atraso <span className="text-red-500">*</span>
      </p>
      <p className="mb-2 text-xs text-fg-subtle">
        O prazo desta tarefa venceu. Explique o motivo do atraso; o consultor
        acompanha as justificativas.
      </p>
      <input
        type="text"
        value={lateReason}
        onChange={(e) => setLateReason(e.target.value)}
        placeholder="Ex.: aguardando retorno do cliente"
        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      />
    </div>
  ) : null;

  // --- Tarefa já encerrada -------------------------------------------------
  if (finalized || canceled) {
    return (
      <section className="rounded-2xl border border-line bg-surface p-6 shadow-card">
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
              finalized
                ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "bg-surface-2 text-fg-subtle"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                finalized ? "bg-emerald-500" : "bg-fg-subtle"
              }`}
            />
            {finalized ? "Finalizada" : "Cancelada"}
          </span>
          <span className="text-sm text-fg-muted">
            Tempo total:{" "}
            <span className="font-mono tabular-nums text-fg">
              {formatClock(base)}
            </span>
          </span>
        </div>
        {finalized && isListing && listingResults && listingResults.length > 0 && (
          <ListingResultsView results={listingResults} className="mt-4" />
        )}
        {finalized &&
          (completionView?.html ||
            completionView?.text ||
            (completionView?.attachments.length ?? 0) > 0 ||
            justFinishedText) && (
            <div className="mt-4 rounded-xl border border-line bg-surface-2 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                Resumo
              </p>
              <div className="mt-1">
                {completionView ? (
                  <TaskRichContent view={completionView} />
                ) : (
                  <p className="whitespace-pre-wrap text-sm text-fg">
                    {justFinishedText}
                  </p>
                )}
              </div>
            </div>
          )}
        {warning && (
          <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
            {warning}
          </p>
        )}
      </section>
    );
  }

  // --- Timer ativo ---------------------------------------------------------
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
      {/* Mostrador do cronômetro */}
      <div
        className={`relative flex flex-col items-center px-4 py-10 transition-colors sm:px-6 ${
          running
            ? "bg-gradient-to-b from-brand-tint to-surface"
            : "bg-surface"
        }`}
      >
        <span className="text-xs font-medium uppercase tracking-[0.2em] text-fg-subtle">
          Tempo
        </span>
        <span
          className="mt-2 font-mono text-5xl font-semibold tabular-nums text-risd sm:text-6xl md:text-7xl"
          aria-live="off"
        >
          {formatClock(elapsed)}
        </span>
        <span
          className={`mt-3 flex items-center gap-1.5 text-xs font-medium ${
            running ? "text-risd" : "text-fg-subtle"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              running ? "animate-pulse bg-risd" : "bg-fg-subtle"
            }`}
          />
          {running ? "Em andamento" : "Pausado"}
        </span>
      </div>

      <div className="border-t border-line p-6">
        {pendingMeeting !== null && (
          <div className="mb-4 rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-sm dark:border-amber-500/30 dark:bg-amber-500/10">
            <p className="text-amber-800 dark:text-amber-200">
              Isso vai encerrar o timer da reunião{" "}
              <strong>{pendingMeeting}</strong>. Continuar?
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={proceedStart}
                disabled={busy}
                className="rounded-lg bg-risd px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-chrysler disabled:cursor-not-allowed disabled:opacity-60"
              >
                Continuar
              </button>
              <button
                type="button"
                onClick={() => setPendingMeeting(null)}
                disabled={busy}
                className="rounded-lg px-3 py-1.5 text-xs text-fg-muted transition hover:text-fg"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
        {!finishing ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-center">
            {!running ? (
              <button
                type="button"
                onClick={handleStart}
                disabled={busy}
                className="w-full rounded-xl bg-risd px-7 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-chrysler focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                {base > 0 ? "Retomar" : "Iniciar"}
              </button>
            ) : (
              <button
                type="button"
                onClick={handlePause}
                disabled={busy}
                className="w-full rounded-xl border border-risd bg-surface px-7 py-3 text-sm font-semibold text-risd shadow-sm transition hover:bg-brand-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                Pausar
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setFinishing(true);
              }}
              disabled={busy}
              className="w-full rounded-xl bg-chrysler px-7 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-chrysler/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chrysler focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              Finalizar
            </button>
          </div>
        ) : isListing ? (
          <div>
            <p className="mb-1.5 text-sm font-medium text-fg">
              Links das listagens <span className="text-red-500">*</span>
            </p>
            <p className="mb-3 text-xs text-fg-subtle">
              Para cada marca e marketplace, cole o link da planilha ou marque
              como não feita com uma justificativa.
            </p>
            <ul className="space-y-3">
              {combos.map((c) => {
                const notDone = !!notDoneByKey[c.key];
                return (
                  <li
                    key={c.key}
                    className="rounded-xl border border-line bg-surface-2 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-fg">
                        {c.brandName}
                      </span>
                      <MarketplaceBadge marketplace={c.marketplace} />
                      <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-fg-muted">
                        <input
                          type="checkbox"
                          className="accent-risd"
                          checked={notDone}
                          onChange={(e) =>
                            setNotDoneByKey((prev) => ({
                              ...prev,
                              [c.key]: e.target.checked,
                            }))
                          }
                        />
                        Não foi feita
                      </label>
                    </div>
                    {notDone ? (
                      <input
                        type="text"
                        value={reasonByKey[c.key] ?? ""}
                        onChange={(e) =>
                          setReasonByKey((prev) => ({
                            ...prev,
                            [c.key]: e.target.value,
                          }))
                        }
                        placeholder="Justificativa (ex.: marca sem relevância)"
                        className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                      />
                    ) : (
                      <input
                        type="url"
                        inputMode="url"
                        value={linkByKey[c.key] ?? ""}
                        onChange={(e) =>
                          setLinkByKey((prev) => ({
                            ...prev,
                            [c.key]: e.target.value,
                          }))
                        }
                        placeholder="https://link-da-planilha…"
                        className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                      />
                    )}
                  </li>
                );
              })}
            </ul>

            <p className="mb-1.5 mt-4 block text-sm font-medium text-fg">
              Resumo <span className="text-fg-subtle">(opcional)</span>
            </p>
            <TaskRichEditor
              userId={userId}
              companyId={companyId}
              placeholder="Observações (opcional)…"
              toolbarOffset="0px"
              onChange={(html, isEmpty) => {
                setNote(isEmpty ? "" : html);
                setNoteEmpty(isEmpty);
              }}
              onAttachmentsChange={setNoteAttachments}
              onUploadingChange={setNoteUploading}
              sessionRef={noteSessionRef}
            />

            {lateReasonField}

            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-3">
              <button
                type="button"
                onClick={() => handleFinishListing(true)}
                disabled={busy || !listingValid || noteUploading || lateBlocked}
                className="w-full rounded-xl bg-chrysler px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-chrysler/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chrysler focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                Finalizar e enviar ao WhatsApp
              </button>
              <button
                type="button"
                onClick={() => handleFinishListing(false)}
                disabled={busy || !listingValid || noteUploading || lateBlocked}
                className="w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium text-fg shadow-sm transition hover:border-risd/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                Finalizar e apenas salvar no registro
              </button>
              <button
                type="button"
                onClick={() => {
                  // Cancelou a finalização: descarta os uploads do resumo.
                  noteSessionRef.current?.discard();
                  setNote("");
                  setNoteEmpty(true);
                  setNoteAttachments([]);
                  setFinishing(false);
                }}
                disabled={busy}
                className="w-full rounded-xl px-4 py-3 text-sm text-fg-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface sm:w-auto"
              >
                Cancelar
              </button>
            </div>
            <p className="mt-3 text-xs text-fg-subtle">
              Os links ficam visíveis na aba &quot;Minhas Listagens&quot; e para o
              cliente. O resumo em texto, se preenchido, segue a escolha de enviar
              ao WhatsApp.
            </p>
          </div>
        ) : (
          <div>
            <p className="mb-1.5 block text-sm font-medium text-fg">
              Resumo do que foi feito <span className="text-red-500">*</span>
            </p>
            <TaskRichEditor
              userId={userId}
              companyId={companyId}
              placeholder="Descreva o que foi realizado nesta tarefa…"
              toolbarOffset="0px"
              onChange={(html, isEmpty) => {
                setNote(isEmpty ? "" : html);
                setNoteEmpty(isEmpty);
              }}
              onAttachmentsChange={setNoteAttachments}
              onUploadingChange={setNoteUploading}
              sessionRef={noteSessionRef}
            />

            {lateReasonField}

            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-3">
              <button
                type="button"
                onClick={() => handleFinish(true)}
                disabled={busy || noteEmpty || noteUploading || lateBlocked}
                className="w-full rounded-xl bg-chrysler px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-chrysler/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chrysler focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                Finalizar e enviar ao WhatsApp
              </button>
              <button
                type="button"
                onClick={() => handleFinish(false)}
                disabled={busy || noteEmpty || noteUploading || lateBlocked}
                className="w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium text-fg shadow-sm transition hover:border-risd/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                Finalizar e apenas salvar no registro
              </button>
              <button
                type="button"
                onClick={() => {
                  // Cancelou a finalização: descarta os uploads do resumo.
                  noteSessionRef.current?.discard();
                  setNote("");
                  setNoteEmpty(true);
                  setNoteAttachments([]);
                  setFinishing(false);
                }}
                disabled={busy}
                className="w-full rounded-xl px-4 py-3 text-sm text-fg-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface sm:w-auto"
              >
                Cancelar
              </button>
            </div>
            <p className="mt-3 text-xs text-fg-subtle">
              &quot;Enviar ao WhatsApp&quot; dispara o resumo ao grupo vinculado à
              empresa. Se a empresa não tiver grupo, a tarefa é finalizada mesmo
              assim e um aviso é exibido.
            </p>
          </div>
        )}

        {error && (
          <p className="mt-4 text-center text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
