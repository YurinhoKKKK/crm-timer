// Conversão de HTML (dos editores rich text) para TEXTO PURO e vice-versa.
// FONTE ÚNICA do "texto plano" dos campos de tarefa que viraram HTML
// (description e completion_note): WhatsApp, activity_log (feed/histórico),
// prévias e qualquer outro lugar que precise do conteúdo como texto.
//
// Sem dependências (nem DOM): roda em server action, componente cliente e
// poderia rodar na Edge. Regras combinadas:
//   - listas viram "- item" (uma linha por item, inclusive checklists);
//   - links viram "texto (url)" (ou só a url, quando o texto é a própria url);
//   - imagens e arquivos embutidos SAEM do texto;
//   - blocos (p, h1–h6, div, blockquote, tr…) viram quebras de linha.

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      const n = parseInt(code.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    if (code.startsWith("#")) {
      const n = parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

// O conteúdo parece HTML de editor? Os campos antigos são texto puro; os novos
// sempre começam com uma tag (TipTap gera "<p>…", "<h1>…", "<ul>…"). Texto
// digitado à mão quase nunca começa com "<" — e, se começar, só muda o modo de
// EXIBIÇÃO (vai sanitizado do mesmo jeito).
export function looksLikeRichHtml(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^\s*<[a-zA-Z]/.test(value);
}

// HTML → texto puro.
export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return "";
  if (!looksLikeRichHtml(html)) return html; // já é texto puro (conteúdo antigo)

  let s = html;

  // Conteúdo irrelevante para texto (o sanitizador já barra script/style, mas
  // não custa) e imagens embutidas.
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<img\b[^>]*>/gi, "");

  // Links: <a href="url">texto</a> → "texto (url)". O texto interno pode ter
  // marcas (negrito etc.) — caem aqui mesmo.
  s = s.replace(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, h1: string | undefined, h2: string | undefined, inner: string) => {
      const href = decodeHtmlEntities(h1 ?? h2 ?? "").trim();
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim();
      if (!href) return text;
      if (!text || text === href) return href;
      return `${text} (${href})`;
    }
  );

  // Quebras explícitas e itens de lista. Cada <li> vira uma linha "- item"
  // (checklist incluso — o estado da caixinha não vai para o texto).
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");

  // Células de tabela: o parágrafo interno não deve quebrar linha; células da
  // mesma linha ficam separadas por espaço.
  s = s.replace(/<(td|th)\b[^>]*>\s*<p\b[^>]*>/gi, "");
  s = s.replace(/<\/p>\s*<\/(td|th)>/gi, " ");
  s = s.replace(/<\/(td|th)>/gi, " ");

  // Blocos: abrir/fechar vira quebra de linha.
  s = s.replace(
    /<\/?(p|div|h[1-6]|ul|ol|blockquote|pre|table|tr|figure|section|article|header|footer|hr)\b[^>]*\/?>/gi,
    "\n"
  );

  // O que sobrou de tag (strong, em, span, u, s, code, a sem href…) sai.
  s = s.replace(/<[^>]+>/g, "");

  s = decodeHtmlEntities(s);

  // Normaliza: espaços nas pontas das linhas, no máximo UMA linha em branco
  // seguida, e as bordas limpas. Um marcador de lista que ficou sozinho (o
  // conteúdo do <li> vem em <p>, que vira outra linha) é colado ao item.
  const rawLines = s.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim());
  const lines: string[] = [];
  let pendingMarker = false;
  for (const line of rawLines) {
    if (line === "-") {
      pendingMarker = true;
      continue;
    }
    if (!line) {
      if (!pendingMarker) lines.push("");
      continue;
    }
    lines.push(pendingMarker ? `- ${line}` : line);
    pendingMarker = false;
  }

  let out = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // Itens consecutivos de lista ficam em linhas seguidas, sem branco no meio
  // (laço até estabilizar: cada passada cola um par).
  let prev: string;
  do {
    prev = out;
    out = out.replace(/(\n|^)(- [^\n]*)\n\n(?=- )/g, "$1$2\n");
  } while (out !== prev);
  return out;
}

// Texto puro antigo → HTML para EDITAR no rich text sem perder as quebras de
// linha (TipTap trataria "\n" como espaço). Escapa tudo; cada linha vira <p>.
export function plainTextToHtml(text: string | null | undefined): string {
  if (!text) return "";
  if (looksLikeRichHtml(text)) return text; // já é HTML de editor
  const esc = (v: string) =>
    v
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  return text
    .split("\n")
    .map((line) => (line.trim() ? `<p>${esc(line)}</p>` : "<p></p>"))
    .join("");
}

// O conteúdo do editor está efetivamente vazio? Vazio = sem texto E sem imagem
// (uma foto colada sem legenda é conteúdo válido).
export function richTextIsEmpty(html: string | null | undefined): boolean {
  if (!html) return true;
  if (/<img\b/i.test(html)) return false;
  return htmlToPlainText(html).trim().length === 0;
}
