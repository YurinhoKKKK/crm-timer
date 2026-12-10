"use client";

import { useState } from "react";
import { CalendarDays, Trash2 } from "lucide-react";
import { DateTimeField } from "@/components/DateField";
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
  // Calculados ao renderizar o menu aberto: atalhos nunca apontam o passado.
  const presets = kind === "prazo" ? duePresets(Date.now()) : remindPresets(Date.now());

  function close() {
    setChoosing(false);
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
          <DateTimeField
            value={local}
            onChange={setLocal}
            ariaLabel={kind === "prazo" ? "Prazo" : "Data e hora do lembrete"}
          />
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              className={btnPrimary}
              disabled={!local}
              onClick={() => {
                const iso = localInputToIso(local);
                if (iso) {
                  onPick(iso);
                  close();
                }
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
