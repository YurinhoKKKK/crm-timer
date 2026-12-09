import type { createClient } from "@/lib/supabase-server";
import type { NoteArea } from "@/lib/types";
import { resolvePeople } from "@/lib/creator";
import { sortNoteAreas } from "@/lib/note-areas";

type Client = Awaited<ReturnType<typeof createClient>>;

// --- Sanitização (DOMPurify) --------------------------------------------- //
//
// PERFORMANCE: `isomorphic-dompurify` arrasta o jsdom no servidor e custa ~1,5s
// só para CARREGAR o módulo. Enquanto o import era estático no topo deste
// arquivo, toda rota que importasse `lib/notes` (central da empresa do admin e
// do consultor, empresa do colaborador, portal do cliente) pagava esse 1,5s a
// cada COLD START na Vercel — mesmo quando a empresa não tinha anotação
// nenhuma. Local isso não aparecia porque o processo do `next start` fica vivo
// e paga uma vez só.
//
// Agora o módulo é carregado sob demanda, na PRIMEIRA anotação que precisar ser
// sanitizada, e fica em cache pelo resto da vida do processo. Rotas sem
// anotação nunca tocam o jsdom.
//
// A versão está FIXADA em 2.26.0 de propósito: 2.27+ derruba a produção com
// ERR_REQUIRE_ESM na Vercel. Não subir.

type Sanitizer = (html: string) => string;

let sanitizerPromise: Promise<Sanitizer> | null = null;

async function loadSanitizer(): Promise<Sanitizer> {
  const t0 = performance.now();
  const mod = await import("isomorphic-dompurify");
  if (process.env.PERF_LOG === "1") {
    console.log(
      `[perf] jsdom/DOMPurify carregado sob demanda em ${Math.round(
        performance.now() - t0
      )}ms (uma vez por processo)`
    );
  }
  // 2.26.0 é CJS; conforme o interop do bundler o objeto pode vir em `default`.
  const DOMPurify = ((mod as unknown as { default?: unknown }).default ??
    mod) as typeof import("isomorphic-dompurify").default;

  // Todo link de anotação abre em NOVA aba (não tirar o usuário do sistema),
  // com rel de segurança. O DOMPurify remove `target` por padrão, então o hook
  // (re)aplica depois da sanitização — vale também para anotações antigas.
  // Registrado UMA vez, aqui dentro, porque esta função só roda uma vez por
  // processo (o resultado fica memoizado em `sanitizerPromise`).
  //
  // IMAGEM DE BUCKET PRIVADO (task-files, cs-note-files, personal-files): o HTML gravado guarda
  // SÓ a referência ao arquivo (data-storage-path="bucket/caminho"), nunca uma
  // URL assinada — um token no HTML seria um link portador de longa duração,
  // anulando o bucket privado. O hook converte qualquer src assinada desses
  // buckets (do editor, que assina curto só para a prévia, ou de conteúdo
  // antigo) na referência e REMOVE o token. A leitura assina na hora, com o
  // mesmo prazo de 1h dos anexos (lib/private-image-refs). Buckets públicos
  // (note-images/note-files) não mudam.
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A" && node.hasAttribute("href")) {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
    if (node.tagName === "IMG") {
      const src = node.getAttribute("src") ?? "";
      const m = src.match(
        /\/storage\/v1\/object\/sign\/(task-files|cs-note-files|personal-files)\/([^?]+)/
      );
      if (m) {
        let path = m[2];
        try {
          path = decodeURIComponent(path);
        } catch {
          /* mantém como veio */
        }
        node.setAttribute("data-storage-path", `${m[1]}/${path}`);
        node.removeAttribute("src");
      } else if (/\/storage\/v1\/object\/sign\//.test(src)) {
        // Assinada de outro bucket: também não guardamos token nenhum.
        node.removeAttribute("src");
      }
    }
  });

  // Menções (@usuário) são um <span data-type="mention" data-id="<uuid>"
  // data-label="Nome">@Nome</span> inserido pelo editor. Precisamos preservar
  // ESSES atributos — o data-id (que liga a menção ao usuário) é o que faz a
  // menção sobreviver à sanitização. data-storage-path é a referência da
  // imagem em bucket privado (hook acima). ADD_ATTR amplia a allowlist SOMENTE
  // com esses atributos; o resto do sanitizador continua no padrão estrito
  // (scripts, handlers on*, etc. seguem barrados).
  return (html: string) =>
    DOMPurify.sanitize(html, {
      ADD_ATTR: ["data-type", "data-id", "data-label", "data-storage-path"],
    });
}

// Ponto ÚNICO de sanitização do HTML de anotações — leitura interna
// (loadCompanyNotes) e portal do cliente (passo 25). Devolve a função de
// sanitizar já pronta, para quem tem VÁRIOS HTMLs pagar o carregamento uma vez
// só e depois sanitizar em laço, de forma síncrona.
//
// Chame apenas quando houver HTML de verdade para limpar — assim uma tela sem
// anotações não carrega o jsdom.
export function getNoteSanitizer(): Promise<Sanitizer> {
  if (!sanitizerPromise) sanitizerPromise = loadSanitizer();
  return sanitizerPromise;
}

// Conveniência para um HTML avulso. Mesma força de sanitização e mesmo hook.
export async function sanitizeNoteHtml(html: string): Promise<string> {
  const sanitize = await getNoteSanitizer();
  return sanitize(html);
}

// Metadados de um documento anexo (guardados no JSONB company_notes.attachments;
// o arquivo em si vive no bucket note-files).
export type NoteAttachmentMeta = {
  path: string;
  name: string;
  size: number;
  mime: string;
};

export type NoteAttachmentView = NoteAttachmentMeta & { url: string };

// Uma anotação da empresa pronta para exibir (passo 24): conteúdo HTML do
// editor + autoria e auditoria de edição já resolvidas em nomes + anexos com
// URL pública pronta.
export type CompanyNoteView = {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  contentHtml: string;
  visibleToClient: boolean;
  // Origem da atualização: null (criada fora do quadro de Tráfego) ou 'traffic'
  // (criada pelo quadro de Tráfego). Em 'traffic' a área Tráfego fica TRAVADA
  // (não se remove) — o editor mostra o chip travado. Imutável no banco.
  origin: string | null;
  // Áreas de trabalho às quais a atualização se refere (ML, ERP, Site…). Pode
  // ter várias. Vazio nas 6 atualizações antigas anteriores ao campo ("sem
  // área") — não houve backfill; elas podem ser editadas depois.
  areas: NoteArea[];
  attachments: NoteAttachmentView[];
  createdAtISO: string;
  updatedAtISO: string | null;
  updatedByName: string | null;
  updatedByAvatarUrl: string | null;
  // Nº de respostas da conversa desta atualização, agregado no banco (RPC
  // company_note_reply_counts) — TODAS as respostas, independente do nível.
  replyCount: number;
};

// Uma resposta DIRIGIDA a uma atualização, pronta para exibir. Mesmo molde da
// resposta de chamado (TicketReplyView): parent_id aponta para outra resposta
// da MESMA atualização (nulo = resposta à atualização em si). O corpo já vem
// sanitizado no ponto único de leitura.
export type NoteReplyView = {
  id: string;
  noteId: string;
  parentId: string | null;
  bodyHtml: string;
  attachments: NoteAttachmentView[];
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  createdAtISO: string;
  editedAtISO: string | null;
};

function parseAttachments(raw: unknown, publicUrl: (path: string) => string): NoteAttachmentView[] {
  if (!Array.isArray(raw)) return [];
  const out: NoteAttachmentView[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    if (typeof a.path !== "string" || typeof a.name !== "string") continue;
    out.push({
      path: a.path,
      name: a.name,
      size: typeof a.size === "number" ? a.size : 0,
      mime: typeof a.mime === "string" ? a.mime : "",
      url: publicUrl(a.path),
    });
  }
  return out;
}

// Contagem de anotações por empresa (para o balão de atalho nas listas). UMA
// ida ao banco para TODAS as empresas da tela, agregada na RPC
// `company_note_counts` (SECURITY INVOKER — mesmo escopo da aba de Anotações
// pela RLS cn_select). Nunca contamos linhas no cliente (PostgREST trunca em
// 1000 sem aviso). Empresas sem anotação não voltam na RPC e ficam com 0.
export async function loadCompanyNoteCounts(
  supabase: Client
): Promise<Map<string, number>> {
  const { data } = await supabase.rpc("company_note_counts");
  const out = new Map<string, number>();
  for (const r of (data as { company_id: string; note_count: number }[] | null) ??
    []) {
    out.set(r.company_id, Number(r.note_count));
  }
  return out;
}

// Anotações de UMA empresa, mais recentes primeiro. A RLS (cn_select) já escopa
// admin (todas), consultor (empresas dele) e colaborador (empresas onde tem
// tarefa). Nomes de autor/editor vêm da display_names (a RLS de profiles não
// deixa o colaborador ler perfis alheios).
export async function loadCompanyNotes(
  supabase: Client,
  companyId: string
): Promise<CompanyNoteView[]> {
  const { data } = await supabase
    .from("company_notes")
    .select(
      "id, author_id, content_html, visible_to_client, origin, attachments, created_at, updated_at, updated_by, company_note_areas(area)"
    )
    .eq("company_id", companyId)
    .order("created_at", { ascending: false });

  type Row = {
    id: string;
    author_id: string;
    content_html: string;
    visible_to_client: boolean;
    origin: string | null;
    attachments: unknown;
    created_at: string;
    updated_at: string | null;
    updated_by: string | null;
    company_note_areas: { area: NoteArea }[] | null;
  };
  const rows = (data as Row[] | null) ?? [];
  // Empresa sem anotação nenhuma: sai antes de tocar no jsdom.
  if (rows.length === 0) return [];

  // Carrega o sanitizador em PARALELO com a resolução de nomes e a contagem de
  // respostas — o custo do jsdom (na primeira vez do processo) deixa de ser uma
  // onda extra. A contagem vem AGREGADA do banco (nunca do array carregado).
  const [people, sanitize, replyCountRes] = await Promise.all([
    resolvePeople(supabase, rows.flatMap((r) => [r.author_id, r.updated_by])),
    getNoteSanitizer(),
    supabase.rpc("company_note_reply_counts", { p_company: companyId }),
  ]);

  const replyCounts = new Map<string, number>();
  for (const r of (replyCountRes.data as
    | { note_id: string; reply_count: number }[]
    | null) ?? []) {
    replyCounts.set(r.note_id, Number(r.reply_count));
  }

  const publicUrl = (path: string) =>
    supabase.storage.from("note-files").getPublicUrl(path).data.publicUrl;

  return rows.map((r) => ({
    id: r.id,
    authorId: r.author_id,
    authorName: people.get(r.author_id)?.name ?? "(usuário removido)",
    authorAvatarUrl: people.get(r.author_id)?.avatarUrl ?? null,
    areas: sortNoteAreas((r.company_note_areas ?? []).map((a) => a.area)),
    attachments: parseAttachments(r.attachments, publicUrl),
    // Sanitiza no ponto único de leitura: o HTML vem do editor, mas quem grava
    // é o cliente (RLS) — nunca renderizar sem passar pelo DOMPurify (o mesmo
    // conteúdo é exposto ao cliente externo no portal do passo 25).
    contentHtml: sanitize(r.content_html),
    visibleToClient: r.visible_to_client,
    origin: r.origin,
    createdAtISO: r.created_at,
    updatedAtISO: r.updated_at,
    updatedByName: r.updated_by
      ? people.get(r.updated_by)?.name ?? null
      : null,
    updatedByAvatarUrl: r.updated_by
      ? people.get(r.updated_by)?.avatarUrl ?? null
      : null,
    replyCount: replyCounts.get(r.id) ?? 0,
  }));
}

// Respostas de UMA atualização, mais antigas primeiro (a conversa é lida de
// cima para baixo; o encadeamento é montado na tela pelo parent_id). A RLS
// cnr_select já escopa quem alcança a empresa da nota. O body_html é sanitizado
// no MESMO ponto único de leitura das anotações (getNoteSanitizer) — nunca
// renderizar sem passar por aqui, nunca importar dompurify no topo de rota.
export async function loadNoteReplies(
  supabase: Client,
  noteId: string
): Promise<NoteReplyView[]> {
  const { data, error } = await supabase
    .from("company_note_replies")
    .select(
      "id, note_id, parent_id, body_html, attachments, author_id, created_at, edited_at"
    )
    .eq("note_id", noteId)
    .order("created_at", { ascending: true });

  if (error) throw error;

  type Row = {
    id: string;
    note_id: string;
    parent_id: string | null;
    body_html: string;
    attachments: unknown;
    author_id: string;
    created_at: string;
    edited_at: string | null;
  };
  const rows = (data as Row[] | null) ?? [];
  if (rows.length === 0) return [];

  const [people, sanitize] = await Promise.all([
    resolvePeople(
      supabase,
      rows.map((r) => r.author_id)
    ),
    getNoteSanitizer(),
  ]);

  const publicUrl = (path: string) =>
    supabase.storage.from("note-files").getPublicUrl(path).data.publicUrl;

  return rows.map((r) => {
    const author = people.get(r.author_id);
    return {
      id: r.id,
      noteId: r.note_id,
      parentId: r.parent_id,
      bodyHtml: sanitize(r.body_html),
      attachments: parseAttachments(r.attachments, publicUrl),
      authorId: r.author_id,
      authorName: author?.name ?? "(usuário removido)",
      authorAvatarUrl: author?.avatarUrl ?? null,
      createdAtISO: r.created_at,
      editedAtISO: r.edited_at,
    };
  });
}
