"use client";

import { useState } from "react";
import { CalendarDays, Trash2 } from "lucide-react";
import { DateTimeField } from "@/components/DateField";
import { todayBRT } from "@/lib/date-picker";
import { btnPrimary } from "@/lib/ui";
import Popover, { PopItem } from "@/components/personal/Popover";
import {
  duePresets,
  remindPresets,
  isoToLocalInput,
  localInputToIso,
} from "@/lib/personal-format";

// Conteúdo do seletor rápido de data e hora (prazo ou lembrete): presets em um
// toque, "Escolher data e hora" expande o DateTimeField do projeto, e "Remover"
// limpa. Usado pelos chips da criação rápida e pelas propriedades do painel.
export default function DateMenu({
  open,
  onClose,
  kind,
  valueISO,
  onPick,
  clearable = true,
  align = "left",
}: {
  open: boolean;
  onClose: () => void;
  kind: "prazo" | "lembrete";
  valueISO: string | null;
  onPick: (iso: string | null) => void;
  clearable?: boolean;
  align?: "left" | "right";
}) {
  const [choosing, setChoosing] = useState(false);
  const [local, setLocal] = useState("");
  // Lembrete no passado não faz sentido: a mensagem segura o Aplicar.
  const [timeError, setTimeError] = useState<string | null>(null);
  // Calculados ao renderizar o menu aberto: atalhos nunca apontam o passado.
  const presets = kind === "prazo" ? duePresets(Date.now()) : remindPresets(Date.now());

  function close() {
    setChoosing(false);
    setTimeError(null);
    onClose();
  }

  return (
    <Popover open={open} onClose={close} align={align} width="w-72">
      {!choosing ? (
        <>
          {presets.map((p) => (
            <PopItem
              key={p.label}
              onClick={() => {
                onPick(p.iso);
                close();
              }}
            >
              {p.label}
            </PopItem>
          ))}
          <PopItem
            icon={<CalendarDays size={15} />}
            onClick={() => {
              setLocal(isoToLocalInput(valueISO));
              setChoosing(true);
            }}
          >
            Escolher data e hora
          </PopItem>
          {clearable && valueISO && (
            <PopItem
              tone="danger"
              icon={<Trash2 size={15} />}
              onClick={() => {
                onPick(null);
                close();
              }}
            >
              {kind === "prazo" ? "Remover data" : "Remover lembrete"}
            </PopItem>
          )}
        </>
      ) : (
        <div className="p-1.5">
          {/* inline: o calendário abre NA superfície do menu (um dropdown
              absoluto aqui dentro seria recortado pelo max-height do portal);
              o menu cresce e o Popover cuida da colisão com a tela. Lembrete
              não aceita dia passado (minIso) nem horário que já passou hoje. */}
          <DateTimeField
            value={local}
            onChange={(v) => {
              setLocal(v);
              setTimeError(null);
            }}
            ariaLabel={kind === "prazo" ? "Prazo" : "Data e hora do lembrete"}
            inline
            minIso={kind === "lembrete" ? todayBRT() : undefined}
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <p
              className="min-h-[16px] text-xs text-red-600 dark:text-red-400"
              role="alert"
            >
              {timeError ?? ""}
            </p>
            <button
              type="button"
              className={btnPrimary}
              disabled={!local}
              onClick={() => {
                const iso = localInputToIso(local);
                if (!iso) return;
                if (
                  kind === "lembrete" &&
                  new Date(iso).getTime() <= Date.now()
                ) {
                  setTimeError("Escolha um horário futuro");
                  return;
                }
                onPick(iso);
                close();
              }}
            >
              Aplicar
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
