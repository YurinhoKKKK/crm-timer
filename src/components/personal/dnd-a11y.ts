import type { Announcements, ScreenReaderInstructions } from "@dnd-kit/core";

// Acessibilidade do arrastar e soltar em pt-BR (o dnd-kit fala inglês por
// padrão): instruções lidas no foco da alça e anúncios ao vivo durante o
// arrasto. Compartilhado pela lista de tarefas e pela checklist do painel.

export const dndInstructionsPtBr: ScreenReaderInstructions = {
  draggable:
    "Para pegar o item, pressione Espaço ou Enter. Enquanto arrasta, use as setas para mover. Pressione Espaço ou Enter de novo para soltar, ou Esc para cancelar.",
};

// labelOf: nome legível do que está sob o cursor (título da tarefa, texto do
// item ou nome da seção de destino).
export function dndAnnouncementsPtBr(
  labelOf: (id: string) => string
): Announcements {
  return {
    onDragStart({ active }) {
      return `${labelOf(String(active.id))} pego.`;
    },
    onDragOver({ active, over }) {
      if (!over) return `${labelOf(String(active.id))} fora de uma área de soltar.`;
      return `${labelOf(String(active.id))} sobre ${labelOf(String(over.id))}.`;
    },
    onDragEnd({ active, over }) {
      if (!over) return `${labelOf(String(active.id))} solto fora de uma área.`;
      return `${labelOf(String(active.id))} solto sobre ${labelOf(String(over.id))}.`;
    },
    onDragCancel({ active }) {
      return `Arrasto de ${labelOf(String(active.id))} cancelado.`;
    },
  };
}
