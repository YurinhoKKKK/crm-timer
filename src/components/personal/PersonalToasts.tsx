"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import { CheckCircle2, CircleAlert, X } from "lucide-react";

// Avisos flutuantes do espaço pessoal: "Concluída. Desfazer", erros de
// gravação otimista. Pilha fixa embaixo, z-toast (escala de camadas do
// projeto). Sem dependência externa.
//
// O TEMPO de cada aviso é dirigido pela barra de progresso: a animação
// toast-life encolhe a barra e, ao terminar, fecha o aviso. Mouse em cima
// PAUSA a animação (e portanto o fechamento) — quem foi ler ou clicar em
// "Desfazer" nunca perde o aviso no meio do caminho.

export type Toast = {
  id: number;
  text: string;
  tone: "ok" | "error";
  action?: { label: string; run: () => void };
  ttlMs: number;
};

type Push = (t: Omit<Toast, "id" | "ttlMs">, ttlMs?: number) => void;

const ToastCtx = createContext<Push>(() => {});
const ShiftCtx = createContext<(on: boolean) => void>(() => {});

export function useToast(): Push {
  return useContext(ToastCtx);
}

// Com o painel lateral aberto, a pilha de avisos sai da frente do rodapé
// dele (desloca para a esquerda do painel; em tela estreita, sobe).
export function useToastShift(active: boolean) {
  const set = useContext(ShiftCtx);
  useEffect(() => {
    set(active);
    return () => set(false);
  }, [active, set]);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [shifted, setShifted] = useState(false);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const push = useCallback<Push>((t, ttlMs) => {
    const id = nextId.current++;
    // Com ação ("Desfazer") o aviso vive mais: 7s. Sem ação, 6s.
    const ttl = ttlMs ?? (t.action ? 7000 : 6000);
    setToasts((list) => [...list.slice(-2), { ...t, id, ttlMs: ttl }]);
  }, []);

  return (
    <ToastCtx.Provider value={push}>
      <ShiftCtx.Provider value={setShifted}>
        {children}
        {toasts.length > 0 && (
          <div
            className={`pointer-events-none fixed z-toast flex max-w-[calc(100vw-2.5rem)] flex-col items-end gap-2 ${
              shifted
                ? "bottom-16 right-5 sm:bottom-5 sm:right-[460px] xl:right-[500px]"
                : "bottom-5 right-5"
            }`}
            role="status"
            aria-live="polite"
          >
            {toasts.map((t) => (
              <ToastItem key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
            ))}
          </div>
        )}
      </ShiftCtx.Provider>
    </ToastCtx.Provider>
  );
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: Toast;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);

  return (
    <div
      className="pointer-events-auto relative max-w-full overflow-hidden rounded-2xl border border-line bg-surface shadow-pop animate-fade-in motion-reduce:animate-none"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="flex items-center gap-3 py-2 pl-3 pr-2 text-sm text-fg">
        {toast.tone === "ok" ? (
          <CheckCircle2 size={16} className="shrink-0 text-emerald-500" aria-hidden />
        ) : (
          <CircleAlert size={16} className="shrink-0 text-red-500" aria-hidden />
        )}
        <span className="min-w-0 truncate">{toast.text}</span>
        {toast.action && (
          <button
            type="button"
            className="shrink-0 rounded-full px-2.5 py-1 text-sm font-semibold text-risd transition hover:bg-brand-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            onClick={() => {
              toast.action?.run();
              onDismiss();
            }}
          >
            {toast.action.label}
          </button>
        )}
        <button
          type="button"
          aria-label="Fechar aviso"
          className="shrink-0 rounded-full p-1 text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          onClick={onDismiss}
        >
          <X size={14} />
        </button>
      </div>
      {/* Barra de vida: dona do relógio do aviso (ver comentário do topo).
          NUNCA aplicar motion-reduce:animate-none aqui, senão o aviso não
          fecha sozinho. */}
      <div
        aria-hidden
        className="h-0.5 origin-left animate-toast-life bg-risd/35"
        style={{
          animationDuration: `${toast.ttlMs}ms`,
          animationPlayState: paused ? "paused" : "running",
        }}
        onAnimationEnd={onDismiss}
      />
    </div>
  );
}
