-- ============================================================
-- Cobrança Pro v2.24.0 — disparo automático das cobranças (a partir das 10:00)
-- Pedido do usuário em 02/12/2026: "envio automático às 10h, depois de ter conferido com o Questor".
-- Idempotente. O disparo nasce DESLIGADO (disparo_auto_ativo = false); o diretor liga
-- pelo app (Sistema → Empresas → Disparo automático) ou pelo RPC cob_disparo_auto_set.
--
-- 1) cob_automacao_config.disparo_auto_ativo — chave liga/desliga do diretor.
-- 2) cob_automacao_config.disparo_lock_ate — trava de concorrência (duas execuções
--    não enviam ao mesmo tempo).
-- 2b) cob_automacao_config.disparo_intervalo_dias — intervalo mínimo entre duas cobranças
--    automáticas ao mesmo cliente (1 = no máximo uma por dia, como no Passo 3 manual).
-- 3) cob_automacao_execucoes.origem passa a aceitar 'disparo_auto' (o relatório de
--    data e hora de cada envio fica registrado em resumo.envios).
-- 4) Agenda (pg_cron, UTC; Brasília = UTC-3): dias úteis, 10:05 e depois a cada 15 min
--    até 11:50 — a Edge Function cobranca-disparo só segue se a conferência com o
--    Questor (sincronização horária das 10:00) estiver fresca e sem risco; sem nada
--    pendente, as tentativas seguintes não fazem nada.
-- ============================================================

alter table public.cob_automacao_config
  add column if not exists disparo_auto_ativo boolean not null default false,
  add column if not exists disparo_lock_ate timestamptz;
comment on column public.cob_automacao_config.disparo_auto_ativo is
  'v2.24.0: liga o disparo automático das cobranças (Edge Function cobranca-disparo, dias úteis a partir das 10:00). Só o diretor liga.';
comment on column public.cob_automacao_config.disparo_lock_ate is
  'v2.24.0: trava de concorrência do disparo automático (lease de alguns minutos).';

alter table public.cob_automacao_config
  add column if not exists disparo_intervalo_dias integer not null default 1;
do $$ begin
  alter table public.cob_automacao_config
    add constraint cob_automacao_config_disparo_intervalo_check check (disparo_intervalo_dias between 1 and 30);
exception when duplicate_object then null; end $$;
comment on column public.cob_automacao_config.disparo_intervalo_dias is
  'v2.24.0: intervalo mínimo, em dias, entre duas cobranças automáticas ao mesmo cliente (1 = no máximo uma por dia, como no Passo 3 manual).';

-- origem 'disparo_auto' nas execuções
alter table public.cob_automacao_execucoes drop constraint if exists cob_automacao_execucoes_origem_check;
alter table public.cob_automacao_execucoes
  add constraint cob_automacao_execucoes_origem_check
  check (origem = any (array['robo'::text, 'app'::text, 'questor_api'::text, 'disparo_auto'::text]));

-- liga/desliga (só diretor)
create or replace function public.cob_disparo_auto_set(p_tenant_id uuid, p_ativo boolean)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Ligar ou desligar o disparo automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  update public.cob_automacao_config
     set disparo_auto_ativo = coalesce(p_ativo, false), atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'ativo', coalesce(p_ativo, false));
end $$;
revoke all on function public.cob_disparo_auto_set(uuid, boolean) from public, anon;
grant execute on function public.cob_disparo_auto_set(uuid, boolean) to authenticated;

-- intervalo entre cobranças (só diretor)
create or replace function public.cob_disparo_intervalo_set(p_tenant_id uuid, p_dias integer)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Ajustar o disparo automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  if p_dias is null or p_dias < 1 or p_dias > 30 then
    raise exception 'O intervalo entre cobranças deve ficar entre 1 e 30 dias.';
  end if;
  update public.cob_automacao_config
     set disparo_intervalo_dias = p_dias, atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'intervalo_dias', p_dias);
end $$;
revoke all on function public.cob_disparo_intervalo_set(uuid, integer) from public, anon;
grant execute on function public.cob_disparo_intervalo_set(uuid, integer) to authenticated;

-- agenda: dias úteis, 10:05 + a cada 15 min até 11:50 de Brasília (13:05–14:50 UTC)
do $$ begin
  perform cron.unschedule('cobranca-disparo-automatico');
exception when others then null; end $$;

select cron.schedule('cobranca-disparo-automatico', '5,20,35,50 13-14 * * 1-5', $cron$
  select net.http_post(
    url := 'https://yeujqjtjqtegsnzwwazb.supabase.co/functions/v1/cobranca-disparo',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- a anon key é pública (a mesma do index.html); serve só para passar no portão da função
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlldWpxanRqcXRlZ3Nuend3YXpiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODU1NDE0OTksImV4cCI6MjEwMTExNzQ5OX0.5p1_wJ_aApJpRrN6tFu8qmAytK5FMXWt1soCubpzqao',
      'x-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'questor_cron_token')
    ),
    body := jsonb_build_object('acao', 'disparar',
      'tenant_id', (select id::text from public.cob_tenants where ativo limit 1)),
    timeout_milliseconds := 170000
  );
$cron$);
