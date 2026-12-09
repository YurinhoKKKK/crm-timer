// Tipos e utilidades PURAS da central de notificações (sem servidor): usadas
// pelo sino no cliente. A geração e a validação de acesso vivem no banco
// (migration 0077); aqui só desenhamos.

export type NotificationType =
  | "mencionado"
  | "resposta_recebida"
  | "tarefa_atribuida"
  | "tarefa_recorrente_atribuida"
  | "listagem_ajuste_solicitado"
  | "reuniao_convite"
  | "reuniao_cancelada"
  // Fluxo de grupos (admin): empresa entrou em On Boarding / foi para Aguardando
  // Renovação por vencimento de contrato. Ambas levam à empresa.
  | "empresa_onboarding"
  | "empresa_renovacao"
  // Alertas da sincronização Digisac (etapa 1): só para admins; levam à tela de
  // calibração. auth = token inválido/vencido; error = falha geral; stalled =
  // watchdog (sem execução recente).
  | "digisac_sync_auth"
  | "digisac_sync_error"
  | "digisac_sync_stalled"
  // Evento de reunião do CRM apagado na agenda Google do dono (0179): futura sem
  // timer foi removida do CRM; futura com timer foi mantida por ter horas. Leva à
  // Agenda. (O caso de conta divergente usa 'agenda_conta_diferente'.)
  | "agenda_evento_apagado"
  // Espaço pessoal (0194/0196): alguém criou uma tarefa/lembrete para a pessoa,
  // o aviso da rotina de lembretes, e o aviso ao dono quando outra pessoa
  // (criador ou admin) muda o prazo/lembrete ou cancela. Todas levam a /pessoal
  // com o item aberto.
  | "pessoal_atribuida"
  | "pessoal_lembrete"
  | "pessoal_alterada";

// 'desenvolvedor' já é um destino VÁLIDO de roteamento (etapa 4 do
// Desenvolvimento). O cargo em si — acesso, policies, telas — é construído na
// etapa 4; aqui só deixamos o ponto único de decisão pronto. Nenhum usuário tem
// esse cargo hoje, então o roteamento dos demais cargos não muda.
export type ShellRole =
  | "admin"
  | "consultor"
  | "colaborador"
  | "gestor_trafego"
  | "desenvolvedor"
  | "cs";

// Uma notificação pronta para exibir. body/companyName já vêm REDIGIDOS pelo
// banco quando a pessoa perdeu o acesso (reachable=false): nesse caso não
// mostramos nome de cliente nem deixamos abrir o conteúdo.
export type NotificationView = {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  companyId: string | null;
  companyName: string | null;
  reachable: boolean;
  sourceType: string | null;
  sourceId: string | null;
  actorId: string | null;
  actorName: string | null;
  actorAvatarUrl: string | null;
  createdAtISO: string;
  readAtISO: string | null;
};

// Para onde a notificação leva, pela role de quem recebe. Sem acesso
// (reachable=false) → não navega. Chamado não tem empresa → vai para /suporte.
export function notificationHref(
  role: ShellRole,
  n: NotificationView
): string | null {
  if (!n.reachable) return null;

  switch (n.type) {
    case "reuniao_convite":
    case "reuniao_cancelada":
    case "agenda_evento_apagado":
      return "/agenda";
    case "tarefa_atribuida":
    case "tarefa_recorrente_atribuida":
      // CS não recebe tarefa (só lê); se uma notificação antiga existir, a
      // central da empresa é o destino seguro.
      if (role === "cs")
        return n.companyId ? `/admin/empresas/${n.companyId}` : null;
      return role === "admin"
        ? "/admin/tarefas"
        : role === "consultor"
          ? "/consultor/tarefas"
          : "/colaborador/tarefas";
    case "empresa_onboarding":
    case "empresa_renovacao":
      // Vão para os administradores; a notificação leva à empresa.
      return n.companyId ? `/admin/empresas/${n.companyId}` : null;
    case "digisac_sync_auth":
    case "digisac_sync_error":
    case "digisac_sync_stalled":
      // Alertas da sincronização Digisac (admins) → tela de calibração.
      return "/admin/atendimento-calibracao";
    case "pessoal_atribuida":
    case "pessoal_lembrete":
    case "pessoal_alterada":
      // Espaço pessoal (0196): tem rota própria /pessoal, liberada a todos os
      // cargos internos. Como só usuários internos recebem estes avisos, o sino
      // sempre leva para lá, com o item aberto.
      return n.sourceId ? `/pessoal?item=${n.sourceId}` : "/pessoal";
    default: {
      // mencionado / resposta_recebida / listagem — PONTO ÚNICO de decisão do
      // destino. As Atualizações do Tráfego são company_notes normais (source_type
      // 'atualizacao'/'atualizacao_resposta'); para os demais cargos vão à central
      // da empresa, como qualquer Atualização.
      const isChamado =
        n.sourceType === "chamado" ||
        n.sourceType === "chamado_resposta" ||
        n.companyId === null;
      if (isChamado) return "/suporte";
      // Gestor de Tráfego não acessa a central: menção/resposta em Atualização o
      // leva ao quadro de Tráfego, com o painel daquela empresa aberto (?empresa=).
      if (role === "gestor_trafego") {
        return n.companyId ? `/trafego?empresa=${n.companyId}` : "/trafego";
      }
      // Desenvolvedor (etapa 4): mesmo padrão — não acessa a central; menção/
      // resposta em Atualização (área 'site') o leva ao quadro de Desenvolvimento,
      // com o painel daquela empresa aberto (?empresa=).
      if (role === "desenvolvedor") {
        return n.companyId
          ? `/desenvolvimento?empresa=${n.companyId}`
          : "/desenvolvimento";
      }
      const suffix =
        n.type === "listagem_ajuste_solicitado" ? "?aba=listings" : "";
      // CS acessa a central pela rota do admin (mesma tela, RLS limita a escrita).
      if (role === "admin" || role === "cs")
        return `/admin/empresas/${n.companyId}${suffix}`;
      if (role === "consultor") return `/consultor/${n.companyId}${suffix}`;
      return `/colaborador/${n.companyId}${suffix}`;
    }
  }
}

// "há 5 min", "há 3 h", "ontem", ou a data curta (BRT) para itens antigos. O
// tooltip carrega o carimbo completo.
export function relativeTimeBRT(iso: string): string {
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return "agora";
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `há ${diffH} h`;
  if (diffH < 48) return "ontem";
  return new Date(iso).toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
  });
}

export function fullTimeBRT(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
