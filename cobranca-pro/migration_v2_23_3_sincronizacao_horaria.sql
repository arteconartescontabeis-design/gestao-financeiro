-- ============================================================
-- Cobrança Pro v2.23.3 — sincronização de hora em hora + relatório do que não fecha
-- (pedido do usuário em 01/12/2026). Aplicada no banco em 01/12/2026; idempotente.
--
-- 1) A agenda passa a chamar a ação 'sincronizar' da questor-sync (v1.6) de HORA
--    EM HORA, das 08:00 às 20:00 de Brasília (11:00–23:00 UTC). A gravação continua
--    atrás do interruptor do diretor: com questor_api_modo = 'fonte' ela grava
--    títulos e baixas; com 'paralelo' ela só confere (nada é gravado).
-- 2) Depois de sincronizar, a função CONFERE de novo e manda por e-mail um
--    RELATÓRIO DETALHADO (título a título) do que não fecha: liquidado no banco ×
--    aberto no app, divergência de valor, só na API, só no app. Para não mandar
--    13 e-mails iguais por dia, o quadro vira um hash em
--    cob_automacao_config.questor_alerta_hash e o e-mail só sai quando MUDA.
-- 3) A captura 10:00/16:00 (v2.23.2) sai da agenda — a conferência horária a
--    substitui com vantagem. O alerta diário das 10:30 continua.
-- ============================================================

-- ── 1) trava de repetição do relatório ──────────────────────
alter table public.cob_automacao_config
  add column if not exists questor_alerta_hash text;
comment on column public.cob_automacao_config.questor_alerta_hash is
  'v2.23.3: hash do último quadro "não fecha" enviado por e-mail (questor-sync v1.6) — o relatório só sai quando o quadro muda.';

-- ── 2) sai a captura 10:00/16:00, entra a sincronização horária 08–20h ──
do $$ begin
  perform cron.unschedule('questor-captura-paralela');
exception when others then null; end $$;

do $$ begin
  perform cron.unschedule('questor-sincronizacao-horaria');
exception when others then null; end $$;

select cron.schedule('questor-sincronizacao-horaria', '0 11-23 * * *', $cron$
  select net.http_post(
    url := 'https://yeujqjtjqtegsnzwwazb.supabase.co/functions/v1/questor-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- a anon key é pública (a mesma do index.html); serve só para passar no portão da função
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlldWpxanRqcXRlZ3Nuend3YXpiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODU1NDE0OTksImV4cCI6MjEwMTExNzQ5OX0.5p1_wJ_aApJpRrN6tFu8qmAytK5FMXWt1soCubpzqao',
      'x-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'questor_cron_token')
    ),
    body := jsonb_build_object('acao', 'sincronizar',
      'tenant_id', (select id::text from public.cob_tenants where ativo limit 1)),
    timeout_milliseconds := 300000
  );
$cron$);

-- o alerta diário das 10:30 ('questor-alerta-diario', v2.23.2) permanece como está.
