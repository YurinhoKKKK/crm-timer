"use client";

import { useEffect, useRef, type ReactNode } from "react";

// Painel suspenso pequeno (presets de data, pessoa, menu de três pontos).
// Fecha ao clicar fora e no Esc. O gatilho fica FORA (quem usa controla o
// estado); aqui é só o painel ancorado ao contêiner relativo do pai.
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
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      ref={ref}
      className={`absolute top-full z-overlay mt-1.5 ${width} ${
        align === "right" ? "right-0" : "left-0"
      } rounded-xl border border-line bg-surface p-1.5 shadow-pop animate-fade-in motion-reduce:animate-none`}
    >
      {children}
    </div>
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
