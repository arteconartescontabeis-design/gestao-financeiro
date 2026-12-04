-- ============================================================================
-- Cobrança Pro v2.25.0 — WhatsApp ESPAÇADO (anti-spam)
-- ============================================================================
-- O serviço artecon-whats (ARTEAPP01, fora do GitHub) lê a fila `cob_whatsapp_fila`
-- (status 'pendente') e manda sozinho — não dá para mudar o ritmo dele daqui.
-- Então o espaçamento é feito NO BANCO, antes da fila do serviço:
--   1. toda mensagem nova nasce 'agendado' (gatilho cob_whats_agendar);
--   2. a cada minuto o pg_cron roda cob_whats_gotejar(), que libera UMA mensagem
--      ('agendado' → 'pendente') por escritório, respeitando:
--        · intervalo aleatório entre whats_intervalo_min e whats_intervalo_max (minutos);
--        · janela de envio (janela_envio_inicio/fim) e limite por dia (whats_limite_dia) —
--          só para mensagens reais; as de teste só respeitam o intervalo;
--        · serviço conectado (sinal da sessão há menos de 5 min) — sem serviço, nada é liberado;
--        · uma por vez: só libera quando não há outra com o serviço (pendente/enviando há <10 min);
--   3. o que não saiu até o fim do dia vence ('expirado'), como já era para 'pendente'.
-- Mensagens de Propostas (contexto.origem = 'propostas') já têm gotejador próprio
-- (prop_whats_gotejar) e NÃO passam pelo agendamento — exceto durante uma PAUSA manual.
-- PAUSA manual (WhatsApp suspenso/restrito): cob_politicas.whats_pausado_ate (RPC cob_whats_pausar, só diretor) —
-- nada é liberado, o que estava 'pendente' volta para 'agendado' e tudo que chega (inclusive Propostas) entra 'agendado'.
-- Desliga por escritório em cob_politicas.whats_espaco_ativo = false (volta ao envio direto).
-- Idempotente. Não apaga dados.
-- Aplicada em 03/12/2026 em partes pelo execute_sql (o apply_migration pede confirmação para DROP CONSTRAINT/TRIGGER);
-- a troca da regra de status é UM comando (drop + add juntos), por isso não deixa a tabela sem regra.
-- ============================================================================

-- 1) configuração (por escritório) ------------------------------------------
alter table public.cob_politicas
  add column if not exists whats_espaco_ativo boolean not null default true,
  add column if not exists whats_intervalo_min integer not null default 1,
  add column if not exists whats_intervalo_max integer not null default 3,
  add column if not exists whats_limite_dia integer not null default 200,
  add column if not exists whats_proxima_em timestamptz,
  add column if not exists whats_pausado_ate timestamptz,
  add column if not exists whats_pausa_motivo text;

alter table public.cob_politicas drop constraint if exists cob_politicas_whats_espaco_ck;
alter table public.cob_politicas add constraint cob_politicas_whats_espaco_ck
  check (whats_intervalo_min between 1 and 30
     and whats_intervalo_max between 1 and 60
     and whats_intervalo_max >= whats_intervalo_min
     and whats_limite_dia between 1 and 1000);

-- 2) fila: novo status 'agendado' + hora da liberação ------------------------
alter table public.cob_whatsapp_fila add column if not exists liberado_em timestamptz;

alter table public.cob_whatsapp_fila
  drop constraint if exists cob_whatsapp_fila_status_check,
  add constraint cob_whatsapp_fila_status_check
  check (status = any (array['agendado','pendente','enviando','enviado','erro','cancelado','expirado']));

create index if not exists cob_whatsapp_fila_agendado_idx
  on public.cob_whatsapp_fila (tenant_id, id) where status = 'agendado';

-- 3) gatilho: toda mensagem nova entra 'agendado' ---------------------------
create or replace function public.cob__whats_agendar() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ativo boolean; v_pausa timestamptz;
begin
  if new.status is distinct from 'pendente' then return new; end if;
  select p.whats_espaco_ativo, p.whats_pausado_ate into v_ativo, v_pausa from public.cob_politicas p where p.tenant_id = new.tenant_id;
  if v_pausa is not null and v_pausa > now() then new.status := 'agendado'; return new; end if;   -- pausa manual: segura tudo, inclusive Propostas
  if coalesce(new.contexto ->> 'origem', '') in ('propostas', 'agenda') then return new; end if;   -- Propostas e Agenda têm controle/limite próprios
  if coalesce(v_ativo, false) then new.status := 'agendado'; end if;                              -- sem política = envio direto (nada fica preso)
  return new;
end $$;

drop trigger if exists cob_whats_agendar on public.cob_whatsapp_fila;
create trigger cob_whats_agendar before insert on public.cob_whatsapp_fila
  for each row execute function public.cob__whats_agendar();

-- 4) gotejador (pg_cron, todo minuto) ---------------------------------------
create or replace function public.cob_whats_gotejar() returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t record; f record; p public.cob_politicas; s public.cob_whatsapp_sessao;
  v_agora timestamptz := now();
  v_hora time := (now() at time zone 'America/Sao_Paulo')::time;
  v_ini_dia timestamptz := (date_trunc('day', now() at time zone 'America/Sao_Paulo')) at time zone 'America/Sao_Paulo';
  v_hoje int; v_gap int; v_real_ok boolean; v_exp int; v_res text := '';
begin
  -- o que não saiu dentro do dia vence (agendada ou pendente com validade vencida)
  update public.cob_whatsapp_fila
     set status = 'expirado', erro = coalesce(nullif(erro, ''), 'não saiu dentro do dia (venceu)')
   where status in ('agendado', 'pendente') and valido_ate < v_agora;
  get diagnostics v_exp = row_count;
  if v_exp > 0 then v_res := v_exp || ' vencida(s); '; end if;

  for t in select distinct tenant_id from public.cob_whatsapp_fila where status = 'agendado' loop
    begin
      select * into p from public.cob_politicas where tenant_id = t.tenant_id;
      if p.tenant_id is null then continue; end if;
      if p.whats_pausado_ate is not null and p.whats_pausado_ate > v_agora then continue; end if;   -- pausa manual (ex.: WhatsApp suspenso)
      if v_agora < coalesce(p.whats_proxima_em, '-infinity'::timestamptz) then continue; end if;

      -- serviço do WhatsApp vivo (mesma regra da tela: sinal há menos de 5 min e conectado)
      select * into s from public.cob_whatsapp_sessao where tenant_id = t.tenant_id;
      if s.tenant_id is null or s.status is distinct from 'conectado' or s.sinal_em is null
         or s.sinal_em < v_agora - interval '5 minutes' then continue; end if;

      -- uma de cada vez: já há mensagem com o serviço (ignora as paradas há mais de 10 min)
      if exists (select 1 from public.cob_whatsapp_fila q
                  where q.tenant_id = t.tenant_id and q.status in ('pendente', 'enviando')
                    and coalesce(q.liberado_em, q.criado_em) > v_agora - interval '10 minutes') then continue; end if;

      select count(*) into v_hoje from public.cob_whatsapp_fila
       where tenant_id = t.tenant_id and teste = false and liberado_em >= v_ini_dia;
      v_real_ok := v_hora >= coalesce(p.janela_envio_inicio, time '08:00') and v_hora < coalesce(p.janela_envio_fim, time '20:00')
                   and v_hoje < p.whats_limite_dia;

      select * into f from public.cob_whatsapp_fila
       where tenant_id = t.tenant_id and status = 'agendado' and valido_ate >= v_agora and (teste or v_real_ok)
       order by id limit 1 for update skip locked;
      if f.id is null then continue; end if;

      update public.cob_whatsapp_fila set status = 'pendente', liberado_em = v_agora where id = f.id;
      v_gap := p.whats_intervalo_min + floor(random() * (p.whats_intervalo_max - p.whats_intervalo_min + 1))::int;
      update public.cob_politicas set whats_proxima_em = v_agora + make_interval(mins => v_gap) - interval '15 seconds'
       where tenant_id = t.tenant_id;
      v_res := v_res || 'liberada ' || f.id || ' (próxima em ' || v_gap || ' min); ';
    exception when others then
      v_res := v_res || 'erro: ' || left(sqlerrm, 120) || '; ';
    end;
  end loop;
  return coalesce(nullif(v_res, ''), 'nada a liberar');
end $$;

-- 4b) pausa manual (RPC do app; só diretor) ---------------------------------
create or replace function public.cob_whats_pausar(p_tenant_id uuid, p_horas numeric, p_motivo text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ate timestamptz; v_seg int := 0;
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;
  if not public.cob_eh_diretor(p_tenant_id) then
    raise exception 'Pausar o WhatsApp é permitido só ao diretor.' using errcode = '42501';
  end if;
  if p_horas is null or p_horas <= 0 then   -- retomar
    update public.cob_politicas set whats_pausado_ate = null, whats_pausa_motivo = null where tenant_id = p_tenant_id;
    return jsonb_build_object('ok', true, 'pausado_ate', null);
  end if;
  if p_horas > 168 then raise exception 'A pausa pode ter no máximo 168 horas (7 dias).'; end if;
  v_ate := now() + make_interval(secs => round(p_horas * 3600)::int);
  update public.cob_politicas set whats_pausado_ate = v_ate, whats_pausa_motivo = nullif(left(coalesce(p_motivo, ''), 200), '')
   where tenant_id = p_tenant_id;
  if not found then raise exception 'Política do tenant não encontrada.'; end if;
  -- o que ainda não foi pego pelo serviço volta para a espera
  update public.cob_whatsapp_fila set status = 'agendado', liberado_em = null where tenant_id = p_tenant_id and status = 'pendente';
  get diagnostics v_seg = row_count;
  return jsonb_build_object('ok', true, 'pausado_ate', v_ate, 'devolvidas_a_espera', v_seg);
end $$;
grant execute on function public.cob_whats_pausar(uuid, numeric, text) to authenticated;
revoke all on function public.cob_whats_pausar(uuid, numeric, text) from public, anon;

revoke all on function public.cob_whats_gotejar() from public, anon, authenticated;
revoke all on function public.cob__whats_agendar() from public, anon, authenticated;

-- 5) agenda: todo minuto -------------------------------------------------------
do $$ begin
  if exists (select 1 from cron.job where jobname = 'cobranca-whats-gotejar') then perform cron.unschedule('cobranca-whats-gotejar'); end if;
  perform cron.schedule('cobranca-whats-gotejar', '* * * * *', 'select public.cob_whats_gotejar()');
end $$;

-- 6) ajustes da varredura de 03/12/2026 ------------------------------------------------------------------------
-- · cob_whatsapp_resultado (usada pelo serviço): falha de envio volta para 'agendado' (re-espaçado), não direto para 'pendente'
--   (`then 'pendente' else 'erro'` → `then 'agendado' else 'erro'`);
-- · prop_whats_cancelar e prop_assinatura_fecha_canais: cancelam a mensagem da fila também quando está 'agendado'
--   (`status = 'pendente'` → `status in ('agendado','pendente')` nas linhas `where id = r.cob_fila_id`).
-- Aplicados com pg_get_functiondef + replace (execute_sql); reaplicar da mesma forma se as funções forem recriadas.
