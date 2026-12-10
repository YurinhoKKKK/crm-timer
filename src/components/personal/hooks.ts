"use client";

import { useEffect, useState } from "react";

// Hooks pequenos da tela do espaço pessoal.

// prefers-reduced-motion: desliga as animações de concluir/reordenar/painel.
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

// Estado booleano persistido (seções recolhidas, ocultar concluídos). Começa
// no padrão para o servidor e a primeira pintura baterem; lê o storage após
// montar.
export function useStoredFlag(
  key: string,
  initial: boolean
): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw === "1") setValue(true);
      else if (raw === "0") setValue(false);
    } catch {
      /* sem storage, fica o padrão */
    }
  }, [key]);
  const set = (v: boolean) => {
    setValue(v);
    try {
      localStorage.setItem(key, v ? "1" : "0");
    } catch {
      /* sem storage, segue sem memória */
    }
  };
  return [value, set];
}
