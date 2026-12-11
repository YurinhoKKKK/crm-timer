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

// Escolha (string) persistida: alternância Lista/Tabela da tela. Mesmo
// desenho do useStoredFlag: padrão na primeira pintura, storage depois.
export function useStoredChoice<T extends string>(
  key: string,
  initial: T,
  valid: readonly T[]
): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw && (valid as readonly string[]).includes(raw)) setValue(raw as T);
    } catch {
      /* sem storage, fica o padrão */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      /* sem storage, segue sem memória */
    }
  };
  return [value, set];
}

// Conjunto de ids persistido (expansão das subtarefas fica lembrada).
export function useStoredSet(
  key: string
): [ReadonlySet<string>, (id: string) => void] {
  const [value, setValue] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) setValue(new Set(JSON.parse(raw) as string[]));
    } catch {
      /* sem storage, começa vazio */
    }
  }, [key]);
  const toggle = (id: string) => {
    setValue((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(key, JSON.stringify(Array.from(next)));
      } catch {
        /* sem storage, segue sem memória */
      }
      return next;
    });
  };
  return [value, toggle];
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
