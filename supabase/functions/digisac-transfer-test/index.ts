import "jsr:@supabase/functions-js/edge-runtime.d.ts";

// TOMBSTONE: a fase 0 (prova) da transferência acabou — a Fase 1 vive em
// digisac-ticket-webhook. Esta função será EXCLUÍDA pelo painel do Supabase;
// enquanto isso, nenhuma ação, segredo ou acesso à Digisac resta aqui
// (deployada em 04/12/2026 com verify_jwt ligado).
Deno.serve(() =>
  new Response(
    JSON.stringify({ error: "Função desativada (fase 0 encerrada)." }),
    { status: 410, headers: { "Content-Type": "application/json" } }
  )
);
