// Testes do gatilho (ticket.created) e do acompanhamento (ticket.updated).
// node --test tests/digisac
import test from "node:test";
import assert from "node:assert/strict";
import {
  handleTicketCreated,
  handleTicketUpdated,
  addBusinessMinutes,
  TRANSFER_COMMENT,
  DEADLINE_BUSINESS_MINUTES,
} from "../../supabase/functions/digisac-ticket-webhook/core.mjs";
import { seedDb, happyApi, mockApi, createdPayload, FIX } from "./harness.mjs";

// Terça 01/12/2026 11h00 BRT (dentro da janela da manhã).
const NOW = "2026-12-01T14:00:00.000Z";
const deps = (db, api) => ({ db, api, nowIso: () => NOW });

test("aviso manual é ignorado sem registrar e sem chamar a API", async () => {
  const db = seedDb();
  const api = happyApi();
  // Aberto pelo time: origin manual, userId preenchido.
  const r = await handleTicketCreated(
    deps(db, api),
    createdPayload({ origin: "manual", userId: "du-9" })
  );
  assert.equal(r.acted, false);
  assert.equal(db.rows("digisac_auto_transfers").length, 0);
  assert.equal(api.calls.length, 0);

  // Mesmo automatic, mas já com atendente: também fora do gatilho.
  const r2 = await handleTicketCreated(
    deps(db, api),
    createdPayload({ userId: "du-9" })
  );
  assert.equal(r2.acted, false);
  assert.equal(db.rows("digisac_auto_transfers").length, 0);
});

test("empresa não habilitada: descarta sem registrar", async () => {
  const db = seedDb({ digisac_auto_companies: [] });
  const api = happyApi();
  const r = await handleTicketCreated(deps(db, api), createdPayload());
  assert.equal(r.acted, false);
  assert.equal(r.why, "empresa_nao_habilitada");
  assert.equal(db.rows("digisac_auto_transfers").length, 0);
  assert.equal(api.calls.length, 0);
});

test("transferência: relê o chamado, transfere para o colaborador e marca o prazo", async () => {
  const db = seedDb();
  const api = happyApi();
  const r = await handleTicketCreated(deps(db, api), createdPayload());
  assert.equal(r.acted, true);
  assert.equal(r.outcome, "transferido");

  // Releitura antes de transferir.
  assert.equal(api.called("getTicket").length, 1);
  assert.deepEqual(api.called("getTicket")[0].args, [FIX.ticketId]);

  // Transferência com departamento do colaborador + userId + comments fixo.
  const transfers = api.called("transfer");
  assert.equal(transfers.length, 1);
  assert.deepEqual(transfers[0].args, [
    FIX.contactId,
    { departmentId: FIX.destDeptId, userId: FIX.digisacUserId, comments: TRANSFER_COMMENT },
  ]);

  // Registro: só ids, datas e marcações; prazo = 30 min úteis.
  const rows = db.rows("digisac_auto_transfers");
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.ticket_id, FIX.ticketId);
  assert.equal(row.company_id, FIX.companyId);
  assert.equal(row.to_profile_id, FIX.profileId);
  assert.equal(row.to_digisac_user_id, FIX.digisacUserId);
  assert.equal(row.from_department_id, FIX.queueDeptId);
  assert.equal(row.outcome, "transferido");
  assert.equal(row.transferred_at, NOW);
  assert.equal(row.deadline_at, addBusinessMinutes(NOW, DEADLINE_BUSINESS_MINUTES));
  assert.equal(row.deadline_at, "2026-12-01T14:30:00.000Z"); // 11h30 BRT
});

test("aviso repetido nunca transfere duas vezes (trava antes da API)", async () => {
  const db = seedDb();
  const api = happyApi();
  const r1 = await handleTicketCreated(deps(db, api), createdPayload());
  const r2 = await handleTicketCreated(deps(db, api), createdPayload());
  assert.equal(r1.outcome, "transferido");
  assert.equal(r2.acted, false);
  assert.equal(r2.why, "duplicado");
  assert.equal(api.called("transfer").length, 1);
  assert.equal(db.rows("digisac_auto_transfers").length, 1);
});

test("releitura mostra chamado já pego: não transfere e marca ignorado", async () => {
  const db = seedDb();
  const api = happyApi({
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: true, userId: "du-humano" } },
  });
  const r = await handleTicketCreated(deps(db, api), createdPayload());
  assert.equal(r.outcome, "ignorado");
  assert.equal(api.called("transfer").length, 0);
  const row = db.rows("digisac_auto_transfers")[0];
  assert.equal(row.outcome, "ignorado");
  assert.equal(row.reason, "ja_atribuido");
});

test("mais de um colaborador: fica na fila, registrado como erro, sem API", async () => {
  const db = seedDb({
    company_collaborators: [
      { company_id: FIX.companyId, collaborator_id: FIX.profileId },
      { company_id: FIX.companyId, collaborator_id: "prof-2" },
    ],
  });
  const api = happyApi();
  const r = await handleTicketCreated(deps(db, api), createdPayload());
  assert.equal(r.outcome, "erro");
  assert.equal(r.reason, "sem_colaborador_unico");
  assert.equal(api.calls.length, 0);
  assert.equal(db.rows("digisac_auto_transfers")[0].outcome, "erro");
});

test("ticket.updated: fechado vira respondido; atendente trocado vira ignorado", async () => {
  const base = {
    ticket_id: FIX.ticketId,
    contact_id: FIX.contactId,
    to_digisac_user_id: FIX.digisacUserId,
    outcome: "transferido",
    transferred_at: NOW,
  };
  // Fechou.
  let db = seedDb({ digisac_auto_transfers: [{ ...base }] });
  let r = await handleTicketUpdated(deps(db, mockApi()), {
    id: FIX.ticketId,
    isOpen: false,
    userId: FIX.digisacUserId,
  });
  assert.equal(r.outcome, "respondido");
  assert.equal(db.rows("digisac_auto_transfers")[0].reason, "fechado");

  // Trocou de atendente (ação humana).
  db = seedDb({ digisac_auto_transfers: [{ ...base }] });
  r = await handleTicketUpdated(deps(db, mockApi()), {
    id: FIX.ticketId,
    isOpen: true,
    userId: "du-outro",
  });
  assert.equal(r.outcome, "ignorado");
  assert.equal(db.rows("digisac_auto_transfers")[0].reason, "atendente_trocado");

  // Mesmo atendente, continua aberto: nada muda.
  db = seedDb({ digisac_auto_transfers: [{ ...base }] });
  r = await handleTicketUpdated(deps(db, mockApi()), {
    id: FIX.ticketId,
    isOpen: true,
    userId: FIX.digisacUserId,
  });
  assert.equal(r.acted, false);
  assert.equal(db.rows("digisac_auto_transfers")[0].outcome, "transferido");
});

test("ticket.updated de chamado que a automação não transferiu: descarta sem gravar", async () => {
  const db = seedDb();
  const r = await handleTicketUpdated(deps(db, mockApi()), {
    id: "t-desconhecido",
    isOpen: false,
    userId: null,
  });
  assert.equal(r.acted, false);
  assert.equal(r.why, "nao_acompanhado");
  assert.equal(db.rows("digisac_auto_transfers").length, 0);
});
