-- ============================================================================
-- Cobrança Pro v2.26.0 — botão "Cancelar e reconectar WhatsApp"
-- ============================================================================
-- O serviço artecon-whats (ARTEAPP01, fora do GitHub) é quem mantém a conexão com o WhatsApp e grava o estado em
-- cob_whatsapp_sessao (RPC cob_whatsapp_sessao_set). O app não consegue "mandar" nada ao serviço direto — então o pedido
-- vai por um campo da própria sessão, que o serviço lê junto com o sinal:
--   comando = 'reconectar'  → o serviço deve encerrar a sessão atual (logout), gerar um NOVO QR Code (status 'aguardando_qr' + qr)
--                             e, ao atender, chamar cob_whatsapp_comando_ok(tenant) para limpar o pedido.
-- O app (só diretor) usa cob_whats_reconectar(tenant): grava o pedido, põe a sessão em 'conectando' (o gotejador só libera
-- mensagens com a sessão 'conectado') e devolve para a espera ('agendado') o que estava 'pendente' — nada sai durante a troca.
-- p_cancelar = true desfaz o pedido. Idempotente. Não apaga dados.
-- Aplicada em 04/12/2026 pelo execute_sql.
-- ============================================================================

-- 1) campos do pedido
alter table public.cob_whatsapp_sessao
  add column if not exists comando text,
  add column if not exists comando_em timestamptz,
  add column if not exists comando_por text;

do $$ begin
  alter table public.cob_whatsapp_sessao
    add constraint cob_whatsapp_sessao_comando_ck check (comando is null or comando in ('reconectar'));
exception when duplicate_object then null; end $$;

-- 2) pedido feito pelo app (só diretor)
create or replace function public.cob_whats_reconectar(p_tenant_id uuid, p_cancelar boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text := coalesce(auth.jwt() ->> 'email', ''); v_sess public.cob_whatsapp_sessao; v_dev int := 0;
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Reconectar o WhatsApp é permitido só ao diretor.' using errcode = '42501';
  end if;
  select * into v_sess from public.cob_whatsapp_sessao where tenant_id = p_tenant_id;
  if v_sess.tenant_id is null then
    raise exception 'O serviço do WhatsApp (artecon-whats) ainda não se registrou — não há conexão para reconectar.';
  end if;
  if coalesce(p_cancelar, false) then
    update public.cob_whatsapp_sessao set comando = null, comando_em = null, comando_por = null where tenant_id = p_tenant_id;
    return jsonb_build_object('ok', true, 'cancelado', true);
  end if;
  update public.cob_whatsapp_sessao
     set comando = 'reconectar', comando_em = now(), comando_por = nullif(v_email, ''),
         status = 'conectando', qr = null, erro = null, atualizado_em = now()
   where tenant_id = p_tenant_id;
  -- o que já tinha sido liberado ao serviço e ainda não saiu volta para a espera (sai depois, espaçado)
  update public.cob_whatsapp_fila set status = 'agendado', liberado_em = null where tenant_id = p_tenant_id and status = 'pendente';
  get diagnostics v_dev = row_count;
  return jsonb_build_object('ok', true, 'devolvidas_a_espera', v_dev);
end $$;
revoke all on function public.cob_whats_reconectar(uuid, boolean) from public, anon;
grant execute on function public.cob_whats_reconectar(uuid, boolean) to authenticated;

-- 3) o serviço confirma que atendeu (mesma regra de acesso das demais RPCs do serviço)
create or replace function public.cob_whatsapp_comando_ok(p_tenant_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.cob_usuarios_tenants u where u.tenant_id = p_tenant_id and u.usuario_id = auth.uid() and u.ativo) then
    raise exception 'sem acesso ao tenant';
  end if;
  update public.cob_whatsapp_sessao set comando = null, comando_em = null, comando_por = null where tenant_id = p_tenant_id;
end $$;
revoke all on function public.cob_whatsapp_comando_ok(uuid) from public, anon;
grant execute on function public.cob_whatsapp_comando_ok(uuid) to authenticated;

-- 4) intervalo padrão revisado (v2.26.0): 1 a 2 min (antes 1 a 3)
update public.cob_politicas set whats_intervalo_min = 1, whats_intervalo_max = 2 where whats_intervalo_min = 1 and whats_intervalo_max = 3;
alter table public.cob_politicas alter column whats_intervalo_max set default 2;
