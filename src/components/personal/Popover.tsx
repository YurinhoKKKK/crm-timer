"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

// Painel suspenso pequeno (presets de data, pessoa, prioridade, status,
// empresa, três pontos, células da tabela). A versão antiga era absolute
// dentro do contêiner relativo do gatilho e era RECORTADA por qualquer
// ancestral com rolagem (overflow-x da tabela, corpo do painel lateral).
// Agora renderiza em PORTAL no body (mesmo desenho do AnchoredPopover dos
// quadros CS/Tráfego), com detecção de colisão: abre para baixo quando
// cabe; senão, para cima; desloca na horizontal para não sair da tela; a
// altura é limitada ao espaço disponível e o conteúdo rola. O menu segue o
// gatilho ao rolar (scroll em CAPTURA pega a rolagem de contêineres
// internos) e fecha se o gatilho sair da tela. Esc fecha SÓ o menu e
// devolve o foco ao gatilho; clique fora fecha.
//
// A API não mudou: o gatilho continua FORA, num contêiner relativo; o
// <span> marcador (display none) fica no lugar do antigo painel e o PAI
// dele é a âncora da posição.
export default function Popover({
  open,
  onClose,
  align = "left",
  width = "w-64",
  children,
}: {
  open: boolean;
  onClose: () => void;
  align?: "left" | "right";
  width?: string;
  children: ReactNode;
}) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  // Quem tinha o foco ao abrir (o gatilho): o Esc devolve para ele.
  const triggerFocusRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    maxHeight: number;
  } | null>(null);

  const place = useCallback(() => {
    const a = anchorRef.current;
    const p = panelRef.current;
    if (!a || !p) return;
    const r = a.getBoundingClientRect();
    // Gatilho rolou para fora da tela: o menu fecha em vez de flutuar solto.
    if (
      r.bottom < 0 ||
      r.top > window.innerHeight ||
      r.right < 0 ||
      r.left > window.innerWidth
    ) {
      onClose();
      return;
    }
    const GAP = 6;
    const EDGE = 8;
    const w = p.offsetWidth;
    const h = p.scrollHeight; // conteúdo inteiro (o clamp atual não conta)
    const below = window.innerHeight - r.bottom - GAP - EDGE;
    const above = r.top - GAP - EDGE;
    let top: number;
    let maxHeight: number;
    if (h <= below || below >= above) {
      top = r.bottom + GAP;
      maxHeight = Math.max(120, below);
    } else {
      maxHeight = Math.max(120, above);
      top = Math.max(EDGE, r.top - GAP - Math.min(h, maxHeight));
    }
    let left = align === "right" ? r.right - w : r.left;
    left = Math.min(Math.max(EDGE, left), window.innerWidth - w - EDGE);
    setPos({ top, left, maxHeight });
  }, [align, onClose]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    anchorRef.current = markerRef.current?.parentElement ?? null;
    // O gatilho é quem tinha o foco ao abrir. Um campo com autoFocus DENTRO
    // do menu pode já ter roubado o foco neste ponto (o focus do mount roda
    // antes deste efeito) — nesse caso não serve de gatilho.
    const active =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    triggerFocusRef.current =
      active && !panelRef.current?.contains(active) ? active : null;
    place();
    // Segunda medição após a primeira pintura (fontes/conteúdo reais).
    const raf = requestAnimationFrame(place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    // Conteúdo que muda de tamanho (ex.: DateMenu abrindo o campo de data)
    // reposiciona na hora.
    const ro = new ResizeObserver(() => place());
    if (panelRef.current) ro.observe(panelRef.current);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      ro.disconnect();
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      // Clique no próprio gatilho não conta como "fora" (o onClick dele
      // alterna o menu, como sempre).
      if (panelRef.current?.contains(t) || anchorRef.current?.contains(t))
        return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        // Devolve o foco ao gatilho (ou ao primeiro focável da âncora,
        // quando o autoFocus interno tinha roubado o foco ao abrir).
        const fallback = anchorRef.current?.querySelector<HTMLElement>(
          "button, input, [tabindex]"
        );
        (triggerFocusRef.current ?? fallback)?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <span ref={markerRef} className="hidden" aria-hidden />
      {typeof document !== "undefined" &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            // Marca de overlay portalizado: o painel de detalhes ignora
            // pointerdown aqui dentro (senão escolher num menu fecharia o
            // painel por "clique fora").
            data-pessoal-overlay=""
            style={{
              position: "fixed",
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              maxHeight: pos?.maxHeight,
              // opacity (e não visibility) até posicionar: elemento invisível
              // por visibility NÃO recebe foco, e o autoFocus do campo de
              // busca roda no mount, antes da primeira medição.
              opacity: pos ? undefined : 0,
              pointerEvents: pos ? undefined : "none",
            }}
            className={`z-menu ${width} max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-pop animate-fade-in motion-reduce:animate-none`}
          >
            {children}
          </div>,
          document.body
        )}
    </>
  );
}

// Item de menu dos popovers (presets, três pontos).
export function PopItem({
  onClick,
  tone = "default",
  icon,
  children,
}: {
  onClick: () => void;
  tone?: "default" | "danger";
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
        tone === "danger"
          ? "text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10"
          : "text-fg hover:bg-surface-2"
      }`}
    >
      {icon && <span className="shrink-0 text-fg-subtle">{icon}</span>}
      {children}
    </button>
  );
}
