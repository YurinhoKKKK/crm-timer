import type { NoteAttachmentMeta, NoteAttachmentView } from "@/lib/notes";

// Anexos de TAREFAS (descrição e resumo de finalização) — bucket PRIVADO
// "task-files", no padrão do cs-note-files: URL ASSINADA na leitura, policies
// de storage por alcance da empresa (user_reaches_company). O caminho é sempre
// {company_id}/{uuid}/{arquivo} — o primeiro segmento é o que a policy valida.

export const TASK_FILES_BUCKET = "task-files";

// 1h — mesmo TTL curto das notas do CS; cada leitura re-assina.
export const TASK_SIGNED_TTL = 3600;

// Cliente Supabase estrutural (serve o de servidor e o de navegador).
type StorageClient = {
  storage: {
    from(bucket: string): {
      createSignedUrls(
        paths: string[],
        ttl: number
      ): Promise<{
        data:
          | { path: string | null; signedUrl: string | null }[]
          | null;
      }>;
    };
  };
};

export function parseTaskAttachmentMeta(raw: unknown): NoteAttachmentMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: NoteAttachmentMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    if (typeof a.path !== "string" || typeof a.name !== "string") continue;
    out.push({
      path: a.path,
      name: a.name,
      size: typeof a.size === "number" ? a.size : 0,
      mime: typeof a.mime === "string" ? a.mime : "",
    });
  }
  return out;
}

// Assina em LOTE os caminhos (uma ida ao Storage). Quem não alcança a empresa
// não consegue assinar (policy do bucket) — o anexo fica sem URL.
export async function signTaskFiles(
  supabase: StorageClient,
  paths: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = Array.from(new Set(paths));
  if (unique.length === 0) return map;
  const { data } = await supabase.storage
    .from(TASK_FILES_BUCKET)
    .createSignedUrls(unique, TASK_SIGNED_TTL);
  for (const r of data ?? []) {
    if (r.path && r.signedUrl) map.set(r.path, r.signedUrl);
  }
  return map;
}

export function toTaskAttachmentViews(
  metas: NoteAttachmentMeta[],
  urls: Map<string, string>
): NoteAttachmentView[] {
  return metas.map((m) => ({ ...m, url: urls.get(m.path) ?? "" }));
}

// Extrai, NA ORDEM do documento, os caminhos (dentro do bucket task-files) das
// imagens embutidas no HTML. Duas formas convivem: a referência gravada
// (data-storage-path="task-files/{path}", sem token) e a URL assinada curta
// que o editor usa na prévia (…/object/sign/task-files/{path}?token=…).
export function extractTaskImagePaths(html: string | null | undefined): string[] {
  if (!html) return [];
  const out: string[] = [];
  const tagRe = /<img\b[^>]*>/gi;
  let tag: RegExpExecArray | null;
  while ((tag = tagRe.exec(html)) !== null) {
    const t = tag[0];
    const ref = t.match(
      /\bdata-storage-path\s*=\s*(?:"task-files\/([^"]+)"|'task-files\/([^']+)')/i
    );
    if (ref) {
      out.push(ref[1] ?? ref[2]);
      continue;
    }
    const src = t.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const hit = (src?.[1] ?? src?.[2] ?? "").match(
      /\/storage\/v1\/object\/sign\/task-files\/([^?"']+)/
    );
    if (hit) {
      try {
        out.push(decodeURIComponent(hit[1]));
      } catch {
        out.push(hit[1]);
      }
    }
  }
  return out;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

// Um item de mídia para o envio ao WhatsApp (Edge send-whatsapp).
export type TaskMediaItem = { path: string; name: string; mime: string };

// Monta a lista de mídias do envio: primeiro as IMAGENS na ordem em que
// aparecem no HTML, depois os ARQUIVOS anexados na ordem da lista.
export function buildTaskMediaList(
  html: string | null | undefined,
  attachments: NoteAttachmentMeta[]
): TaskMediaItem[] {
  const items: TaskMediaItem[] = [];
  for (const path of extractTaskImagePaths(html)) {
    const name = path.split("/").pop() ?? "imagem";
    const ext = (name.split(".").pop() ?? "").toLowerCase();
    items.push({ path, name, mime: IMAGE_MIME_BY_EXT[ext] ?? "image/png" });
  }
  for (const a of attachments) {
    items.push({ path: a.path, name: a.name, mime: a.mime });
  }
  return items;
}

// Validação no SERVIDOR dos metadados de anexo vindos do formulário: estrutura
// certa e caminho dentro da pasta da empresa (um caminho forjado para outra
// empresa é descartado — a policy do storage já barraria a leitura, mas não
// deixamos nem gravar a referência).
export function sanitizeTaskAttachmentInput(
  raw: unknown,
  companyId: string
): NoteAttachmentMeta[] {
  return parseTaskAttachmentMeta(raw).filter(
    (a) =>
      a.path.startsWith(`${companyId}/`) &&
      !a.path.includes("..") &&
      a.name.length <= 300
  );
}
