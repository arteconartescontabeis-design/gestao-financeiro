-- ============================================================================
-- Cobrança Pro v2.27.1 — semáforo de liberação (cob_liberacao_disparos) conforme a integração com o Questor
-- ============================================================================
-- Antes: exigia, todo dia, retorno CNAB processado + confronto manual feito + nenhum item de retorno pendente. Com a integração
-- do Questor em modo "fonte" (v2.23.0) a conferência vem da API a cada hora e o retorno do banco deixou de ser obrigatório —
-- o semáforo ficava sempre "não liberado" ("Nenhum retorno processado hoje", "Nenhum confronto feito hoje").
-- Agora, com cob_automacao_config.questor_api_modo = 'fonte', vale a MESMA regra do disparo automático (cobranca-disparo, G3):
--   • última execução 'questor_api' existe, não terminou com erro e tem no máximo 75 min;
--   • a conferência cobriu todas as empresas ativas com CNPJ do Questor;
--   • nenhum item de retorno pendente (divergente / não identificada) — vale em qualquer modo.
-- Sem o modo 'fonte' a regra antiga (retorno + confronto do dia) continua valendo. O retorno inclui, além do que já tinha:
--   via ('questor' | 'retorno'), conferencia_idade_min, clientes_retidos, mensagem (texto do "liberado").
-- Só CREATE OR REPLACE (grants mantidos). Aplicada em 04/12/2026 pelo execute_sql.
-- Também em 04/12/2026 (dados, sem DDL): 5 itens de retorno pendentes (4 de 30/11 e 1 de 30/10) marcados como 'ignorada' com motivo
-- e trilha em cob_auditoria (nenhuma baixa foi feita).
-- ============================================================================
create or replace function public.cob_liberacao_disparos(p_tenant_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ret record; v_conf record; v_q record; v_pend int; v_motivos text[] := '{}'::text[];
  v_modo text; v_via text := 'retorno'; v_idade int; v_retidos int := 0; v_esp int; v_cob int; v_msg text;
begin
  if not public.cob_tem_acesso(p_tenant_id) then raise exception 'Sem acesso ao tenant'; end if;

  select * into v_ret from public.cob_automacao_execucoes
   where tenant_id = p_tenant_id and etapa = 'retorno' and iniciado_em::date = current_date order by iniciado_em desc limit 1;
  select * into v_conf from public.cob_confrontos where tenant_id = p_tenant_id and criado_em::date = current_date order by criado_em desc limit 1;
  select count(*) into v_pend from public.cob_conciliacao_itens where tenant_id = p_tenant_id and status in ('divergente', 'nao_identificada');
  select questor_api_modo into v_modo from public.cob_automacao_config where tenant_id = p_tenant_id;

  if v_pend > 0 then v_motivos := array_append(v_motivos, format('%s item(ns) de retorno pendente(s)', v_pend)); end if;

  if coalesce(v_modo, '') = 'fonte' then
    v_via := 'questor';
    select * into v_q from public.cob_automacao_execucoes
     where tenant_id = p_tenant_id and etapa = 'questor_api' order by iniciado_em desc limit 1;
    if v_q.id is null then
      v_motivos := array_append(v_motivos, 'Nenhuma conferência com o Questor registrada'::text);
    else
      v_idade := round(extract(epoch from (now() - coalesce(v_q.concluido_em, v_q.iniciado_em))) / 60);
      if v_q.status = 'erro' then
        v_motivos := array_append(v_motivos, 'A última sincronização com o Questor terminou com erro'::text);
      elsif v_idade > 75 then
        v_motivos := array_append(v_motivos, format('A última conferência com o Questor é de %s min atrás (limite 75 min)', v_idade));
      end if;
      select coalesce(sum(jsonb_array_length(c -> 'bloquear_clientes')), 0), count(*) into v_retidos, v_cob
        from jsonb_array_elements(coalesce(v_q.resumo -> 'conferencia', v_q.resumo -> 'por_empresa', '[]'::jsonb)) c
       where jsonb_typeof(c -> 'bloquear_clientes') = 'array';
      select count(*) into v_esp from public.cob_empresas where tenant_id = p_tenant_id and ativo is true and questor_cnpj is not null;
      if v_q.status <> 'erro' and v_idade <= 75 and v_cob < v_esp then
        v_motivos := array_append(v_motivos, format('A conferência com o Questor cobriu %s de %s empresas', v_cob, v_esp));
      end if;
    end if;
  else
    if v_ret.id is null then v_motivos := array_append(v_motivos, 'Nenhum retorno processado hoje'::text); end if;
    if v_conf.id is null then v_motivos := array_append(v_motivos, 'Nenhum confronto feito hoje'::text);
    elsif not v_conf.confere then
      v_motivos := array_append(v_motivos, format('Confronto de hoje não conferiu (%s divergente(s), %s só no relatório, %s só no app)', v_conf.divergentes_valor, v_conf.so_relatorio, v_conf.so_app));
    end if;
  end if;

  if v_via = 'questor' and v_idade is not null then
    v_msg := format('Conferência com o Questor feita há %s min, sem erro e sem pendências de retorno.', v_idade)
          || case when v_retidos > 0 then format(' %s cliente(s) ficam retidos no disparo automático por não fecharem com o Questor.', v_retidos) else '' end;
  end if;

  return jsonb_build_object('liberado', cardinality(v_motivos) = 0, 'motivos', to_jsonb(v_motivos),
    'retorno_hoje', v_ret.id is not null, 'itens_pendentes', v_pend, 'confronto_id', v_conf.id, 'confronto_confere', coalesce(v_conf.confere, false),
    'via', v_via, 'conferencia_idade_min', v_idade, 'clientes_retidos', v_retidos, 'mensagem', v_msg);
end $$;
