"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase-server";
import type { ListingMarketplace } from "@/lib/types";
import {
  buildListingWhatsappMessage,
  type ListingResultView,
} from "@/lib/listing";
import {
  looksLikeRichHtml,
  htmlToPlainText,
  richTextIsEmpty,
} from "@/lib/html-text";
import { sanitizeNoteHtml, type NoteAttachmentMeta } from "@/lib/notes";
import {
  sanitizeTaskAttachmentInput,
  buildTaskMediaList,
  type TaskMediaItem,
} from "@/lib/task-files";

// Resumo vindo do editor rich text → o que será gravado (HTML sanitizado ou o
// texto puro de sempre) e o texto plano derivado (WhatsApp, activity_log).
async function prepareNote(
  note: string
): Promise<{ html: string; plain: string }> {
  const html = looksLikeRichHtml(note)
    ? await sanitizeNoteHtml(note)
    : note.trim();
  return { html, plain: htmlToPlainText(html).trim() };
}

// Envio best-effort ao WhatsApp (texto + mídias) com o aviso pronto quando algo
// falha. Nunca desfaz a finalização.
async function sendWhatsappMessage(
  supabase: Awaited<ReturnType<typeof createClient>>,
  companyId: string,
  message: string,
  media: TaskMediaItem[]
): Promise<string | undefined> {
  const { data: sendData, error: sendErr } = await supabase.functions.invoke(
    "send-whatsapp",
    {
      body: {
        companyId,
        message,
        // Teto de 10 mídias por envio (a tela avisa antes; aqui é a garantia).
        attachments: media.slice(0, 10),
      },
    }
  );
  const res = sendData as {
    error?: string;
    failedAttachments?: string[];
  } | null;
  if (sendErr || res?.error) {
    return (
      "Tarefa finalizada, mas o envio ao WhatsApp falhou: " +
      (res?.error ?? sendErr?.message ?? "erro desconhecido")
    );
  }
  if (res?.failedAttachments && res.failedAttachments.length > 0) {
    return (
      "Tarefa finalizada e resumo enviado, mas estes anexos não foram ao WhatsApp: " +
      res.failedAttachments.join(", ")
    );
  }
  return undefined;
}

// Inicia (play) o timer da tarefa. Retorna o started_at do intervalo aberto,
// que o cliente usa para continuar o cronômetro.
export async function startTimer(
  taskId: string
): Promise<{ error: string | null; startedAt?: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("timer_start", { p_task: taskId });

  if (error) {
    return { error: error.message };
  }
  return { error: null, startedAt: data as string };
}

// Pausa o timer: fecha o intervalo aberto e devolve o total acumulado.
export async function pauseTimer(
  taskId: string
): Promise<{ error: string | null; totalSeconds?: number }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("timer_pause", { p_task: taskId });

  if (error) {
    return { error: error.message };
  }
  return { error: null, totalSeconds: (data as number) ?? 0 };
}

// Finaliza a tarefa com o resumo obrigatório (HTML do editor; texto puro de
// chamadas antigas continua aceito). Se sendWhatsapp = true, dispara o resumo
// em TEXTO ao grupo da empresa e depois cada imagem/arquivo como mídia, via
// Edge Function send-whatsapp.
export async function finishTask(
  taskId: string,
  companyId: string,
  note: string,
  attachments: NoteAttachmentMeta[],
  sendWhatsapp: boolean,
  // Motivo do atraso (0190): a tela envia quando a tarefa está vencida sem
  // justificativa do prazo atual; o gatilho da 0191 recusa finalizar sem ela.
  lateReason?: string
): Promise<{ error: string | null; totalSeconds?: number; warning?: string }> {
  if (richTextIsEmpty(note)) {
    return { error: "Escreva um resumo do que foi feito." };
  }

  const { html, plain } = await prepareNote(note);
  const metas = sanitizeTaskAttachmentInput(attachments, companyId);
  // O feed/histórico (activity_log) guarda o TEXTO; resumo só de imagem ganha
  // um marcador para a mensagem não ficar vazia.
  const plainForLog = plain || "(resumo com anexos)";

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("timer_finish", {
    p_task: taskId,
    p_note: html,
    p_send: sendWhatsapp,
    p_note_plain: plainForLog,
    p_attachments: metas,
    p_late_reason: lateReason?.trim() || null,
  });

  if (error) {
    return { error: error.message };
  }

  // A tarefa já está finalizada no banco neste ponto. O envio ao WhatsApp é
  // best-effort: se falhar (inclusive anexo a anexo), a finalização permanece
  // e devolvemos um aviso.
  let warning: string | undefined;
  if (sendWhatsapp) {
    warning = await sendWhatsappMessage(
      supabase,
      companyId,
      plainForLog,
      buildTaskMediaList(html, metas)
    );
  }

  revalidatePath(`/colaborador/${companyId}/${taskId}`);
  revalidatePath(`/colaborador/${companyId}`);
  revalidatePath("/colaborador");
  return { error: null, totalSeconds: (data as number) ?? 0, warning };
}

// Resultado por combinação marca × marketplace na finalização da listagem:
// exatamente UM entre link e justificativa.
export type ListingResultInput = {
  brandId: string;
  brandName: string;
  marketplace: ListingMarketplace;
  link?: string;
  reason?: string;
};

// Finaliza uma tarefa de LISTAGEM (passo 22.1). O entregável são os links das
// planilhas por combinação; o resumo em texto é opcional (e, se preenchido,
// segue a escolha de enviar ao WhatsApp / só registrar). Grava tudo via RPC
// atômica timer_finish_listing.
export async function finishListingTask(
  taskId: string,
  companyId: string,
  results: ListingResultInput[],
  note: string,
  attachments: NoteAttachmentMeta[],
  sendWhatsapp: boolean,
  // Motivo do atraso (0190) — ver finishTask.
  lateReason?: string
): Promise<{ error: string | null; totalSeconds?: number; warning?: string }> {
  // Cada combinação precisa de OU link OU justificativa (exatamente um).
  const payload: {
    brand_id: string;
    marketplace: ListingMarketplace;
    link: string | null;
    reason: string | null;
  }[] = [];
  for (const r of results) {
    const link = (r.link ?? "").trim();
    const reason = (r.reason ?? "").trim();
    if (link && reason) {
      return { error: "Cada item deve ter o link OU a justificativa, não os dois." };
    }
    if (!link && !reason) {
      return {
        error:
          "Preencha o link de cada marca/marketplace ou marque como não feita com justificativa.",
      };
    }
    payload.push({
      brand_id: r.brandId,
      marketplace: r.marketplace,
      link: link || null,
      reason: reason || null,
    });
  }

  // Resumo opcional: HTML sanitizado (novo) ou texto puro (antigo). O texto
  // plano derivado alimenta o activity_log e a mensagem de WhatsApp.
  const isEmptyNote = richTextIsEmpty(note);
  const { html, plain } = isEmptyNote
    ? { html: "", plain: "" }
    : await prepareNote(note);
  const metas = sanitizeTaskAttachmentInput(attachments, companyId);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("timer_finish_listing", {
    p_task: taskId,
    p_note: html,
    p_send: sendWhatsapp,
    p_results: payload,
    p_note_plain: plain,
    p_attachments: metas,
    p_late_reason: lateReason?.trim() || null,
  });

  if (error) {
    return { error: error.message };
  }

  // Envio ao WhatsApp best-effort. Para a listagem, a mensagem inclui os LINKS
  // (o entregável real) agrupados por marca, além do resumo opcional no topo;
  // depois seguem as mídias (imagens do resumo + arquivos), uma a uma.
  let warning: string | undefined;
  if (sendWhatsapp) {
    const resultViews: ListingResultView[] = results.map((r) => ({
      brandName: r.brandName,
      marketplace: r.marketplace,
      link: (r.link ?? "").trim() || null,
      reason: (r.reason ?? "").trim() || null,
    }));
    const message = buildListingWhatsappMessage(plain, resultViews);
    warning = await sendWhatsappMessage(
      supabase,
      companyId,
      message,
      buildTaskMediaList(html, metas)
    );
  }

  revalidatePath(`/colaborador/${companyId}/${taskId}`);
  revalidatePath(`/colaborador/${companyId}`);
  revalidatePath("/colaborador");
  return { error: null, totalSeconds: (data as number) ?? 0, warning };
}
