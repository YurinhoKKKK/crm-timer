import type { createClient } from "@/lib/supabase-server";
import type { NoteAttachmentView } from "@/lib/notes";
import { getNoteSanitizer } from "@/lib/notes";
import { looksLikeRichHtml } from "@/lib/html-text";
import {
  parseTaskAttachmentMeta,
  signTaskFiles,
  toTaskAttachmentViews,
} from "@/lib/task-files";
import {
  collectImageRefs,
  signImageRefs,
  injectImageSrcs,
  hydrateImageRefs,
} from "@/lib/private-image-refs";

type Client = Awaited<ReturnType<typeof createClient>>;

// Um campo de texto de tarefa (descrição ou resumo) PRONTO para exibir.
// Conteúdo novo (editor): html sanitizado + anexos com URL assinada.
// Conteúdo antigo (texto puro): text cru — a tela escapa e preserva quebras,
// exatamente como hoje. Nunca os dois ao mesmo tempo.
export type TaskRichView = {
  html: string | null;
  text: string | null;
  attachments: NoteAttachmentView[];
};

export function emptyTaskRichView(): TaskRichView {
  return { html: null, text: null, attachments: [] };
}

// Monta as views de VÁRIOS campos de uma vez: assina todos os anexos numa ida
// só ao Storage e só carrega o sanitizador (jsdom) se houver HTML de verdade.
// As IMAGENS embutidas de bucket privado chegam como referência
// (data-storage-path) — aqui são assinadas na hora (1h) e ganham src.
export async function buildTaskRichViews(
  supabase: Client,
  parts: { content: string | null; attachments: unknown }[]
): Promise<TaskRichView[]> {
  const metas = parts.map((p) => parseTaskAttachmentMeta(p.attachments));
  const anyRich = parts.some((p) => looksLikeRichHtml(p.content));
  const [sanitize, signed] = await Promise.all([
    anyRich ? getNoteSanitizer() : Promise.resolve(null),
    signTaskFiles(
      supabase,
      metas.flatMap((m) => m.map((a) => a.path))
    ),
  ]);

  // Sanitiza primeiro (converte qualquer URL assinada residual na referência),
  // coleta TODAS as referências de imagem e assina numa leva só.
  const htmls = parts.map((p) =>
    p.content && looksLikeRichHtml(p.content) && sanitize
      ? sanitize(p.content)
      : null
  );
  const imageRefs = htmls.flatMap((h) => (h ? collectImageRefs(h) : []));
  const imageUrls =
    imageRefs.length > 0
      ? await signImageRefs(supabase, imageRefs)
      : new Map<string, string>();

  return parts.map((p, i) => {
    const attachments = toTaskAttachmentViews(metas[i], signed);
    const html = htmls[i];
    if (html !== null) {
      return { html: injectImageSrcs(html, imageUrls), text: null, attachments };
    }
    return { html: null, text: p.content ?? null, attachments };
  });
}

// HTML gravado → pronto para EDITAR no rich text: sanitiza e assina as imagens
// (o TipTap precisa de um src real para renderizar; o token curto que vai
// junto nunca volta ao banco — o sanitizador o remove na gravação).
export async function hydrateTaskHtmlForEdit(
  supabase: Client,
  content: string | null
): Promise<string | null> {
  if (!content || !looksLikeRichHtml(content)) return content;
  const sanitize = await getNoteSanitizer();
  return hydrateImageRefs(supabase, sanitize(content));
}
