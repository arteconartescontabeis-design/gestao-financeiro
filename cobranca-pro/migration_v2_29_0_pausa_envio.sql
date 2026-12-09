-- ============================================================
-- Cobrança Pro v2.29.0 — PAUSA DO ENVIO (09/12/2026)
-- Incidente de 09/12: boletos duplicados pelo questor-sync v1.12 foram cobrados em dobro. Esta migration dá ao app:
--   • motivo / hora / autor da pausa do envio automático (gravados pelo diretor ou pelo próprio sistema);
--   • pausa por CANAL (e-mail e WhatsApp separados) lida pelo cobranca-disparo;
--   • RPCs: cob_envio_pausar (qualquer usuário com acesso — pausar é sempre seguro),
--           cob_envio_retomar (só diretor, e só confirmando "conferi"),
--           cob_envio_canais (só diretor).
--   • trava de repetição do aviso do freio de criação (questor_freio_hash).
-- O interruptor continua sendo cob_automacao_config.disparo_auto_ativo (false = PAUSADO).
-- Idempotente: pode rodar de novo.
-- ============================================================

alter table public.cob_automacao_config
  add column if not exists disparo_pausa_motivo text,
  add column if not exists disparo_pausa_em     timestamptz,
  add column if not exists disparo_pausa_por    text,
  add column if not exists disparo_email_ativo  boolean not null default true,
  add column if not exists disparo_whats_ativo  boolean not null default true,
  add column if not exists questor_freio_hash   text;

-- botão antigo (Sistema → Empresas) continua valendo e agora também grava motivo/hora/autor
create or replace function public.cob_disparo_auto_set(p_tenant_id uuid, p_ativo boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Ligar ou desligar o disparo automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  update public.cob_automacao_config
     set disparo_auto_ativo = coalesce(p_ativo, false),
         disparo_pausa_motivo = case when coalesce(p_ativo, false) then null else 'Desligado manualmente (Sistema → Empresas)' end,
         disparo_pausa_em     = case when coalesce(p_ativo, false) then null else now() end,
         disparo_pausa_por    = case when coalesce(p_ativo, false) then null else coalesce(auth.jwt() ->> 'email', 'usuário') end,
         atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'ativo', coalesce(p_ativo, false));
end $function$;

-- PAUSAR: qualquer usuário com acesso ao tenant (pausar nunca causa envio)
create or replace function public.cob_envio_pausar(p_tenant_id uuid, p_motivo text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  update public.cob_automacao_config
     set disparo_auto_ativo = false,
         disparo_pausa_motivo = left(coalesce(nullif(btrim(p_motivo), ''), 'Pausado manualmente'), 500),
         disparo_pausa_em = now(),
         disparo_pausa_por = coalesce(auth.jwt() ->> 'email', 'usuário'),
         atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'ativo', false);
end $function$;

-- RETOMAR: só o diretor, e só confirmando que conferiu (a pausa automática do sistema exige esse "conferi")
create or replace function public.cob_envio_retomar(p_tenant_id uuid, p_conferi boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Retomar o envio automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  if not coalesce(p_conferi, false) then
    raise exception 'Confirme que conferiu os boletos antes de retomar o envio.' using errcode = '22023';
  end if;
  update public.cob_automacao_config
     set disparo_auto_ativo = true,
         disparo_pausa_motivo = null, disparo_pausa_em = null, disparo_pausa_por = null,
         atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'ativo', true);
end $function$;

-- CANAIS: o diretor liga/desliga e-mail e WhatsApp do envio automático separadamente
create or replace function public.cob_envio_canais(p_tenant_id uuid, p_email boolean, p_whats boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Escolher os canais do envio automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  update public.cob_automacao_config
     set disparo_email_ativo = coalesce(p_email, true), disparo_whats_ativo = coalesce(p_whats, true),
         atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'email', coalesce(p_email, true), 'whats', coalesce(p_whats, true));
end $function$;

revoke all on function public.cob_envio_pausar(uuid, text) from public, anon;
revoke all on function public.cob_envio_retomar(uuid, boolean) from public, anon;
revoke all on function public.cob_envio_canais(uuid, boolean, boolean) from public, anon;
grant execute on function public.cob_envio_pausar(uuid, text) to authenticated, service_role;
grant execute on function public.cob_envio_retomar(uuid, boolean) to authenticated, service_role;
grant execute on function public.cob_envio_canais(uuid, boolean, boolean) to authenticated, service_role;

-- ============================================================
-- Parte B (09/12/2026, aplicada logo depois da parte A)
--   • disparo_exige_vinculo (padrão true): o disparo automático só cobra boletos ligados a um título do Questor (questor_id);
--     boleto "só no app" fica FORA da cobrança até o diretor decidir (pedido do usuário: a única fonte é o Questor Negócio).
--   • disparo_conferi_em: o "conferi" do diretor ao retomar o envio — vale o dia inteiro e libera a trava de salto do saldo (G8).
-- ============================================================
alter table public.cob_automacao_config
  add column if not exists disparo_exige_vinculo boolean not null default true,
  add column if not exists disparo_conferi_em    timestamptz;

create or replace function public.cob_disparo_auto_set(p_tenant_id uuid, p_ativo boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Ligar ou desligar o disparo automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  update public.cob_automacao_config
     set disparo_auto_ativo = coalesce(p_ativo, false),
         disparo_pausa_motivo = case when coalesce(p_ativo, false) then null else 'Desligado manualmente (Sistema → Empresas)' end,
         disparo_pausa_em     = case when coalesce(p_ativo, false) then null else now() end,
         disparo_pausa_por    = case when coalesce(p_ativo, false) then null else coalesce(auth.jwt() ->> 'email', 'usuário') end,
         disparo_conferi_em   = case when coalesce(p_ativo, false) then now() else disparo_conferi_em end,
         atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'ativo', coalesce(p_ativo, false));
end $function$;

create or replace function public.cob_envio_retomar(p_tenant_id uuid, p_conferi boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Retomar o envio automático é permitido só ao diretor.' using errcode = '42501';
  end if;
  if not coalesce(p_conferi, false) then
    raise exception 'Confirme que conferiu os boletos antes de retomar o envio.' using errcode = '22023';
  end if;
  update public.cob_automacao_config
     set disparo_auto_ativo = true,
         disparo_pausa_motivo = null, disparo_pausa_em = null, disparo_pausa_por = null,
         disparo_conferi_em = now(),
         atualizado_em = now(), atualizado_por = auth.uid()
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Configuração do tenant não encontrada.'; end if;
  return jsonb_build_object('ok', true, 'ativo', true);
end $function$;
