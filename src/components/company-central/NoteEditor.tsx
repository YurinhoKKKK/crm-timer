"use client";

import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import type { EditorView } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TextAlign from "@tiptap/extension-text-align";
import Highlight from "@tiptap/extension-highlight";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import Mention from "@tiptap/extension-mention";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  FileText,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Paperclip,
  Redo2,
  SquareCode,
  Strikethrough,
  TextQuote,
  Table as TableIcon,
  Underline,
  Undo2,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase-browser";
import { btnPrimary, btnSecondary, inputClass } from "@/lib/ui";
import { formatBytes } from "@/lib/format";
import { ATTACHMENT_ACCEPT, checkAttachment } from "@/lib/attachments";
import type { NoteAttachmentMeta } from "@/lib/notes";
import type { NoteArea } from "@/lib/types";
import { NOTE_AREAS, NOTE_AREA_COLORS, NOTE_AREA_LOCKED_TITLE } from "@/lib/note-areas";
import type { MentionContext, MentionUser } from "@/lib/mentions";
import { fetchMentionableUsers } from "@/lib/mention-actions";
import { buildMentionSuggestion } from "./mention-suggestion";
import { ResizableImage } from "./resizable-image";

const MAX_IMAGE_MB = 5;

// Onde os anexos deste editor vivem. Atualizações normais: buckets PÚBLICOS
// (note-images/note-files) com URL pública. Atualizações do CS: bucket PRIVADO
// admin-only (cs-note-files) com URL ASSINADA — a imagem embutida no HTML só é
// vista por quem alcança a nota (admins, pela RLS de cs_notes).
//
// pathPrefix (opcional): quando presente, o caminho do upload vira
// {pathPrefix}/{uuid}/{nome-do-arquivo} em vez de {userId}/{uuid}.{ext}.
// Usado pelos anexos de TAREFA (bucket task-files), cuja policy valida o
// primeiro segmento como o company_id da empresa.
export type EditorStorage = {
  imagesBucket: string;
  filesBucket: string;
  signed: boolean;
  pathPrefix?: string;
};

// Controle da sessão de uploads para o modo EMBUTIDO (editor dentro de um
// formulário maior): o pai chama discard() ao cancelar (apaga do Storage o que
// subiu nesta edição) e commit() após salvar (os uploads passam a pertencer ao
// registro).
export type EditorUploadSession = { discard: () => void; commit: () => void };

const DEFAULT_STORAGE: EditorStorage = {
  imagesBucket: "note-images",
  filesBucket: "note-files",
  signed: false,
};

// Expiração CURTA para a URL assinada da imagem embutida: ela serve só para a
// PRÉVIA no editor. O que vai ao banco é a referência ao arquivo
// (data-storage-path) — o sanitizador no servidor extrai o caminho desta URL e
// remove o token (lib/notes.ts); a leitura re-assina a cada exibição. Um token
// longo no HTML seria um link portador de anos, anulando o bucket privado.
const SIGNED_IMAGE_TTL = 3600;

// Os formatos aceitos como anexo (documentos, áudio e comprimidos, além das
// imagens que vão inline), o `accept` do input e a validação de tipo/tamanho
// vivem em @/lib/attachments (fonte única com a exibição).

// Paletas discretas, coerentes com a marca (risd como primeiro acento).
const TEXT_COLORS = [
  { value: "#3145ff", label: "Azul Monvatti" },
  { value: "#1d4ed8", label: "Azul escuro" },
  { value: "#16a34a", label: "Verde" },
  { value: "#d97706", label: "Âmbar" },
  { value: "#dc2626", label: "Vermelho" },
  { value: "#7c3aed", label: "Roxo" },
  { value: "#db2777", label: "Rosa" },
  { value: "#6b7280", label: "Cinza" },
];

const HIGHLIGHT_COLORS = [
  { value: "#fef08a", label: "Amarelo" },
  { value: "#bbf7d0", label: "Verde" },
  { value: "#bfdbfe", label: "Azul" },
  { value: "#fbcfe8", label: "Rosa" },
  { value: "#fed7aa", label: "Laranja" },
  { value: "#e9d5ff", label: "Lilás" },
];

type MenuKey = "color" | "highlight" | "link" | "table";

// Botão da toolbar: ícone + tooltip + estados de hover/ativo. O onMouseDown
// com preventDefault mantém a seleção do editor ao clicar.
function TBtn({
  onClick,
  active = false,
  disabled = false,
  label,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  label: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`flex h-8 w-8 items-center justify-center rounded-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
        active
          ? "bg-brand-tint text-risd"
          : "text-fg-muted hover:bg-surface-2 hover:text-fg"
      } ${disabled ? "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-fg-muted" : ""}`}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden="true" />;
}

// Botão com painel suspenso (cores, destaque, link, tabela). Fecha ao clicar
// fora; o gatilho e o painel vivem no mesmo contêiner para o clique no próprio
// botão não "fechar e reabrir".
function TMenu({
  open,
  onOpenChange,
  active = false,
  label,
  icon,
  children,
  panelClass = "",
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  active?: boolean;
  label: string;
  icon: ReactNode;
  children: ReactNode;
  panelClass?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, onOpenChange]);

  return (
    <div ref={ref} className="relative">
      <TBtn
        onClick={() => onOpenChange(!open)}
        active={active || open}
        label={label}
      >
        {icon}
      </TBtn>
      {open && (
        <div
          className={`absolute left-0 top-full z-20 mt-1 rounded-lg border border-line bg-surface p-2 shadow-pop ${panelClass}`}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function MenuItem({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="block w-full whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm text-fg transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
    >
      {children}
    </button>
  );
}

// Editor rich text das anotações da empresa (passo 24), nível "Word/Notion":
// formatação, cores/destaque, alinhamento, listas (inclusive checklist),
// citação/código/linha, links por popover, tabelas e imagens — por botão,
// COLADAS (Ctrl+V) ou arrastadas, com upload automático ao Storage. O toggle
// "visível ao cliente" nasce DESMARCADO — toda anotação é interna por padrão.
export default function NoteEditor({
  userId,
  initialHTML = "",
  initialVisible = false,
  initialAttachments = [],
  initialAreas = [],
  // Áreas TRAVADAS: sempre presentes e não desmarcáveis (chip visível, com
  // title). Usado pelo quadro de Tráfego (área 'trafego' presa às notas criadas
  // lá, e às que já têm origin='traffic' quando editadas na central).
  lockedAreas = [],
  saveLabel = "Salvar atualização",
  // Trava externa do botão de salvar (além do busy/upload): usada quando um
  // campo FORA do editor ainda não está válido — ex.: a empresa obrigatória do
  // chamado. Com o title, o usuário entende por que está desabilitado.
  saveDisabled = false,
  saveDisabledTitle,
  // Destino/visibilidade dos anexos (imagens inline e documentos). Padrão =
  // buckets públicos das Atualizações; o CS passa o bucket privado admin-only.
  storage = DEFAULT_STORAGE,
  // Texto do placeholder do editor. Quando não informado, deriva do contexto:
  // no de Atualizações (com noção de cliente) fala "atualização"; nos reusos
  // internos sem cliente (chamados de suporte) fica neutro, para não introduzir
  // a palavra "atualização" onde ela não faz sentido.
  placeholder,
  // Toggle "visível ao cliente": presente por padrão (anotações). Some quando o
  // editor é reusado num contexto 100% interno sem noção de cliente — ex.: os
  // chamados de suporte —, sem mudar o comportamento nas anotações. `visible`
  // fica travado em false nesse caso e é passado assim para o onSave (ignorado).
  showClientVisibility = true,
  // Seleção de ÁREAS (múltipla e obrigatória) da atualização. Presente por
  // padrão (atualizações). Some nos reusos 100% internos sem noção de área —
  // ex.: chamados de suporte —, quando a lista de áreas é ignorada no onSave.
  showAreas = true,
  // Contexto de MENÇÃO (@usuário). Quando presente, o editor habilita o seletor
  // de @ com as pessoas que alcançam aquele contexto (buscadas no servidor). A
  // gravação/validação das menções acontece FORA daqui — o pai chama
  // syncMentions após salvar, a partir do conteúdo salvo. Ausente = sem menção.
  mentionContext,
  // Offset do topo da barra de ferramentas (sticky). Na página, compensa o
  // header fixo do AppShell (60px). Dentro de um painel lateral, cujo contêiner
  // de rolagem começa logo abaixo do próprio cabeçalho, deve ser "0px" — senão
  // sobra um vão morto acima da barra e o cursor nasce atrás dela.
  toolbarOffset = "60px",
  // Modo EMBUTIDO: o editor vive dentro de um formulário maior (ex.: descrição
  // da tarefa). Sem rodapé de salvar/cancelar — o pai lê o conteúdo via
  // onChange/onAttachmentsChange e controla a sessão de uploads por
  // uploadSessionRef. onSave/onCancel são ignorados.
  embedded = false,
  // Foco automático: o cursor nasce DENTRO do editor (no fim do conteúdo)
  // assim que ele monta. Usado quando a edição abre por um clique explícito
  // (ex.: "Adicionar descrição" do espaço pessoal); padrão desligado para
  // não roubar o foco nas telas que montam o editor junto com o resto.
  autoFocus = false,
  onChange,
  onAttachmentsChange,
  onUploadingChange,
  uploadSessionRef,
  // Enquanto preenchido, uploads ficam BLOQUEADOS e o motivo aparece como aviso
  // (ex.: "Escolha a empresa antes de anexar"). Texto digitado segue livre.
  uploadsDisabledReason = null,
  // Aviso mostrado quando o pathPrefix muda no meio do preenchimento (os
  // uploads da edição são descartados). Reusos fora da tarefa de empresa
  // (ex.: espaço pessoal, cujo prefixo é o dono) passam o texto adequado.
  pathChangeNotice = "A empresa mudou: os arquivos anexados foram descartados. Anexe novamente.",
  onSave,
  onCancel,
}: {
  userId: string;
  initialHTML?: string;
  initialVisible?: boolean;
  initialAttachments?: NoteAttachmentMeta[];
  initialAreas?: NoteArea[];
  lockedAreas?: NoteArea[];
  saveLabel?: string;
  saveDisabled?: boolean;
  saveDisabledTitle?: string;
  storage?: EditorStorage;
  placeholder?: string;
  showClientVisibility?: boolean;
  showAreas?: boolean;
  mentionContext?: MentionContext;
  toolbarOffset?: string;
  embedded?: boolean;
  autoFocus?: boolean;
  onChange?: (html: string, isEmpty: boolean) => void;
  onAttachmentsChange?: (attachments: NoteAttachmentMeta[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  uploadSessionRef?: MutableRefObject<EditorUploadSession | null>;
  uploadsDisabledReason?: string | null;
  pathChangeNotice?: string;
  onSave?: (
    html: string,
    visibleToClient: boolean,
    attachments: NoteAttachmentMeta[],
    areas: NoteArea[]
  ) => Promise<{ error?: string | null } | void>;
  onCancel?: () => void;
}) {
  const [visible, setVisible] = useState(initialVisible);
  // As áreas travadas entram sempre (mesmo que não estejam em initialAreas, ex.:
  // nova nota do Tráfego) e não saem.
  const [areas, setAreas] = useState<NoteArea[]>(() =>
    Array.from(new Set<NoteArea>([...initialAreas, ...lockedAreas]))
  );
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Erro transitório (upload): só aparece quando ocorre e some sozinho.
  const [imgError, setImgError] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuKey | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [attachments, setAttachments] =
    useState<NoteAttachmentMeta[]>(initialAttachments);
  const fileRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  // Arquivos subidos NESTA edição (ainda não salvos na anotação): se o usuário
  // remover o chip ou cancelar, dá para apagar do Storage sem quebrar nada.
  const newPathsRef = useRef<Set<string>>(new Set());
  // Imagens subidas NESTA edição (src no documento → caminho no Storage): ao
  // cancelar/descartar, também saem do Storage (não viram órfãs).
  const newImagesRef = useRef<Map<string, string>>(new Map());
  // Callbacks do modo embutido em refs — o editor TipTap é criado uma vez.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onAttachmentsChangeRef = useRef(onAttachmentsChange);
  onAttachmentsChangeRef.current = onAttachmentsChange;
  const uploadsDisabledRef = useRef(uploadsDisabledReason);
  uploadsDisabledRef.current = uploadsDisabledReason;
  // O destino dos uploads por REF: os handlers de colar/arrastar do TipTap são
  // criados uma única vez e capturariam o storage do primeiro render — nas
  // tarefas o pathPrefix (empresa) muda depois que o editor já existe.
  const storageRef = useRef(storage);
  storageRef.current = storage;
  // Pessoas marcáveis no contexto (buscadas do servidor uma vez). O seletor de
  // @ lê deste ref, então a lista carregar depois não obriga a recriar o editor.
  const mentionUsersRef = useRef<MentionUser[]>([]);

  useEffect(() => {
    if (!imgError) return;
    const t = setTimeout(() => setImgError(null), 6000);
    return () => clearTimeout(t);
  }, [imgError]);

  // Carrega, uma vez, quem pode ser marcado neste contexto. A lista já vem
  // filtrada por acesso no servidor (RPC mentionable_users).
  useEffect(() => {
    if (!mentionContext) return;
    let active = true;
    fetchMentionableUsers(mentionContext.sourceType, mentionContext.companyId)
      .then((list) => {
        if (active) mentionUsersRef.current = list;
      })
      .catch(() => {
        /* silencioso: sem lista, o @ apenas não sugere ninguém */
      });
    return () => {
      active = false;
    };
  }, [mentionContext]);

  // Nome seguro para a chave do Storage (mantém a extensão e algo legível).
  function safeStorageName(name: string): string {
    const dot = name.lastIndexOf(".");
    const base =
      (dot > 0 ? name.slice(0, dot) : name)
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-zA-Z0-9._-]+/g, "_")
        .slice(0, 80) || "arquivo";
    const ext =
      dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
    return ext ? `${base}.${ext}` : base;
  }

  // Caminho do upload: com pathPrefix (tarefas) é {prefix}/{uuid}/{arquivo} —
  // a policy do bucket valida o primeiro segmento. Sem prefixo, o padrão das
  // anotações: pasta do próprio usuário.
  function buildUploadPath(fileName: string, fallbackExt: string): string {
    if (storageRef.current.pathPrefix) {
      return `${storageRef.current.pathPrefix}/${crypto.randomUUID()}/${safeStorageName(fileName)}`;
    }
    return `${userId}/${crypto.randomUUID()}.${fallbackExt}`;
  }

  // Sobe a imagem para o Storage e insere no documento (na seleção atual ou,
  // no arrastar-e-soltar, na posição do cursor de drop). Usada pelo botão,
  // pelo Ctrl+V e pelo drag-and-drop.
  async function uploadAndInsert(file: File, view: EditorView, pos?: number) {
    if (!file.type.startsWith("image/")) return;
    if (uploadsDisabledRef.current) {
      setImgError(uploadsDisabledRef.current);
      return;
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      setImgError(`A imagem deve ter no máximo ${MAX_IMAGE_MB} MB.`);
      return;
    }
    setUploading((n) => n + 1);
    try {
      const supabase = createClient();
      const ext = (file.name.split(".").pop() || "png").toLowerCase();
      const path = buildUploadPath(file.name, ext);
      const { error: upError } = await supabase.storage
        .from(storageRef.current.imagesBucket)
        .upload(path, file, { contentType: file.type || undefined });
      if (upError) {
        setImgError(`Falha ao enviar a imagem: ${upError.message}`);
        return;
      }
      // Bucket privado (CS): URL ASSINADA (longa) embutida no HTML. Público: URL
      // pública direta.
      let src: string | null = null;
      if (storageRef.current.signed) {
        const { data } = await supabase.storage
          .from(storageRef.current.imagesBucket)
          .createSignedUrl(path, SIGNED_IMAGE_TTL);
        src = data?.signedUrl ?? null;
      } else {
        src = supabase.storage.from(storageRef.current.imagesBucket).getPublicUrl(path).data
          .publicUrl;
      }
      if (!src) {
        setImgError("Falha ao gerar o endereço da imagem.");
        return;
      }
      newImagesRef.current.set(src, path);
      const node = view.state.schema.nodes.image.create({ src });
      const tr =
        pos != null
          ? view.state.tr.insert(pos, node)
          : view.state.tr.replaceSelectionWith(node);
      view.dispatch(tr);
    } finally {
      setUploading((n) => n - 1);
    }
  }

  // Anexa um arquivo (documento, áudio ou comprimido): valida tipo/tamanho (por
  // extensão + MIME tolerante), sobe no bucket de arquivos e adiciona aos
  // metadados da anotação (gravados no salvar).
  async function uploadAttachment(file: File) {
    if (uploadsDisabledRef.current) {
      setImgError(uploadsDisabledRef.current);
      return;
    }
    const check = checkAttachment(file);
    if (!check.ok) {
      setImgError(check.message);
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    setUploading((n) => n + 1);
    try {
      const supabase = createClient();
      const path = buildUploadPath(file.name, ext);
      const { error: upError } = await supabase.storage
        .from(storageRef.current.filesBucket)
        .upload(path, file, { contentType: file.type || undefined });
      if (upError) {
        setImgError(`Falha ao enviar o documento: ${upError.message}`);
        return;
      }
      newPathsRef.current.add(path);
      setAttachments((prev) => [
        ...prev,
        { path, name: file.name, size: file.size, mime: file.type || "" },
      ]);
    } finally {
      setUploading((n) => n - 1);
    }
  }

  function removeAttachment(path: string) {
    setAttachments((prev) => prev.filter((a) => a.path !== path));
    // Subiu agora e ainda não foi salvo: pode apagar do Storage sem risco.
    if (newPathsRef.current.has(path)) {
      newPathsRef.current.delete(path);
      void createClient().storage.from(storageRef.current.filesBucket).remove([path]);
    }
  }

  // Descarta do Storage TODOS os uploads desta edição (arquivos E imagens) —
  // cancelamento os deixaria órfãos.
  function discardFreshUploads() {
    const files = Array.from(newPathsRef.current);
    if (files.length > 0) {
      void createClient().storage.from(storageRef.current.filesBucket).remove(files);
      newPathsRef.current.clear();
    }
    const images = Array.from(newImagesRef.current.values());
    if (images.length > 0) {
      void createClient().storage.from(storageRef.current.imagesBucket).remove(images);
      newImagesRef.current.clear();
    }
  }

  function commitFreshUploads() {
    newPathsRef.current.clear();
    newImagesRef.current.clear();
  }

  function handleCancel() {
    discardFreshUploads();
    onCancel?.();
  }

  const editor = useEditor({
    // Evita mismatch de hidratação no App Router (TipTap v3 + SSR) e mantém a
    // toolbar refletindo a formatação sob o cursor.
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    autofocus: autoFocus ? "end" : false,
    // Modo embutido: o pai acompanha o conteúdo a cada mudança.
    onUpdate: ({ editor: e }) => {
      onChangeRef.current?.(e.getHTML(), e.isEmpty);
    },
    extensions: [
      StarterKit.configure({ link: false }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        // Colar uma URL sobre um texto selecionado vira link automaticamente.
        linkOnPaste: true,
        defaultProtocol: "https",
      }),
      ResizableImage,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({
        placeholder:
          placeholder ??
          (showClientVisibility ? "Escreva a atualização…" : "Escreva aqui…"),
      }),
      // Menção só entra quando há contexto. O nó grava data-id (o usuário) e
      // data-label (o nome no momento) — o id é o que o servidor valida e o
      // nome é o que sobrevive caso a pessoa saia do sistema.
      ...(mentionContext
        ? [
            Mention.configure({
              HTMLAttributes: { class: "mention" },
              suggestion: buildMentionSuggestion(
                () => mentionUsersRef.current,
                mentionContext.sourceType === "chamado" ||
                  mentionContext.sourceType === "chamado_resposta"
                  ? "Só aparecem pessoas da equipe."
                  : "Só aparecem pessoas com acesso a esta empresa."
              ),
            }),
          ]
        : []),
    ],
    content: initialHTML,
    editorProps: {
      attributes: { class: "rich-text" },
      // Ctrl+V com imagem na área de transferência (ex.: print) → upload.
      handlePaste: (view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter(
          (f) => f.type.startsWith("image/")
        );
        if (files.length === 0) return false;
        event.preventDefault();
        for (const f of files) void uploadAndInsert(f, view);
        return true;
      },
      // Arrastar e soltar imagem no editor → upload na posição do drop.
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
          f.type.startsWith("image/")
        );
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        for (const f of files) void uploadAndInsert(f, view, coords?.pos);
        return true;
      },
    },
  });

  // Modo embutido: entrega ao pai o controle da sessão de uploads (descartar ao
  // cancelar, confirmar após salvar). Reatribuído a cada render para fechar
  // sobre o storage atual.
  useEffect(() => {
    if (!uploadSessionRef) return;
    uploadSessionRef.current = {
      discard: discardFreshUploads,
      commit: commitFreshUploads,
    };
    return () => {
      uploadSessionRef.current = null;
    };
  });

  // Modo embutido: avisa o pai quando a lista de anexos muda.
  useEffect(() => {
    onAttachmentsChangeRef.current?.(attachments);
  }, [attachments]);

  // Modo embutido: o pai desabilita o próprio salvar enquanto há upload.
  const onUploadingChangeRef = useRef(onUploadingChange);
  onUploadingChangeRef.current = onUploadingChange;
  useEffect(() => {
    onUploadingChangeRef.current?.(uploading > 0);
  }, [uploading]);

  // O prefixo de caminho mudou (ex.: trocaram a EMPRESA da tarefa no meio do
  // preenchimento): os uploads desta edição pertencem à pasta da empresa
  // anterior e seriam ilegíveis para quem só alcança a nova. Remove do
  // documento e do Storage, avisando. Texto digitado fica intacto.
  const prevPrefixRef = useRef(storage.pathPrefix);
  useEffect(() => {
    const prev = prevPrefixRef.current;
    prevPrefixRef.current = storage.pathPrefix;
    if (prev === storage.pathPrefix) return;
    const hadUploads =
      newPathsRef.current.size > 0 || newImagesRef.current.size > 0;
    if (!hadUploads) return;

    const srcs = new Set(newImagesRef.current.keys());
    if (editor && srcs.size > 0) {
      const { state } = editor;
      const tr = state.tr;
      const ranges: { from: number; to: number }[] = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name === "image" && srcs.has(node.attrs.src as string)) {
          ranges.push({ from: pos, to: pos + node.nodeSize });
        }
      });
      for (const r of ranges.reverse()) tr.delete(r.from, r.to);
      if (ranges.length > 0) editor.view.dispatch(tr);
    }
    const freshFiles = new Set(newPathsRef.current);
    if (freshFiles.size > 0) {
      setAttachments((list) => list.filter((a) => !freshFiles.has(a.path)));
    }
    discardFreshUploads();
    setImgError(pathChangeNotice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storage.pathPrefix, editor]);

  function openLinkMenu() {
    if (!editor) return;
    if (menu === "link") {
      setMenu(null);
      return;
    }
    setLinkUrl((editor.getAttributes("link").href as string | undefined) ?? "");
    setMenu("link");
  }

  function applyLink() {
    if (!editor) return;
    const url = linkUrl.trim();
    if (!url) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setMenu(null);
      return;
    }
    const href = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
    const { empty } = editor.state.selection;
    if (empty && !editor.isActive("link")) {
      // Sem seleção: insere a própria URL já como link.
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "text", text: href, marks: [{ type: "link", attrs: { href } }] },
        ])
        .run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
    setMenu(null);
  }

  async function handleSave() {
    if (!editor || busy || !onSave) return;
    if (editor.isEmpty) {
      setSaveError("Escreva algo antes de salvar.");
      return;
    }
    // Área é obrigatória (pelo menos uma) para o que é criado/editado a partir
    // de agora — as atualizações antigas "sem área" só recaem nesta regra se
    // forem reeditadas. Vale só quando o seletor de áreas está presente.
    if (showAreas && areas.length === 0) {
      setSaveError("Escolha pelo menos uma área.");
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const res = await onSave(editor.getHTML(), visible, attachments, areas);
      if (res && "error" in res && res.error) {
        setSaveError(res.error);
      } else {
        // Salvou: os uploads desta edição agora pertencem à anotação.
        commitFreshUploads();
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  }

  const swatchClass =
    "h-6 w-6 rounded-full border border-line transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd";
  const inTable = !!editor?.isActive("table");

  return (
    <div className="rounded-xl border border-line bg-surface shadow-card">
      {/* Toolbar: histórico | títulos | formatação | cor/destaque | alinhamento
          | listas | blocos | inserção. Sticky: acompanha o scroll da página
          (top compensa o header fixo do AppShell) para formatar textos longos. */}
      <div
        role="toolbar"
        aria-label="Formatação"
        style={{ top: toolbarOffset }}
        className="sticky z-10 flex flex-wrap items-center gap-0.5 rounded-t-xl border-b border-line bg-surface px-2 py-1.5"
      >
        <TBtn
          onClick={() => editor?.chain().focus().undo().run()}
          disabled={!editor?.can().undo()}
          label="Desfazer (Ctrl+Z)"
        >
          <Undo2 size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().redo().run()}
          disabled={!editor?.can().redo()}
          label="Refazer (Ctrl+Y)"
        >
          <Redo2 size={16} />
        </TBtn>

        <Divider />

        <TBtn
          onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
          active={!!editor?.isActive("heading", { level: 1 })}
          label="Título 1"
        >
          <Heading1 size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          active={!!editor?.isActive("heading", { level: 2 })}
          label="Título 2"
        >
          <Heading2 size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          active={!!editor?.isActive("heading", { level: 3 })}
          label="Título 3"
        >
          <Heading3 size={16} />
        </TBtn>

        <Divider />

        <TBtn
          onClick={() => editor?.chain().focus().toggleBold().run()}
          active={!!editor?.isActive("bold")}
          label="Negrito (Ctrl+B)"
        >
          <Bold size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          active={!!editor?.isActive("italic")}
          label="Itálico (Ctrl+I)"
        >
          <Italic size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
          active={!!editor?.isActive("underline")}
          label="Sublinhado (Ctrl+U)"
        >
          <Underline size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleStrike().run()}
          active={!!editor?.isActive("strike")}
          label="Tachado"
        >
          <Strikethrough size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleCode().run()}
          active={!!editor?.isActive("code")}
          label="Código inline"
        >
          <Code size={16} />
        </TBtn>

        <TMenu
          open={menu === "color"}
          onOpenChange={(v) => setMenu(v ? "color" : null)}
          active={!!editor?.getAttributes("textStyle").color}
          label="Cor do texto"
          icon={<Baseline size={16} />}
        >
          <div className="flex items-center gap-1.5">
            {TEXT_COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                title={c.label}
                aria-label={`Cor ${c.label}`}
                onClick={() => {
                  editor?.chain().focus().setColor(c.value).run();
                  setMenu(null);
                }}
                className={swatchClass}
                style={{ backgroundColor: c.value }}
              />
            ))}
          </div>
          <MenuItem
            onClick={() => {
              editor?.chain().focus().unsetColor().run();
              setMenu(null);
            }}
          >
            Remover cor
          </MenuItem>
        </TMenu>

        <TMenu
          open={menu === "highlight"}
          onOpenChange={(v) => setMenu(v ? "highlight" : null)}
          active={!!editor?.isActive("highlight")}
          label="Destacar texto"
          icon={<Highlighter size={16} />}
        >
          <div className="flex items-center gap-1.5">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                title={c.label}
                aria-label={`Destaque ${c.label}`}
                onClick={() => {
                  editor
                    ?.chain()
                    .focus()
                    .toggleHighlight({ color: c.value })
                    .run();
                  setMenu(null);
                }}
                className={swatchClass}
                style={{ backgroundColor: c.value }}
              />
            ))}
          </div>
          <MenuItem
            onClick={() => {
              editor?.chain().focus().unsetHighlight().run();
              setMenu(null);
            }}
          >
            Remover destaque
          </MenuItem>
        </TMenu>

        <Divider />

        <TBtn
          onClick={() => editor?.chain().focus().toggleTextAlign("left").run()}
          active={!!editor?.isActive({ textAlign: "left" })}
          label="Alinhar à esquerda"
        >
          <AlignLeft size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleTextAlign("center").run()}
          active={!!editor?.isActive({ textAlign: "center" })}
          label="Centralizar"
        >
          <AlignCenter size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleTextAlign("right").run()}
          active={!!editor?.isActive({ textAlign: "right" })}
          label="Alinhar à direita"
        >
          <AlignRight size={16} />
        </TBtn>
        <TBtn
          onClick={() =>
            editor?.chain().focus().toggleTextAlign("justify").run()
          }
          active={!!editor?.isActive({ textAlign: "justify" })}
          label="Justificar"
        >
          <AlignJustify size={16} />
        </TBtn>

        <Divider />

        <TBtn
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          active={!!editor?.isActive("bulletList")}
          label="Lista com marcadores"
        >
          <List size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          active={!!editor?.isActive("orderedList")}
          label="Lista numerada"
        >
          <ListOrdered size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleTaskList().run()}
          active={!!editor?.isActive("taskList")}
          label="Lista de tarefas"
        >
          <ListTodo size={16} />
        </TBtn>

        <Divider />

        <TBtn
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          active={!!editor?.isActive("blockquote")}
          label="Citação"
        >
          <TextQuote size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          active={!!editor?.isActive("codeBlock")}
          label="Bloco de código"
        >
          <SquareCode size={16} />
        </TBtn>
        <TBtn
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          label="Linha horizontal"
        >
          <Minus size={16} />
        </TBtn>

        <Divider />

        <TMenu
          open={menu === "link"}
          onOpenChange={(v) => (v ? openLinkMenu() : setMenu(null))}
          active={!!editor?.isActive("link")}
          label={editor?.isActive("link") ? "Editar link" : "Inserir link"}
          icon={<Link2 size={16} />}
          panelClass="w-72 max-w-[80vw]"
        >
          <div className="flex flex-col gap-2">
            <input
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                }
                if (e.key === "Escape") setMenu(null);
              }}
              placeholder="https://…"
              className={inputClass}
              autoFocus
            />
            <div className="flex items-center justify-end gap-1.5">
              {editor?.isActive("link") && (
                <button
                  type="button"
                  onClick={() => {
                    editor
                      ?.chain()
                      .focus()
                      .extendMarkRange("link")
                      .unsetLink()
                      .run();
                    setMenu(null);
                  }}
                  className="rounded-md px-2.5 py-1.5 text-sm font-medium text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:text-red-400 dark:hover:bg-red-500/10"
                >
                  Remover
                </button>
              )}
              <button type="button" onClick={applyLink} className={btnPrimary}>
                Aplicar
              </button>
            </div>
            <p className="text-xs text-fg-subtle">
              Dica: selecione um texto e cole uma URL sobre ele para virar link.
            </p>
          </div>
        </TMenu>

        <TBtn
          onClick={() => fileRef.current?.click()}
          disabled={uploading > 0}
          label="Inserir imagem (ou cole/arraste no texto)"
        >
          <ImagePlus size={16} />
        </TBtn>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && editor) void uploadAndInsert(f, editor.view);
            e.target.value = "";
          }}
        />

        <TBtn
          onClick={() => docRef.current?.click()}
          disabled={uploading > 0}
          label="Anexar arquivo (documentos, áudio ou .zip/.rar/.7z)"
        >
          <Paperclip size={16} />
        </TBtn>
        <input
          ref={docRef}
          type="file"
          accept={ATTACHMENT_ACCEPT}
          multiple
          className="hidden"
          onChange={(e) => {
            for (const f of Array.from(e.target.files ?? [])) {
              void uploadAttachment(f);
            }
            e.target.value = "";
          }}
        />

        <TMenu
          open={menu === "table"}
          onOpenChange={(v) => setMenu(v ? "table" : null)}
          active={inTable}
          label="Tabela"
          icon={<TableIcon size={16} />}
        >
          {inTable ? (
            <div className="flex flex-col">
              <MenuItem
                onClick={() => editor?.chain().focus().addRowBefore().run()}
              >
                Inserir linha acima
              </MenuItem>
              <MenuItem
                onClick={() => editor?.chain().focus().addRowAfter().run()}
              >
                Inserir linha abaixo
              </MenuItem>
              <MenuItem
                onClick={() => editor?.chain().focus().addColumnBefore().run()}
              >
                Inserir coluna à esquerda
              </MenuItem>
              <MenuItem
                onClick={() => editor?.chain().focus().addColumnAfter().run()}
              >
                Inserir coluna à direita
              </MenuItem>
              <MenuItem
                onClick={() =>
                  editor?.chain().focus().toggleHeaderRow().run()
                }
              >
                Alternar linha de cabeçalho
              </MenuItem>
              <MenuItem
                onClick={() => editor?.chain().focus().deleteRow().run()}
              >
                Excluir linha
              </MenuItem>
              <MenuItem
                onClick={() => editor?.chain().focus().deleteColumn().run()}
              >
                Excluir coluna
              </MenuItem>
              <MenuItem
                onClick={() => {
                  editor?.chain().focus().deleteTable().run();
                  setMenu(null);
                }}
              >
                Excluir tabela
              </MenuItem>
            </div>
          ) : (
            <MenuItem
              onClick={() => {
                editor
                  ?.chain()
                  .focus()
                  .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                  .run();
                setMenu(null);
              }}
            >
              Inserir tabela 3×3
            </MenuItem>
          )}
        </TMenu>

        {uploading > 0 && (
          <span className="ml-1 text-xs text-fg-subtle">Enviando imagem…</span>
        )}
      </div>

      {/* Área de escrita */}
      <EditorContent editor={editor} />

      {/* Documentos anexos (ficam na anotação, não no meio do texto) */}
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-2 border-t border-line px-3 py-2.5">
          {attachments.map((a) => (
            <li
              key={a.path}
              className="flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-sm text-fg"
            >
              <FileText size={15} className="shrink-0 text-fg-muted" />
              <span className="min-w-0 truncate" title={a.name}>
                {a.name}
              </span>
              <span className="shrink-0 text-xs text-fg-subtle">
                {formatBytes(a.size)}
              </span>
              <button
                type="button"
                onClick={() => removeAttachment(a.path)}
                aria-label={`Remover anexo ${a.name}`}
                title="Remover anexo"
                className="shrink-0 rounded p-0.5 text-fg-subtle transition hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:text-red-400"
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Erro transitório de imagem — só quando de fato ocorre */}
      {imgError && (
        <p
          role="alert"
          className="border-t border-line px-3 py-2 text-sm text-red-600 dark:text-red-400"
        >
          {imgError}
        </p>
      )}

      {/* Áreas: seleção múltipla e obrigatória. Cada chip fica colorido quando
          marcado (identidade da área) e como contorno neutro quando não. */}
      {showAreas && (
        <div className="border-t border-line px-3 py-2.5">
          <p className="mb-1.5 text-xs font-medium text-fg-muted">
            Áreas <span className="text-fg-subtle">(escolha uma ou mais)</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {NOTE_AREAS.map(({ value, label }) => {
              const on = areas.includes(value);
              const locked = lockedAreas.includes(value);
              const c = NOTE_AREA_COLORS[value];
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={on}
                  aria-disabled={locked}
                  disabled={locked}
                  title={locked ? NOTE_AREA_LOCKED_TITLE[value] : undefined}
                  onClick={() => {
                    if (locked) return; // trava: não desmarca
                    setAreas((prev) =>
                      prev.includes(value)
                        ? prev.filter((a) => a !== value)
                        : [...prev, value]
                    );
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                    on
                      ? "shadow-sm ring-1 ring-black/10 dark:ring-white/20"
                      : "border border-line bg-surface text-fg-muted hover:border-risd/50 hover:text-fg"
                  } ${locked ? "cursor-not-allowed" : ""}`}
                  style={on ? { backgroundColor: c.bg, color: c.fg } : undefined}
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: on ? c.accent ?? c.fg : c.bg,
                      opacity: on && !c.accent ? 0.7 : 1,
                    }}
                  />
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Rodapé: visibilidade + ações. No modo embutido o formulário pai é quem
          salva/cancela, então o rodapé some. */}
      {!embedded && (
      <div className="flex flex-wrap items-center gap-3 border-t border-line px-3 py-2.5">
        {showClientVisibility && (
          <label className="flex cursor-pointer items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={visible}
              onChange={(e) => setVisible(e.target.checked)}
              className="h-4 w-4 rounded border-line text-risd focus:ring-risd"
            />
            Visível ao cliente
            <span className="text-xs text-fg-subtle">
              (desmarcado = interna, o padrão)
            </span>
          </label>
        )}

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={handleCancel}
            disabled={busy}
            className={btnSecondary}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy || uploading > 0 || saveDisabled}
            title={saveDisabled ? saveDisabledTitle : undefined}
            className={btnPrimary}
          >
            {busy ? "Salvando…" : saveLabel}
          </button>
        </div>
      </div>
      )}

      {saveError && (
        <p className="px-3 pb-3 text-sm text-red-600 dark:text-red-400">
          {saveError}
        </p>
      )}
    </div>
  );
}
