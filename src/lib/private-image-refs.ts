// Imagens embutidas de BUCKETS PRIVADOS (task-files, cs-note-files): o HTML
// gravado guarda só a REFERÊNCIA data-storage-path="bucket/caminho" (o
// sanitizador converte e remove qualquer token — ver lib/notes.ts). Aqui vive
// a outra metade: na LEITURA, coletar as referências, assinar na hora com o
// MESMO prazo curto dos anexos (1h) e injetar o src para exibir/editar.

export const PRIVATE_IMAGE_TTL = 3600; // 1h — igual aos anexos; re-assina a cada leitura.

// Coleta, na ordem, as referências "bucket/caminho" das imagens de um HTML.
export function collectImageRefs(html: string | null | undefined): string[] {
  if (!html) return [];
  const out: string[] = [];
  const re = /<img\b[^>]*\bdata-storage-path\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    out.push(m[1] ?? m[2]);
  }
  return out;
}

// Injeta o src assinado ao lado de cada data-storage-path (o atributo fica,
// para a referência sobreviver a novas gravações). Referência sem URL (sem
// acesso ou arquivo removido) fica sem src — a imagem aparece quebrada só para
// quem de fato não alcança.
export function injectImageSrcs(
  html: string,
  urls: Map<string, string>
): string {
  return html.replace(
    /<img\b([^>]*?)\bdata-storage-path\s*=\s*(?:"([^"]+)"|'([^']+)')([^>]*?)>/gi,
    (full, before: string, refA: string | undefined, refB: string | undefined, after: string) => {
      const ref = refA ?? refB ?? "";
      const url = urls.get(ref);
      if (!url) return full;
      // Remove um src antigo que porventura exista e injeta o assinado.
      const rest = `${before} ${after}`.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
      return `<img src="${url}" data-storage-path="${ref}"${rest.replace(/\s+/g, " ").trimEnd()}>`;
    }
  );
}

// Cliente Supabase estrutural (servidor ou navegador).
type StorageClient = {
  storage: {
    from(bucket: string): {
      createSignedUrls(
        paths: string[],
        ttl: number
      ): Promise<{
        data: { path: string | null; signedUrl: string | null }[] | null;
      }>;
    };
  };
};

// Assina em LOTE as referências (agrupadas por bucket; uma ida ao Storage por
// bucket). Quem não alcança o arquivo (policy) simplesmente não recebe URL.
export async function signImageRefs(
  supabase: StorageClient,
  refs: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const byBucket = new Map<string, string[]>();
  for (const ref of Array.from(new Set(refs))) {
    const slash = ref.indexOf("/");
    if (slash <= 0) continue;
    const bucket = ref.slice(0, slash);
    const path = ref.slice(slash + 1);
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket)!.push(path);
  }
  await Promise.all(
    Array.from(byBucket.entries()).map(async ([bucket, paths]) => {
      const { data } = await supabase.storage
        .from(bucket)
        .createSignedUrls(paths, PRIVATE_IMAGE_TTL);
      for (const r of data ?? []) {
        if (r.path && r.signedUrl) map.set(`${bucket}/${r.path}`, r.signedUrl);
      }
    })
  );
  return map;
}

// Conveniência: sanitizado → pronto para exibir/editar (assina e injeta).
export async function hydrateImageRefs(
  supabase: StorageClient,
  html: string
): Promise<string> {
  const refs = collectImageRefs(html);
  if (refs.length === 0) return html;
  const urls = await signImageRefs(supabase, refs);
  return injectImageSrcs(html, urls);
}
