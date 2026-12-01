// Testes da varredura de prazo (cron de 5 min) e dos minutos úteis.
// Horário de atendimento: seg a sex, 8h30 às 12h e 13h30 às 18h, BRT (UTC-3).
// node --test tests/digisac
import test from "node:test";
import assert from "node:assert/strict";
import {
  addBusinessMinutes,
  runDeadlineSweep,
} from "../../supabase/functions/digisac-ticket-webhook/core.mjs";
import { seedDb, happyApi, FIX } from "./harness.mjs";

test("prazo conta só no horário de atendimento", () => {
  // Dentro da janela da manhã (terça 11h00 BRT): soma direto.
  assert.equal(
    addBusinessMinutes("2026-12-01T14:00:00.000Z", 30),
    "2026-12-01T14:30:00.000Z" // 11h30 BRT
  );
  // Atravessa o almoço (terça 11h45): 15 min antes do meio-dia + 15 min das 13h30.
  assert.equal(
    addBusinessMinutes("2026-12-01T14:45:00.000Z", 30),
    "2026-12-01T16:45:00.000Z" // 13h45 BRT
  );
  // Fora do horário (terça 19h00): só começa a contar quarta às 8h30.
  assert.equal(
    addBusinessMinutes("2026-12-01T22:00:00.000Z", 30),
    "2026-12-02T12:00:00.000Z" // quarta 9h00 BRT
  );
  // Sexta 17h50: 10 min até as 18h + 20 min na segunda a partir das 8h30.
  assert.equal(
    addBusinessMinutes("2026-12-04T20:50:00.000Z", 30),
    "2026-12-07T11:50:00.000Z" // segunda 8h50 BRT
  );
  // Sábado 10h00: fim de semana não conta; vence segunda às 9h00.
  assert.equal(
    addBusinessMinutes("2026-12-05T13:00:00.000Z", 30),
    "2026-12-07T12:00:00.000Z" // segunda 9h00 BRT
  );
});

// Linha aguardando com prazo vencido (transferida terça 11h00, venceu 11h30).
const NOW = "2026-12-01T14:40:00.000Z";
function dueRow(over = {}) {
  return {
    ticket_id: FIX.ticketId,
    contact_id: FIX.contactId,
    company_id: FIX.companyId,
    to_profile_id: FIX.profileId,
    to_digisac_user_id: FIX.digisacUserId,
    from_department_id: FIX.queueDeptId,
    created_at: "2026-12-01T13:59:00.000Z",
    transferred_at: "2026-12-01T14:00:00.000Z",
    deadline_at: "2026-12-01T14:30:00.000Z",
    outcome: "transferido",
    ...over,
  };
}
const deps = (db, api) => ({ db, api, nowIso: () => NOW });

test("fechado antes do prazo: vira respondido e NUNCA é reaberto", async () => {
  const db = seedDb({ digisac_auto_transfers: [dueRow()] });
  const api = happyApi({
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: false, userId: FIX.digisacUserId } },
  });
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(out.respondidos, 1);
  assert.equal(api.called("transfer").length, 0); // nada de devolução/reabertura
  const row = db.rows("digisac_auto_transfers")[0];
  assert.equal(row.outcome, "respondido");
  assert.equal(row.reason, "fechado");
});

test("atendente trocado: vira ignorado e não devolve", async () => {
  const db = seedDb({ digisac_auto_transfers: [dueRow()] });
  const api = happyApi({
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: true, userId: "du-humano" } },
  });
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(out.ignorados, 1);
  assert.equal(api.called("transfer").length, 0);
  const row = db.rows("digisac_auto_transfers")[0];
  assert.equal(row.outcome, "ignorado");
  assert.equal(row.reason, "atendente_trocado");
});

test("mensagem da equipe pelos metadados: vira respondido sem reler o chamado", async () => {
  const db = seedDb({ digisac_auto_transfers: [dueRow()] });
  const api = happyApi({
    listMessagesMeta: {
      status: 200,
      body: {
        data: [
          // Mensagem do cliente: não conta.
          { isFromMe: false, ticketId: FIX.ticketId, type: "chat" },
          // Mensagem da equipe no chamado certo: conta.
          { isFromMe: true, ticketId: FIX.ticketId, type: "chat" },
        ],
      },
    },
  });
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(out.respondidos, 1);
  assert.equal(api.called("getTicket").length, 0);
  assert.equal(api.called("transfer").length, 0);
  assert.equal(db.rows("digisac_auto_transfers")[0].reason, "mensagem_equipe");
});

test("comentário interno, bot e evento de ticket não contam como resposta", async () => {
  const db = seedDb({ digisac_auto_transfers: [dueRow()] });
  const api = happyApi({
    listMessagesMeta: {
      status: 200,
      body: {
        data: [
          { isFromMe: true, isComment: true, ticketId: FIX.ticketId, type: "chat" },
          { isFromMe: true, isFromBot: true, ticketId: FIX.ticketId, type: "chat" },
          { isFromMe: true, ticketId: FIX.ticketId, type: "ticket" },
          { isFromMe: true, ticketId: "t-outro", type: "chat" },
        ],
      },
    },
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: true, userId: FIX.digisacUserId } },
  });
  const out = await runDeadlineSweep(deps(db, api));
  // Nenhuma resposta válida: seguiu para a releitura e devolveu à fila.
  assert.equal(api.called("getTicket").length, 1);
  assert.equal(out.devolvidos, 1);
});

test("prazo vencido sem resposta: devolve à fila com só departmentId", async () => {
  const db = seedDb({ digisac_auto_transfers: [dueRow()] });
  const api = happyApi({
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: true, userId: FIX.digisacUserId } },
  });
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(out.devolvidos, 1);
  const transfers = api.called("transfer");
  assert.equal(transfers.length, 1);
  // Só o departamento de origem; sem userId e sem comments.
  assert.deepEqual(transfers[0].args, [FIX.contactId, { departmentId: FIX.queueDeptId }]);
  const row = db.rows("digisac_auto_transfers")[0];
  assert.equal(row.outcome, "devolvido");
  assert.equal(row.reason, "prazo_30min_util");
});

test("prazo ainda não vencido: a varredura não toca no chamado", async () => {
  const db = seedDb({
    digisac_auto_transfers: [dueRow({ deadline_at: "2026-12-01T15:00:00.000Z" })],
  });
  const api = happyApi();
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(api.calls.length, 0);
  assert.deepEqual(out, { devolvidos: 0, respondidos: 0, ignorados: 0, erros: 0, incompletos: 0 });
  assert.equal(db.rows("digisac_auto_transfers")[0].outcome, "transferido");
});

test("devolução que falha vira erro e o chamado fica como está", async () => {
  const db = seedDb({ digisac_auto_transfers: [dueRow()] });
  const api = happyApi({
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: true, userId: FIX.digisacUserId } },
    transfer: { status: 500, body: null },
  });
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(out.erros, 1);
  const row = db.rows("digisac_auto_transfers")[0];
  assert.equal(row.outcome, "erro");
  assert.equal(row.reason, "devolucao_falhou");
});

test("trava sem transferência confirmada há mais de 15 min vira erro (faxina)", async () => {
  const db = seedDb({
    digisac_auto_transfers: [
      dueRow({ transferred_at: null, deadline_at: null, created_at: "2026-12-01T14:00:00.000Z" }),
    ],
  });
  const api = happyApi();
  const out = await runDeadlineSweep(deps(db, api));
  assert.equal(out.incompletos, 1);
  assert.equal(api.calls.length, 0);
  assert.equal(db.rows("digisac_auto_transfers")[0].reason, "transferencia_incompleta");
});
