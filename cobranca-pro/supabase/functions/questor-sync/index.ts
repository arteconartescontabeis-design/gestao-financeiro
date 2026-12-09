// ============================================================
// COBRANÇA PRO — Edge Function: questor-sync  (v1.13 · app v2.29.0)
// v1.13 (09/12/2026): INCIDENTE DA DUPLICAÇÃO — a v1.12 criou 84 parcelas "QN…" em 08/12 16:00, 71 delas CÓPIAS de boletos que o app já tinha
//         (o título da API só traz "2", "4"… e o boleto do app guarda "D5146"/"U16594": nenhuma chave casava, e quem não casa era criado).
//         O disparo das 10:05 de 09/12 somou original + cópia na mesma cobrança (~R$ 88 mil a mais, ~18 clientes). Correções:
//         (1) ANTES DE CRIAR, procura boleto do MESMO cliente, vencimento e valor ainda sem vínculo com a API e ADOTA o id (na conferência também);
//         (2) VÍNCULO POR ID VALIDADO: se o documento (CPF/CNPJ) do cliente do título da API for diferente do da parcela que adotou aquele id,
//             o vínculo errado é desfeito (`desvinculadas`) e o título segue o casamento normal;
//         (3) FREIO DE CRIAÇÃO: mais de 10 títulos novos numa mesma empresa e rodada → NADA é criado, o disparo automático é PAUSADO e o relatório
//             vai por e-mail; o diretor libera pelo app (sincronizar com `liberar_criacao`) depois de conferir;
//         (4) QUEDA BRUSCA DA LISTA DA API (vazia/parcial, mais de 10% abaixo do maior valor das últimas rodadas) → a empresa não é sincronizada,
//             a conferência sai com `api_anomalia` (o disparo retém tudo) e o envio é pausado com aviso por e-mail;
//         (5) a conferência passa a devolver `duplicadas_app` (boletos abertos repetidos no app: mesmo cliente, vencimento e valor) e
//             `bloquear_clientes` inclui esses clientes.
// v1.12 (08/12/2026): CASAMENTO título da API × parcela do app NÃO TROCA MAIS DE CLIENTE. Título sem espécie só tem o número do documento ("2","4","5"…)
//         e esse número se repete entre clientes; o mapa guardava UMA parcela por chave, então vários clientes da API caíam na mesma parcela do app
//         (relatório "divergência de valor" falso, cliente dono da parcela retido, título dos outros nunca importado e baixa na parcela errada).
//         Agora: id da API (questor_id) > nosso número do banco (6+ dígitos) > número curto SÓ no mesmo cliente (CPF/CNPJ; sem documento, nome) e só se
//         a parcela não for de outro título da API. Na criação, nosso número ocupado vira "QN<id da API>". A comparação (modo paralelo) também passou a usar o id da API.
// v1.11 (08/12/2026): `alertarEmail` agora DEVOLVE se o e-mail saiu de verdade (central respondeu 2xx). O relatório "informações que não fecham"
//         só grava a trava de repetição (`questor_alerta_hash`) quando o e-mail saiu — antes, com a central fora do ar, o quadro era marcado como
//         "já avisado" e o e-mail nunca mais era tentado enquanto o quadro não mudasse.
// v1.10 (08/12/2026): endereço da central de e-mail CORRIGIDO — o hub Artecon Mail foi migrado em 10/11/2026 para o projeto Gestão Empresarial
//         e Financeiro (vuwgxndahrzinfdlapxz); a versão anterior apontava para o projeto antigo (apagado) e o disparo travava na trava G7 ("central de e-mail não respondeu").
// v1.9 (03/12): a sincronização COMPLETA o nome do cliente cortado em 30 caracteres (limite da remessa) com a razão social inteira que vem da API —
//   só quando o nome do app tem exatamente 30 caracteres e é o início do nome da API (nada mais é alterado).
// v1.8 (03/12): cliente casado pelo documento SEM zeros à esquerda (a API manda "00959061932", cadastros antigos têm "959061932") — antes criava
//   um cliente duplicado, sem contatos, para cada título em aberto desses clientes; em duplicidade prefere o cadastro mais antigo.
// v1.7 (03/12): a conferência passa a devolver, por empresa, `bloquear_clientes` — os ids dos
//   clientes que têm título liquidado no banco e aberto no app, ou divergência de valor. O disparo
//   automático (Edge Function cobranca-disparo) NÃO cobra esses clientes até o quadro fechar.
// v1.6 (01/12, a pedido do usuário): SINCRONIZAÇÃO DE HORA EM HORA pela agenda
// (08:00–20:00 de Brasília) — a agenda agora pode chamar 'sincronizar', mas ela SÓ
// GRAVA com o modo 'fonte' ligado pelo diretor (desligado = só confere, nada grava).
// Depois de sincronizar, a função CONFERE de novo e, quando as informações NÃO FECHAM
// (liquidado no banco × aberto no app, divergência de valor, só na API, só no app),
// manda um RELATÓRIO DETALHADO por e-mail, título a título (até 60 por categoria).
// Trava de repetição: o quadro vira um hash em cob_automacao_config.questor_alerta_hash
// e o e-mail só sai quando o quadro MUDA (senão seriam 13 e-mails iguais por dia).
// v1.5 (21/11): horários do usuário — capturas às 10:00/16:00 SEM e-mail; ação nova
// 'alertar' (agenda das 10:30) lê a última captura e só envia e-mail se houver risco.
// v1.4 (21/11): captura AGENDADA (pg_cron manda o token interno 'questor_cron_token'
// do cofre; por esse caminho só a ação 'capturar' é aceita — a fonte única continua
// exclusiva do diretor logado) e ALERTA POR E-MAIL (cob_automacao_config.
// questor_alerta_email, só @artecon.cnt.br) quando a captura encontra
// "liquidada no banco × aberta no app", divergência de valor ou erro.
// v1.2 (21/11): casamento pelo núcleo do nosso número Sicredi (o app guarda
// AA+NNNNNN+DV, a API devolve só NNNNNN) e contador so_app no paralelo.
// v1.3 (21/11): leitura do banco PAGINADA (o PostgREST corta em 1.000 linhas —
// as parcelas mais novas ficavam fora e viravam "só na API" por engano).
// Integração com a API do Questor Negócio em dois modos:
// 'paralelo' (padrão): só lê, compara com o app e registra em
// cob_automacao_execucoes (origem 'questor_api');
// 'fonte' (interruptor em cob_automacao_config.questor_api_modo,
// só o diretor liga): a sincronização grava títulos e aplica baixas.
//
// Ações (POST { acao, tenant_id, ... }):
//   • testar      — autentica na API e lista os estabelecimentos da conta
//   • capturar    — modo paralelo: compara títulos e baixas com o app e só registra
//   • sincronizar — v2.23.0, FONTE ÚNICA (diretor pelo app, ou a agenda horária —
//                   e só com o modo 'fonte' ligado em cob_automacao_config.
//                   questor_api_modo; a agenda com o modo desligado só confere):
//                   grava títulos novos (origem questor_api), adota o id da API em
//                   títulos já existentes e aplica BAIXAS (parcela aberta liquidada
//                   na API → cob_pagamentos forma 'boleto' + status 'paga'), pulando
//                   parcelas com pagamento estornado (v2.18); v1.6: confere em
//                   seguida e manda o relatório do que não fecha quando ele muda.
//   • boleto_pdf  — 2ª via: ReimprimirBoletoParcela devolve o PDF em base64
//                   ({ questor_ids: [id da parcela na API] }, até 5 por vez).
//
// Segurança:
//   • usuário logado e com vínculo ativo no tenant (conferido com o token dele, sob RLS);
//   • a chave da API vem do cofre do banco: segredo_servico('questor_api_key')
//     — só a chave de serviço lê; o valor nunca aparece em código, log ou resposta;
//   • o endereço da conta pode vir do cofre ('questor_api_url'); sem ele, usa o padrão.
// Secrets: nenhum novo (SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY já existem).
// ============================================================

const SB_URL  = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SB_SRK  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const QN_URL_PADRAO = "https://arteconartes.questornegocio.com.br";
const PAGINA_MAX = 500;      // máximo da API
const PAGINAS_TETO = 10;     // trava de segurança por consulta
const JANELA_VENC_DIAS = 400;    // títulos: vencimento de hoje-400 até hoje+60
const JANELA_VENC_FUTURO = 60;
const JANELA_BAIXAS_DIAS = 7;
const LIMITE_CRIACAO = 10;          // v1.13: freio — mais títulos novos que isto (por empresa, por rodada) = não grava, pausa o envio e avisa
const QUEDA_API_MAX = 0.10;         // v1.13: lista da API mais de 10% abaixo do maior valor das últimas rodadas = anomalia (vazia/parcial)
const QUEDA_API_MIN_BASE = 20;      // v1.13: só avalia a queda quando a base tem pelo menos 20 títulos

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function resposta(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

// ── cofre do banco (lista fechada em segredo_servico; v2.22.0 inclui as chaves do Questor) ──
async function segredo(nome: string): Promise<string> {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/segredo_servico`, {
      method: "POST", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json", apikey: SB_SRK, Authorization: `Bearer ${SB_SRK}` },
      body: JSON.stringify({ p_nome: nome }),
    });
    const v = r.ok ? await r.json() : null;
    return typeof v === "string" ? v : "";
  } catch { return ""; }
}

// ── consultas ao banco ──
async function restUsuario(token: string, caminho: string): Promise<unknown[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, { headers: { apikey: SB_ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`consulta (usuário) falhou: ${caminho.split("?")[0]} ${r.status}`);
  return await r.json();
}
async function restServico(caminho: string): Promise<unknown[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, { headers: { apikey: SB_SRK, Authorization: `Bearer ${SB_SRK}` } });
  if (!r.ok) throw new Error(`consulta falhou: ${caminho.split("?")[0]} ${r.status}`);
  return await r.json();
}
// v1.3: o PostgREST devolve no máximo 1.000 linhas por consulta — pagina até o fim
// (sem isto, as parcelas mais novas ficavam fora da comparação e viravam "só na API").
async function restServicoTudo(caminho: string): Promise<unknown[]> {
  const tudo: unknown[] = [];
  for (let de = 0; de < 100000; de += 1000) {
    const lote = await restServico(`${caminho}&limit=1000&offset=${de}&order=id`);
    tudo.push(...(Array.isArray(lote) ? lote : []));
    if (!Array.isArray(lote) || lote.length < 1000) break;
  }
  return tudo;
}
async function restServicoEscrever(metodo: string, caminho: string, body: unknown): Promise<unknown[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", apikey: SB_SRK, Authorization: `Bearer ${SB_SRK}`, Prefer: "return=representation" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${caminho.split("?")[0]}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 180)}`);
  return await r.json().catch(() => []);
}
async function registrarExecucao(tenantId: string, status: string, resumo: unknown, erro: string | null, email: string, iniciadoEm: string) {
  const r = await fetch(`${SB_URL}/rest/v1/cob_automacao_execucoes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SB_SRK, Authorization: `Bearer ${SB_SRK}`, Prefer: "return=minimal" },
    body: JSON.stringify({ tenant_id: tenantId, etapa: "questor_api", status, origem: "questor_api",
      resumo, erro, usuario_email: email, iniciado_em: iniciadoEm, concluido_em: new Date().toISOString() }),
  });
  if (!r.ok) console.warn("execução não registrada:", r.status, await r.text().catch(() => ""));
}

// ── v1.4: alerta interno por e-mail (central Artecon Mail, chave do cofre; só @artecon.cnt.br) ──
const MAIL_SEND_URL = "https://vuwgxndahrzinfdlapxz.supabase.co/functions/v1/mail-send";
// v1.11: devolve true SÓ quando a central respondeu 2xx (e-mail entregue à central); qualquer outra coisa = false.
async function alertarEmail(tenantId: string, assunto: string, html: string): Promise<boolean> {
  try {
    const cfg = await restServico(`cob_automacao_config?select=questor_alerta_email&tenant_id=eq.${tenantId}&limit=1`) as Record<string, unknown>[];
    const dest = String(cfg[0]?.questor_alerta_email || "").trim().toLowerCase();
    if (!dest || !dest.endsWith("@artecon.cnt.br")) { console.warn("alerta não enviado: destino ausente ou fora de @artecon.cnt.br"); return false; }
    const chave = await segredo("mail_hub_key_cobranca");
    if (!chave) { console.warn("alerta não enviado: chave da central ausente no cofre"); return false; }
    const r = await fetch(MAIL_SEND_URL, { method: "POST", signal: AbortSignal.timeout(20000),
      headers: { "Content-Type": "application/json", "x-api-key": chave },
      body: JSON.stringify({ app: "cobranca-pro", to: dest, assunto, html }) });
    if (!r.ok) { console.warn("alerta não enviado: central respondeu", r.status, (await r.text().catch(() => "")).slice(0, 200)); return false; }
    return true;
  } catch (e) { console.warn("alerta não enviado:", String(e)); return false; }
}

// ── v1.6: relatório detalhado do que NÃO FECHA + trava de repetição ──
const fmtBRL = (v: unknown) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const fmtData = (v: unknown) => { const s = String(v || "").slice(0, 10); const [a, m, d] = s.split("-"); return d ? `${d}/${m}/${a}` : s; };
const esc = (v: unknown) => String(v ?? "").replace(/</g, "&lt;");
function tabelaHtml(titulo: string, colunas: string[], linhas: unknown[][], total: number): string {
  if (!total) return "";
  const extra = total > linhas.length ? `<p style="font-size:12px;color:#777;">… e mais ${total - linhas.length} item(ns).</p>` : "";
  return `<h4 style="margin:14px 0 4px;">${titulo} — ${total}</h4>` +
    `<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-size:13px;">` +
    `<tr>${colunas.map((c) => `<th>${c}</th>`).join("")}</tr>` +
    linhas.map((l) => `<tr>${l.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("") +
    `</table>${extra}`;
}
// monta o corpo do relatório e uma "assinatura" do quadro (para o hash da trava de repetição)
function relatorioNaoFecha(comp: Record<string, unknown>[]): { html: string; assinatura: string } {
  let html = ""; const assin: unknown[] = [];
  for (const r of comp) {
    const det = (r.detalhes ?? {}) as Record<string, Record<string, unknown>[]>;
    const liq = det.liquidada_app_aberta || [], div = det.divergencia_valor || [];
    const sapi = det.so_api || [], sapp = det.so_app || [], dup = det.duplicadas_app || [];   // v1.13: duplicadas_app
    if (!Number(r.api_liquidada_app_aberta) && !Number(r.divergencia_valor) && !Number(r.so_api) && !Number(r.so_app) && !Number(r.duplicadas_app)) continue;
    assin.push([r.empresa, r.api_liquidada_app_aberta, r.divergencia_valor, r.so_api, r.so_app, r.duplicadas_app,
      liq.map((x) => x.titulo), div.map((x) => [x.titulo, x.restante_api]), sapi.map((x) => x.titulo), sapp.map((x) => x.titulo), dup.map((x) => x.titulo)]);
    html += `<h3 style="margin:18px 0 2px;">${esc(r.empresa)}</h3>` +
      tabelaHtml("🟣 Boletos REPETIDOS no app (mesmo cliente, vencimento e valor — o cliente fica retido do envio automático)",
        ["Boletos", "Cliente", "Vencimento", "Valor", "Cópias"],
        dup.map((x) => [x.titulo, x.cliente, fmtData(x.vencimento), fmtBRL(x.valor), x.copias]), dup.length) +
      tabelaHtml("🔴 Liquidado no banco × aberto no app (risco de cobrar quem já pagou)",
        ["Título", "Cliente", "Vencimento", "Valor"],
        liq.map((x) => [x.titulo, x.cliente, fmtData(x.vencimento), fmtBRL(x.valor)]), Number(r.api_liquidada_app_aberta) || 0) +
      tabelaHtml("🟠 Divergência de valor (valor no app × restante na API)",
        ["Título", "Cliente", "Vencimento", "Valor no app", "Restante na API"],
        div.map((x) => [x.titulo, x.cliente, fmtData(x.vencimento), fmtBRL(x.valor_app), fmtBRL(x.restante_api)]), Number(r.divergencia_valor) || 0) +
      tabelaHtml("🟡 Só na API (aberto no Questor, não entrou no app)",
        ["Título", "Cliente", "Vencimento", "Valor"],
        sapi.map((x) => [x.titulo, x.cliente, fmtData(x.vencimento), fmtBRL(x.valor)]), Number(r.so_api) || 0) +
      tabelaHtml("🔵 Só no app (aberto no app, a API não conhece — fora da janela de " + JANELA_VENC_DIAS + " dias ou sem boleto no Questor Negócio)",
        ["Título", "Cliente", "Vencimento", "Valor"],
        sapp.map((x) => [x.titulo, x.cliente, fmtData(x.vencimento), fmtBRL(x.valor)]), Number(r.so_app) || 0);
  }
  return { html, assinatura: JSON.stringify(assin) };
}
async function hashTexto(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── API do Questor Negócio ──
type QN = { base: string; token: string };
async function qnEntrar(): Promise<QN> {
  const chave = await segredo("questor_api_key");
  if (!chave) throw new Error("a chave 'questor_api_key' não está no cofre do Supabase (Dashboard → Integrations → Vault) — cadastre-a e tente de novo");
  const base = (await segredo("questor_api_url")) || QN_URL_PADRAO;
  const r = await fetch(`${base}/api/v1/Autenticacao/Autenticar`, {
    signal: AbortSignal.timeout(20000), headers: { "x-api-key": chave },
  });
  const j = await r.json().catch(() => null) as { Sucesso?: boolean; Dados?: string } | null;
  if (!r.ok || !j || j.Sucesso !== true || typeof j.Dados !== "string") {
    throw new Error(`autenticação na API do Questor falhou (HTTP ${r.status}) — confira a chave no cofre`);
  }
  return { base, token: j.Dados };
}
async function qnGet(qn: QN, caminho: string): Promise<Record<string, unknown>> {
  const r = await fetch(`${qn.base}${caminho}`, {
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${qn.token}` },
  });
  const j = await r.json().catch(() => null) as Record<string, unknown> | null;
  if (!r.ok || !j) throw new Error(`API do Questor: ${caminho.split("?")[0]} respondeu HTTP ${r.status}`);
  return j;
}
// percorre as páginas de uma consulta GET (PaginaAtual/TotalPaginas) e junta a lista indicada
async function qnPaginas(qn: QN, caminho: string, extrair: (d: Record<string, unknown>) => unknown[]): Promise<unknown[]> {
  const tudo: unknown[] = [];
  for (let pag = 1; pag <= PAGINAS_TETO; pag++) {
    const j = await qnGet(qn, `${caminho}&Pagina=${pag}&QuantidadePagina=${PAGINA_MAX}`);
    const dados = (j.Dados ?? {}) as Record<string, unknown>;
    const itens = extrair((dados && typeof dados === "object") ? dados : {}) || [];
    tudo.push(...itens);
    const total = Number(j.TotalPaginas) || 1;
    if (pag >= total || itens.length === 0) break;
  }
  return tudo;
}

const soData = (d: Date) => d.toISOString().slice(0, 10);
const chaveNum = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+(?=.)/, "");
// v1.2: o app guarda o nosso número Sicredi completo (AA+NNNNNN+DV, ex.: 262201897) e a API
// devolve só o núcleo (ex.: 220189) — gera as duas formas para o casamento acertar dos dois lados.
function nucleos(v: unknown): string[] {
  const out: string[] = [];
  const bruto = String(v ?? "");
  for (const parte of [bruto, bruto.split("-")[0]]) {   // "262108269-S1" também casa pelo trecho antes do hífen
    const k = chaveNum(parte); if (k && !out.includes(k)) out.push(k);
    const d = parte.replace(/[^0-9]/g, "");
    if (d.length === 9) { const n = d.slice(2, 8); if (!out.includes(n)) out.push(n); }
  }
  return out;
}

// ── v1.12: casamento título da API × parcela do app SEM TROCAR DE CLIENTE ──
// Título sem espécie só tem o número do documento ("2", "4", "5"…), e esse número se REPETE entre clientes. Antes o mapa guardava UMA parcela
// por chave, então todo título da API com o mesmo número caía nela (08/12/2026: 10 clientes comparados com a mesma parcela de R$ 370 → "divergência"
// falsa, cliente dono da parcela retido, título dos outros nunca importado e, na sincronização, baixa na parcela errada).
// Regra: chave FORTE (nosso número do banco, 6+ dígitos) casa como sempre; chave FRACA (documento curto) só casa no MESMO cliente
// (CPF/CNPJ iguais; sem documento de um lado, nome igual/início do nome) e se a parcela ainda não estiver ligada a OUTRO título da API.
const chaveDoc = (v: unknown) => String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
const nomeNorm = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const chaveForte = (k: string) => /^\d{6,}$/.test(k);
type Casavel = { id?: unknown; nosso_numero?: unknown; documento?: unknown; questor_id?: unknown };
type DadosCliente = { doc: string; nome: string };
function indexarParcela<T extends Casavel>(idx: Map<string, T[]>, p: T) {
  for (const k of [...nucleos(p.nosso_numero), ...nucleos(p.documento)]) {
    if (!k) continue;
    const l = idx.get(k) || [];
    if (!l.includes(p)) { l.push(p); idx.set(k, l); }
  }
}
function mesmoCliente(a: DadosCliente, b: DadosCliente): boolean {
  if (a.doc && b.doc) return a.doc === b.doc;
  const na = nomeNorm(a.nome), nb = nomeNorm(b.nome);   // sem documento de um dos lados: nome igual ou um começando pelo outro (a remessa corta em 30)
  return na.length >= 8 && nb.length >= 8 && (na.startsWith(nb) || nb.startsWith(na));
}
function acharParcela<T extends Casavel>(idx: Map<string, T[]>, chaves: string[], qid: string | null,
  titulo: DadosCliente, clienteDe: (p: T) => DadosCliente): T | null {
  for (const k of chaves) {
    for (const p of idx.get(k) || []) {
      if (chaveForte(k)) return p;                                          // nosso número do banco: como sempre
      if (!mesmoCliente(titulo, clienteDe(p))) continue;                    // número curto: só no MESMO cliente
      if (qid && p.questor_id && String(p.questor_id) !== qid) continue;    // ...e só se a parcela não é de OUTRO título da API
      return p;
    }
  }
  return null;
}

// ── v1.13: casamento por CLIENTE + VENCIMENTO + VALOR, validação do vínculo por id, freio e pausa ──
// O título da API de um boleto que veio da remessa/confronto ("D5146", "U16594") só traz o número do documento ("7"): nenhuma chave casava e o título
// era CRIADO de novo (08/12/2026: 71 cópias, R$ 82.530,85). Antes de criar, procura-se a parcela aberta, sem vínculo, do MESMO cliente com o mesmo
// vencimento e valor — é o mesmo boleto. Parcelas idênticas entre si são intercambiáveis (cada título consome uma).
const centavos = (v: unknown) => Math.round((Number(v) || 0) * 100);
const chaveVV = (venc: string, valor: unknown) => `${venc}|${centavos(valor)}`;
type ParcelaVV = Casavel & { status?: unknown; data_vencimento?: unknown; valor_original?: unknown };
function indexarPorValor<T extends ParcelaVV>(parcelas: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const p of parcelas) {
    if (p.status !== "aberta" || p.questor_id) continue;
    const k = chaveVV(String(p.data_vencimento ?? "").slice(0, 10), p.valor_original);
    const l = m.get(k) || []; l.push(p); m.set(k, l);
  }
  return m;
}
function acharPorValor<T extends ParcelaVV>(idxVV: Map<string, T[]>, venc: string, valor: unknown, titulo: DadosCliente,
  clienteDe: (p: T) => DadosCliente, usadas: Set<string>): T | null {
  for (const p of idxVV.get(chaveVV(venc, valor)) || []) {
    if (p.questor_id || p.status !== "aberta" || usadas.has(String(p.id))) continue;
    if (!mesmoCliente(titulo, clienteDe(p))) continue;
    return p;
  }
  return null;
}
// vínculo por id ERRADO só quando os DOIS lados têm documento e eles diferem (sem documento, mantém — não há como provar)
const vinculoErrado = (titulo: DadosCliente, dono: DadosCliente) => !!titulo.doc && !!dono.doc && titulo.doc !== dono.doc;
const anomaliaQueda = (atual: number, base: number) => base >= QUEDA_API_MIN_BASE && atual < base * (1 - QUEDA_API_MAX);
// maior nº de títulos da API por empresa nas últimas 12 rodadas (rodadas anômalas não entram) — a lista não cai 10% de uma hora para outra
async function baseApiAnterior(tenantId: string): Promise<Map<string, number>> {
  const base = new Map<string, number>();
  try {
    const ex = await restServico(`cob_automacao_execucoes?select=resumo&tenant_id=eq.${tenantId}&etapa=eq.questor_api&status=neq.erro&order=iniciado_em.desc&limit=12`) as Record<string, unknown>[];
    for (const e of ex) {
      const rz = (e.resumo ?? {}) as Record<string, unknown>;
      for (const r of (((rz.conferencia ?? rz.por_empresa) as Record<string, unknown>[]) || [])) {
        const n = Number(r.api_titulos ?? r.titulos);
        if (!r.empresa || !Number.isFinite(n) || r.api_anomalia || r.anomalia_api) continue;
        base.set(String(r.empresa), Math.max(base.get(String(r.empresa)) || 0, n));
      }
    }
  } catch (e) { console.warn("base de títulos anterior indisponível:", String(e)); }
  return base;
}
// pausa o disparo automático (interruptor G0) com motivo/hora/autor gravados; não sobrescreve uma pausa que já tem motivo
async function pausarEnvio(tenantId: string, motivo: string): Promise<void> {
  try {
    const cfg = await restServico(`cob_automacao_config?select=disparo_auto_ativo,disparo_pausa_motivo&tenant_id=eq.${tenantId}&limit=1`) as Record<string, unknown>[];
    if (cfg[0]?.disparo_auto_ativo === false && cfg[0]?.disparo_pausa_motivo) return;
    await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${tenantId}`,
      { disparo_auto_ativo: false, disparo_pausa_motivo: motivo.slice(0, 500), disparo_pausa_em: new Date().toISOString(), disparo_pausa_por: "sistema" });
  } catch (e) { console.warn("pausa automática do envio falhou:", String(e)); }
}

// ── comparação de uma empresa (modo paralelo) ──
async function compararEmpresa(qn: QN, tenantId: string, emp: { id: string; apelido: string; questor_cnpj: string }) {
  const hoje = new Date();
  const vIni = soData(new Date(hoje.getTime() - JANELA_VENC_DIAS * 86400000));
  const vFim = soData(new Date(hoje.getTime() + JANELA_VENC_FUTURO * 86400000));
  const bIni = soData(new Date(hoje.getTime() - JANELA_BAIXAS_DIAS * 86400000));
  const cnpjQ = encodeURIComponent(String(emp.questor_cnpj).replace(/\D/g, "") || emp.questor_cnpj);

  // 1) títulos da API na janela de vencimento
  const titulos = await qnPaginas(qn,
    `/api/v1/ContaReceber/ConsultarContasReceber?EstabelecimentosInscricaoFederal=${cnpjQ}&DataVencimentoInicial=${vIni}&DataVencimentoFinal=${vFim}`,
    (d) => (d.ContaReceber as unknown[]) || []) as Record<string, unknown>[];

  // 2) baixas da API nos últimos dias
  const baixas = await qnPaginas(qn,
    `/api/v1/ContaReceber/ConsultarBaixaContasReceber?EstabelecimentosInscricaoFederal=${cnpjQ}&DataLancamentoInicial=${bIni}&DataLancamentoFinal=${soData(hoje)}`,
    (d) => (d.BaixaContasReceber as unknown[]) || []) as Record<string, unknown>[];

  // 3) parcelas do app desta empresa (sem as canceladas) — v1.6: traz a razão social do cliente
  const parcelas = await restServicoTudo(
    `cob_parcelas?select=id,cliente_id,nosso_numero,documento,status,valor_original,data_vencimento,questor_id,cob_clientes(razao_social,cnpj)` +
    `&tenant_id=eq.${tenantId}&empresa_id=eq.${emp.id}&status=neq.cancelada`) as Record<string, unknown>[];   // v1.3: paginado · v1.12: questor_id e CNPJ do cliente
  const porQid = new Map<string, Record<string, unknown>>();   // v1.12: o id do título na API (já adotado pela parcela) vence qualquer chave
  const idx = new Map<string, Record<string, unknown>[]>();    // v1.12: TODAS as parcelas de cada chave (não só a primeira)
  for (const p of parcelas) {
    if (p.questor_id) porQid.set(String(p.questor_id), p);
    indexarParcela(idx, p);   // v1.2
  }
  const clienteDaParcela = (p: Record<string, unknown>): DadosCliente => {
    const c = (p.cob_clientes ?? {}) as Record<string, unknown>;
    return { doc: chaveDoc(c.cnpj), nome: String(c.razao_social ?? "") };
  };
  const idxVV = indexarPorValor(parcelas as ParcelaVV[]) as unknown as Map<string, Record<string, unknown>[]>;   // v1.13: cliente+vencimento+valor
  const appAbertas = parcelas.filter((p) => p.status === "aberta").length;

  // 4) pagamentos do app no mesmo período das baixas
  const pags = await restServicoTudo(
    `cob_pagamentos?select=id&tenant_id=eq.${tenantId}&empresa_id=eq.${emp.id}` +
    `&data_recebimento=gte.${bIni}&estornado_em=is.null`) as unknown[];   // v1.3: paginado

  // 5) cruzamento — v1.6: além dos contadores, guarda a lista título a título do que
  //    NÃO FECHA (até 60 itens por categoria) para o relatório detalhado por e-mail
  const DET_MAX = 60;
  const det = {
    liquidada_app_aberta: [] as Record<string, unknown>[], divergencia_valor: [] as Record<string, unknown>[],
    so_api: [] as Record<string, unknown>[], so_app: [] as Record<string, unknown>[],
    duplicadas_app: [] as Record<string, unknown>[],   // v1.13
  };
  const anota = (lista: Record<string, unknown>[], item: Record<string, unknown>) => { if (lista.length < DET_MAX) lista.push(item); };
  let apiAbertos = 0, soApi = 0, liquidadaAppAberta = 0, divergenciaValor = 0, casados = 0, vinculosErrados = 0;
  const casadasIds = new Set<string>();   // v1.2: para contar o "só no app"
  const bloquear = new Set<string>();     // v1.7: clientes que não fecham (retidos do disparo automático)
  for (const t of titulos) {
    const restante = Number(t.ValorRestante) || 0;
    const situacao = Number(t.SituacaoBoleto);
    const pes = (t.Pessoa ?? {}) as Record<string, unknown>;
    const rotulo = String(t.NossoNumeroRetorno || t.NossoNumeroGeracao || t.DocumentoFiscal || t.Id || "?");
    const venc = String(t.DataVencimento || "").slice(0, 10);
    const chaves = [...nucleos(t.NossoNumeroRetorno), ...nucleos(t.NossoNumeroGeracao),
      chaveNum(t.DocumentoFiscal), "U" + chaveNum(t.DocumentoFiscal)].filter(Boolean);   // v1.2
    const qidT = String(t.Id ?? "") || null;
    const dadosT: DadosCliente = { doc: chaveDoc(pes.InscricaoFederal), nome: String(pes.RazaoSocial || "") };
    let porId = (qidT && porQid.get(qidT)) || null;
    if (porId && vinculoErrado(dadosT, clienteDaParcela(porId))) { vinculosErrados++; porId = null; }   // v1.13: o id foi adotado por parcela de OUTRO cliente
    const par = porId ||
      acharParcela(idx, chaves, qidT, dadosT, clienteDaParcela) ||   // v1.12
      // v1.13: mesmo cliente + vencimento + valor. Título já LIQUIDADO no Questor com boleto idêntico ainda aberto no app também casa AQUI (só na conferência):
      // vira "liquidado × aberto" e retém o cliente — a sincronização não baixa por valor (só por id/nosso número), para não baixar boleto errado.
      acharPorValor(idxVV, venc, t.Valor, dadosT, clienteDaParcela, casadasIds);
    if (restante > 0.004) apiAbertos++;
    if (par) {
      casados++;
      casadasIds.add(String(par.id));   // v1.2
      const aberta = par.status === "aberta";
      if (aberta && (restante <= 0.004 || situacao === 5 || situacao === 6)) {
        liquidadaAppAberta++;
        if (par.cliente_id) bloquear.add(String(par.cliente_id));   // v1.7
        anota(det.liquidada_app_aberta, { titulo: rotulo, cliente: String(pes.RazaoSocial || ""), vencimento: venc, valor: Number(t.Valor) || 0 });
      } else if (aberta && restante > 0.004 && Math.abs(restante - (Number(par.valor_original) || 0)) > 0.01) {
        divergenciaValor++;
        if (par.cliente_id) bloquear.add(String(par.cliente_id));   // v1.7
        anota(det.divergencia_valor, { titulo: rotulo, cliente: String(pes.RazaoSocial || ""), vencimento: venc,
          valor_app: Number(par.valor_original) || 0, restante_api: restante });
      }
    } else if (restante > 0.004) {
      soApi++;
      anota(det.so_api, { titulo: rotulo, cliente: String(pes.RazaoSocial || ""), vencimento: venc, valor: Number(t.Valor) || 0 });
    }
  }
  // v1.6: "só no app" agora também lista os títulos e soma o valor (é o que mais pesa no saldo)
  const soAppLista = parcelas.filter((p) => p.status === "aberta" && !casadasIds.has(String(p.id)));
  let soAppValor = 0;
  for (const p of soAppLista) {
    soAppValor += Number(p.valor_original) || 0;
    anota(det.so_app, { titulo: String(p.nosso_numero || p.documento || p.id),
      cliente: String((p.cob_clientes as Record<string, unknown> | null)?.razao_social || ""),
      vencimento: String(p.data_vencimento || ""), valor: Number(p.valor_original) || 0 });
  }

  // v1.13: boletos abertos REPETIDOS no app (mesmo cliente, vencimento e valor) — o cliente é retido e o quadro vai no relatório
  const grupos = new Map<string, Record<string, unknown>[]>();
  for (const p of parcelas) {
    if (p.status !== "aberta") continue;
    const k = `${p.cliente_id}|${chaveVV(String(p.data_vencimento ?? "").slice(0, 10), p.valor_original)}`;
    const l = grupos.get(k) || []; l.push(p); grupos.set(k, l);
  }
  let duplicadasApp = 0;
  for (const l of grupos.values()) {
    if (l.length < 2) continue;
    duplicadasApp += l.length - 1;
    if (l[0].cliente_id) bloquear.add(String(l[0].cliente_id));
    anota(det.duplicadas_app, { titulo: l.map((x) => String(x.nosso_numero || x.documento || x.id)).join(" + "),
      cliente: String((l[0].cob_clientes as Record<string, unknown> | null)?.razao_social || ""),
      vencimento: String(l[0].data_vencimento || ""), valor: Number(l[0].valor_original) || 0, copias: l.length });
  }

  return {
    empresa: emp.apelido, questor_cnpj: emp.questor_cnpj,
    janela: { vencimento: [vIni, vFim], baixas: [bIni, soData(hoje)] },
    api_titulos: titulos.length, api_abertos: apiAbertos, app_abertas: appAbertas, casados,
    so_api: soApi, so_app: soAppLista.length,   // v1.2: abertas no app que a API não conhece (fora da janela ou numeração antiga)
    so_app_valor: Math.round(soAppValor * 100) / 100,
    duplicadas_app: duplicadasApp, vinculos_errados: vinculosErrados,   // v1.13
    api_liquidada_app_aberta: liquidadaAppAberta, divergencia_valor: divergenciaValor,
    baixas_api: baixas.length, pagamentos_app: (pags || []).length,
    detalhes: det,   // v1.6: itens do que não fecha (até 60 por categoria)
    bloquear_clientes: [...bloquear],   // v1.7: ids dos clientes com título que não fecha (sem limite de 60)
  };
}

// ── sincronização de uma empresa (FONTE ÚNICA, v2.23.0) ──
// v1.13: opts.baseTitulos = maior nº de títulos da API nas últimas rodadas (detecta lista vazia/parcial); opts.liberarCriacao = o diretor conferiu e liberou o lote.
async function sincronizarEmpresa(qn: QN, tenantId: string, emp: { id: string; apelido: string; questor_cnpj: string },
  opts: { baseTitulos?: number; liberarCriacao?: boolean } = {}) {
  const hoje = new Date(), hojeISO = soData(hoje);
  const vIni = soData(new Date(hoje.getTime() - JANELA_VENC_DIAS * 86400000));
  const vFim = soData(new Date(hoje.getTime() + JANELA_VENC_FUTURO * 86400000));
  const cnpjQ = encodeURIComponent(String(emp.questor_cnpj).replace(/\D/g, "") || emp.questor_cnpj);

  const titulos = await qnPaginas(qn,
    `/api/v1/ContaReceber/ConsultarContasReceber?EstabelecimentosInscricaoFederal=${cnpjQ}&DataVencimentoInicial=${vIni}&DataVencimentoFinal=${vFim}`,
    (d) => (d.ContaReceber as unknown[]) || []) as Record<string, unknown>[];

  // v1.13: lista da API vazia ou parcial (mais de 10% abaixo das últimas rodadas) → NÃO grava nada nesta empresa; o aviso sai pela conferência
  if (anomaliaQueda(titulos.length, opts.baseTitulos || 0)) {
    return { empresa: emp.apelido, titulos: titulos.length, anomalia_api: true, base_titulos: opts.baseTitulos || 0, adotadas: 0, titulos_novos: 0,
      clientes_novos: 0, baixas_aplicadas: 0, baixas_puladas_estorno: 0, sem_cliente: 0, nomes_completados: 0, desvinculadas: 0,
      freio_criacao: null as Record<string, unknown> | null, erros: [] as string[] };
  }

  const parcelas = await restServicoTudo(
    `cob_parcelas?select=id,cliente_id,status,valor_original,data_vencimento,nosso_numero,documento,questor_id` +
    `&tenant_id=eq.${tenantId}&empresa_id=eq.${emp.id}&status=neq.cancelada`) as Record<string, unknown>[];   // v1.3: paginado · v1.13: data_vencimento
  const porQid = new Map<string, Record<string, unknown>>();
  const idx = new Map<string, Record<string, unknown>[]>();   // v1.12: todas as parcelas de cada chave (antes só a primeira)
  const nossosUsados = new Set<string>();                      // v1.12: nosso número já ocupado (índice único por empresa)
  for (const p of parcelas) {
    if (p.questor_id) porQid.set(String(p.questor_id), p);
    indexarParcela(idx, p);   // v1.2
    nossosUsados.add(String(p.nosso_numero ?? ""));
  }
  const idxVV = indexarPorValor(parcelas as ParcelaVV[]) as unknown as Map<string, Record<string, unknown>[]>;   // v1.13: aberta, sem vínculo, por vencimento+valor
  const estornadas = new Set(((await restServicoTudo(
    `cob_pagamentos?select=parcela_id&tenant_id=eq.${tenantId}&empresa_id=eq.${emp.id}&estornado_em=not.is.null`)) as Record<string, unknown>[])
    .map((x) => String(x.parcela_id)));   // v1.3: paginado
  const clientes = await restServicoTudo(`cob_clientes?select=id,cnpj,razao_social&tenant_id=eq.${tenantId}&order=criado_em.asc,id.asc`) as Record<string, unknown>[];   // v1.3: paginado · v1.8: o mais antigo (o que tem contatos) vence se houver dois
  const porCnpj = new Map<string, string>();
  // v1.8: chave do documento SEM zeros à esquerda — cadastros antigos (CSV/Excel) guardam "959061932" e a API devolve "00959061932";
  // comparar a string inteira criava um cliente duplicado (sem contatos) para cada um deles (49 casos até 03/12/2026)
  // (v1.12: `chaveDoc` passou a ser global, a mesma regra)
  const dadosCliente = new Map<string, DadosCliente>();   // v1.12: cliente_id → documento e nome (para o casamento por número curto)
  for (const c of clientes) {
    const d = chaveDoc(c.cnpj); if (d && !porCnpj.has(d)) porCnpj.set(d, String(c.id));
    dadosCliente.set(String(c.id), { doc: d, nome: String(c.razao_social ?? "") });
  }
  const clienteDaParcela = (p: Record<string, unknown>): DadosCliente => dadosCliente.get(String(p.cliente_id)) ?? { doc: "", nome: "" };
  // v1.9: clientes com o nome cortado em 30 caracteres (a remessa trunca) — id → nome atual
  const nomesCortados = new Map<string, string>();
  for (const c of clientes) { const n = String(c.razao_social ?? ""); if (n.length === 30) nomesCortados.set(String(c.id), n); }

  let adotadas = 0, novas = 0, clientesNovos = 0, baixas = 0, puladasEstorno = 0, semCliente = 0, nomesCompletados = 0, desvinculadas = 0;
  const erros: string[] = [];

  // baixa: parcela aberta que a API dá como liquidada
  const baixar = async (par: Record<string, unknown>, t: Record<string, unknown>, qid: string | null, situacao: number) => {
    if (estornadas.has(String(par.id))) { puladasEstorno++; return; }   // v2.18: estornada não baixa de novo
    await restServicoEscrever("POST", "cob_pagamentos?select=id",
      { tenant_id: tenantId, parcela_id: par.id, forma: "boleto",
        valor_recebido: Number(t.Valor) || Number(par.valor_original) || 0,
        data_recebimento: hojeISO, juros: 0, multa: 0 });
    await restServicoEscrever("PATCH", `cob_parcelas?id=eq.${par.id}&tenant_id=eq.${tenantId}&status=eq.aberta`, { status: "paga" });
    await restServicoEscrever("POST", "cob_eventos?select=id",
      { tenant_id: tenantId, cliente_id: par.cliente_id, parcela_id: par.id, tipo: "baixa_questor_api",
        detalhe: { questor_id: qid, situacao_boleto: situacao, valor: Number(t.Valor) || 0 } }).catch(() => {});
    par.status = "paga"; baixas++;
  };
  // criação de um título que o app realmente não tem (só roda depois do freio)
  const criar = async (t: Record<string, unknown>, qid: string | null): Promise<Record<string, unknown> | null> => {
    const pes = (t.Pessoa ?? {}) as Record<string, unknown>;
    const insc = chaveDoc(pes.InscricaoFederal);
    let clienteId = insc ? porCnpj.get(insc) : undefined;
    if (!clienteId && insc) {
      const ins = await restServicoEscrever("POST", "cob_clientes?select=id",
        { tenant_id: tenantId, razao_social: String(pes.RazaoSocial || pes.NomeFantasia || "(sem nome)"), cnpj: String(pes.InscricaoFederal) }) as Record<string, unknown>[];
      clienteId = String(ins[0]?.id || ""); if (clienteId) { porCnpj.set(insc, clienteId); clientesNovos++; }
    }
    if (!clienteId) { semCliente++; return null; }
    let nosso = String(t.NossoNumeroRetorno || t.NossoNumeroGeracao || "") ||
      String([t.Especie, t.DocumentoFiscal].filter((x) => x != null && x !== "").join("")) || (qid ? "QN" + qid : "");
    const doc = String([t.Especie, t.DocumentoFiscal].filter((x) => x != null && x !== "").join("")) || nosso;
    // v1.12: o nosso número é único por empresa; título de OUTRO cliente com o mesmo número curto ("2", "4"…) ganha "QN<id da API>"
    if (qid && nossosUsados.has(nosso)) nosso = "QN" + qid;
    const venc = String(t.DataVencimento || "").slice(0, 10);
    if (!nosso || !/^\d{4}-\d{2}-\d{2}/.test(venc)) { erros.push(`título ${qid || doc}: sem número ou vencimento`); return null; }
    const corpo = { tenant_id: tenantId, empresa_id: emp.id, cliente_id: clienteId, questor_id: qid,
      nosso_numero: nosso, documento: doc, valor_original: Number(t.Valor) || 0,
      data_vencimento: venc, status: "aberta", origem: "questor_api" };
    let ins: Record<string, unknown>[];
    try { ins = await restServicoEscrever("POST", "cob_parcelas?select=id,cliente_id,status", corpo) as Record<string, unknown>[]; }
    catch (e) {   // nosso número ocupado por parcela cancelada (fora da lista): tenta uma vez com "QN<id>"
      if (!qid || nosso === "QN" + qid || !/23505|duplicate/i.test(String((e as Error)?.message || e))) throw e;
      nosso = "QN" + qid;
      ins = await restServicoEscrever("POST", "cob_parcelas?select=id,cliente_id,status", { ...corpo, nosso_numero: nosso }) as Record<string, unknown>[];
    }
    const par = ins[0] || null;
    if (par) {
      novas++; if (qid) porQid.set(qid, par); nossosUsados.add(nosso);
      Object.assign(par, { nosso_numero: nosso, documento: doc, questor_id: qid, valor_original: corpo.valor_original });
      indexarParcela(idx, par);   // o MESMO objeto: a baixa (par.status) enxerga a parcela recém-criada
      dadosCliente.set(String(clienteId), dadosCliente.get(String(clienteId)) ?? { doc: insc, nome: String(pes.RazaoSocial || pes.NomeFantasia || "") });
    }
    return par;
  };

  const fila: Record<string, unknown>[] = [];   // v1.13: títulos que NENHUMA regra casou — só viram parcela depois do freio
  for (const t of titulos) {
    try {
      const restante = Number(t.ValorRestante) || 0;
      const situacao = Number(t.SituacaoBoleto);
      const liquidada = restante <= 0.004 || situacao === 5 || situacao === 6;
      const qid = String(t.Id ?? "") || null;
      // v1.9: completa o nome cortado em 30 caracteres com o nome inteiro da API (só se for o início dele)
      const pesNome = (t.Pessoa ?? {}) as Record<string, unknown>;
      const docNome = chaveDoc(pesNome.InscricaoFederal);
      const cidNome = docNome ? porCnpj.get(docNome) : undefined;
      if (cidNome && nomesCortados.has(cidNome)) {
        const atual = nomesCortados.get(cidNome)!, cheio = String(pesNome.RazaoSocial || "").trim();
        nomesCortados.delete(cidNome);
        if (cheio.length > atual.length && cheio.toUpperCase().startsWith(atual.toUpperCase())) {
          await restServicoEscrever("PATCH", `cob_clientes?id=eq.${cidNome}&tenant_id=eq.${tenantId}&razao_social=eq.${encodeURIComponent(atual)}`, { razao_social: cheio });
          nomesCompletados++;
        }
      }
      const chaves = [...nucleos(t.NossoNumeroRetorno), ...nucleos(t.NossoNumeroGeracao),
        chaveNum(t.DocumentoFiscal), "U" + chaveNum(t.DocumentoFiscal)].filter(Boolean);   // v1.2
      const dadosT: DadosCliente = { doc: docNome, nome: String(pesNome.RazaoSocial || "") };
      const venc = String(t.DataVencimento || "").slice(0, 10);
      // v1.12: id da API > nosso número do banco > número curto SÓ no mesmo cliente (ver acharParcela)
      let par: Record<string, unknown> | null = (qid && porQid.get(qid)) || null;
      if (par && qid && vinculoErrado(dadosT, clienteDaParcela(par))) {
        // v1.13: o id da API foi adotado por parcela de OUTRO cliente (v1.11 e anteriores trocavam de cliente) — desfaz o vínculo errado
        await restServicoEscrever("PATCH", `cob_parcelas?id=eq.${par.id}&tenant_id=eq.${tenantId}`, { questor_id: null });
        porQid.delete(qid); par.questor_id = null; desvinculadas++;
        if (par.status === "aberta") {   // volta a ser candidata por cliente+vencimento+valor
          const k = chaveVV(String(par.data_vencimento ?? "").slice(0, 10), par.valor_original);
          const l = idxVV.get(k) || []; l.push(par); idxVV.set(k, l);
        }
        par = null;
      }
      par = par || acharParcela(idx, chaves, qid, dadosT, clienteDaParcela) ||
        // v1.13: mesmo cliente + vencimento + valor, parcela aberta ainda sem vínculo = o MESMO boleto (antes era criada uma cópia)
        (restante > 0.004 ? acharPorValor(idxVV, venc, t.Valor, dadosT, clienteDaParcela, new Set()) : null);

      if (par) {
        if (qid && !par.questor_id) {   // adota o id da API no título que veio do CSV/remessa
          await restServicoEscrever("PATCH", `cob_parcelas?id=eq.${par.id}&tenant_id=eq.${tenantId}`, { questor_id: qid });
          par.questor_id = qid; porQid.set(qid, par); adotadas++;
        }
      } else if (restante > 0.004) {    // título em aberto que o app ainda não tem — v1.13: criação ADIADA até passar pelo freio
        fila.push(t); continue;
      }
      if (par && par.status === "aberta" && liquidada) await baixar(par, t, qid, situacao);
    } catch (e) { if (erros.length < 8) erros.push(String((e as Error)?.message || e).slice(0, 160)); }
  }

  // v1.13: FREIO — lote grande de títulos "novos" é sinal de casamento falhando (08/12: 84 de uma vez, 71 eram cópias). Não cria, pausa o envio e avisa.
  let freio: Record<string, unknown> | null = null;
  if (fila.length > LIMITE_CRIACAO && !opts.liberarCriacao) {
    freio = {
      titulos_novos: fila.length,
      valor: Math.round(fila.reduce((s, t) => s + (Number(t.Valor) || 0), 0) * 100) / 100,
      exemplos: fila.slice(0, 10).map((t) => ({ id: String(t.Id ?? ""), cliente: String(((t.Pessoa ?? {}) as Record<string, unknown>).RazaoSocial || ""),
        documento: String([t.Especie, t.DocumentoFiscal].filter((x) => x != null && x !== "").join("")), vencimento: String(t.DataVencimento || "").slice(0, 10), valor: Number(t.Valor) || 0 })),
    };
  } else {
    for (const t of fila) {
      try {
        const qid = String(t.Id ?? "") || null;
        const par = await criar(t, qid);
        const restante = Number(t.ValorRestante) || 0, situacao = Number(t.SituacaoBoleto);
        if (par && par.status === "aberta" && (restante <= 0.004 || situacao === 5 || situacao === 6)) await baixar(par, t, qid, situacao);
      } catch (e) { if (erros.length < 8) erros.push(String((e as Error)?.message || e).slice(0, 160)); }
    }
  }
  return { empresa: emp.apelido, titulos: titulos.length, anomalia_api: false, base_titulos: opts.baseTitulos || 0, adotadas, titulos_novos: novas,
    clientes_novos: clientesNovos, baixas_aplicadas: baixas, baixas_puladas_estorno: puladasEstorno, sem_cliente: semCliente,
    nomes_completados: nomesCompletados, desvinculadas, freio_criacao: freio, erros };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return resposta({ ok: false, erro: "método não permitido" }, 405);
  const iniciadoEm = new Date().toISOString();
  let tenantId = "", emailUsuario = "";
  try {
    // 1) quem chama: um usuário logado com vínculo no tenant, OU a agenda do banco
    //    (v1.4: header x-cron-token = segredo 'questor_cron_token'; v1.6: a agenda captura,
    //    alerta e sincroniza — e a sincronização só grava com o modo 'fonte' do diretor)
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return resposta({ ok: false, erro: "sem token" }, 401);
    const p = await req.json().catch(() => ({}));
    const acao = String(p.acao || "");
    tenantId = String(p.tenant_id || "");
    if (!/^[0-9a-f-]{36}$/.test(tenantId)) return resposta({ ok: false, erro: "tenant inválido" }, 400);

    const cronToken = req.headers.get("x-cron-token") || "";
    let perfil = "";
    if (cronToken) {   // v1.4: chamada da agenda do banco
      const esperado = await segredo("questor_cron_token");
      if (!esperado || cronToken !== esperado) return resposta({ ok: false, erro: "token da agenda inválido" }, 401);
      // v1.6: a agenda também pode sincronizar (pedido do usuário em 01/12) — mas a gravação
      // continua atrás do interruptor: com o modo 'paralelo', a ação sincronizar só confere.
      if (acao !== "capturar" && acao !== "alertar" && acao !== "sincronizar") {
        return resposta({ ok: false, erro: "a agenda só executa capturar, alertar e sincronizar" }, 403);
      }
      emailUsuario = "agenda";
    } else {
      const u = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON, Authorization: `Bearer ${token}` } });
      if (!u.ok) return resposta({ ok: false, erro: "usuário não autenticado" }, 401);
      const usuario = await u.json();
      emailUsuario = String(usuario?.email || "").trim().toLowerCase();
      const vinc = await restUsuario(token,
        `cob_usuarios_tenants?select=perfil&tenant_id=eq.${tenantId}&usuario_id=eq.${usuario.id}&ativo=eq.true&limit=1`);
      if (!Array.isArray(vinc) || !vinc.length) return resposta({ ok: false, erro: "sem acesso a este tenant" }, 403);
      perfil = String((vinc[0] as Record<string, unknown>).perfil || "");
    }

    if (acao === "alertar") {   // v1.5: alerta diário — lê a última captura e avisa se houver risco (não consulta o Questor)
      const ult = await restServico(`cob_automacao_execucoes?select=iniciado_em,status,resumo&tenant_id=eq.${tenantId}&etapa=eq.questor_api&order=iniciado_em.desc&limit=1`) as Record<string, unknown>[];
      const ex = ult[0];
      if (!ex) return resposta({ ok: true, aviso: "sem capturas registradas" });
      const rz = (ex.resumo ?? {}) as Record<string, unknown>;
      const pe = ((rz.conferencia ?? rz.por_empresa) as Record<string, unknown>[]) || [];   // v1.6: a execução horária guarda a conferência à parte
      const comRisco = pe.filter((r) => Number(r.api_liquidada_app_aberta) > 0 || Number(r.divergencia_valor) > 0);
      if (String(ex.status) !== "erro" && !comRisco.length) return resposta({ ok: true, aviso: "sem pontos de atenção" });
      const linhas = comRisco.map((r) =>
        `<tr><td>${r.empresa}</td><td align="right">${r.api_liquidada_app_aberta}</td><td align="right">${r.divergencia_valor}</td><td align="right">${r.so_api}</td></tr>`).join("");
      await alertarEmail(tenantId, "Cobrança Pro · Questor Negócio: resumo diário (atenção)",
        `<p>Última captura: ${new Date(String(ex.iniciado_em)).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · situação: ${String(ex.status)}</p>` +
        (linhas ? `<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse"><tr><th>Empresa</th><th>Liquidada no banco × aberta no app</th><th>Divergência de valor</th><th>Só na API</th></tr>${linhas}</table>` : "") +
        `<p>Detalhes no app: Sistema → Empresas → Integração Questor Negócio.</p>`);
      return resposta({ ok: true, alerta_enviado: true });
    }

    // 2) entra na API (a chave sai do cofre; nunca é devolvida)
    const qn = await qnEntrar();

    if (acao === "testar") {
      const j = await qnGet(qn, `/api/v1/Estabelecimento?Pagina=1&QuantidadePagina=${PAGINA_MAX}`);
      const dados = j.Dados;
      const lista = (Array.isArray(dados) ? dados
        : Array.isArray((dados as Record<string, unknown>)?.Estabelecimentos) ? (dados as Record<string, unknown>).Estabelecimentos
        : []) as Record<string, unknown>[];
      const estabelecimentos = lista.map((e) => ({
        inscricao: String(e.InscricaoFederal ?? e.EstabelecimentoInscricaoFederal ?? e.Cnpj ?? ""),
        nome: String(e.RazaoSocial ?? e.NomeFantasia ?? e.Nome ?? ""),
      })).filter((e) => e.inscricao || e.nome);
      return resposta({ ok: true, url: qn.base, estabelecimentos });
    }

    if (acao === "capturar") {
      const empresas = await restServico(
        `cob_empresas?select=id,apelido,nome,questor_cnpj&tenant_id=eq.${tenantId}&ativo=is.true&questor_cnpj=not.is.null&order=nome`) as Record<string, unknown>[];
      if (!empresas.length) {
        const resumo = { aviso: "nenhuma empresa ativa com o CNPJ do estabelecimento do Questor vinculado — preencha em Sistema → Empresas" };
        await registrarExecucao(tenantId, "atencao", resumo, null, emailUsuario, iniciadoEm);
        return resposta({ ok: true, resumo });
      }
      const porEmpresa = [];
      for (const e of empresas) {
        porEmpresa.push(await compararEmpresa(qn, tenantId, {
          id: String(e.id), apelido: String(e.apelido || e.nome || "—"), questor_cnpj: String(e.questor_cnpj) }));
      }
      const atencao = porEmpresa.some((r) => r.so_api > 0 || r.api_liquidada_app_aberta > 0 || r.divergencia_valor > 0);
      const resumo = { modo: "paralelo (só leitura — nada foi gravado em parcelas)", por_empresa: porEmpresa };
      await registrarExecucao(tenantId, atencao ? "atencao" : "ok", resumo, null, emailUsuario, iniciadoEm);
      // v1.4: alerta por e-mail quando há risco acionável (cobrança indevida em potencial)
      const comRisco = porEmpresa.filter((r) => r.api_liquidada_app_aberta > 0 || r.divergencia_valor > 0);
      if (comRisco.length && emailUsuario !== "agenda") {   // v1.5: a agenda não envia e-mail aqui — o alerta diário das 10:30 cuida disso
        const linhas = comRisco.map((r) =>
          `<tr><td>${r.empresa}</td><td align="right">${r.api_liquidada_app_aberta}</td><td align="right">${r.divergencia_valor}</td><td align="right">${r.so_api}</td></tr>`).join("");
        await alertarEmail(tenantId, "Cobrança Pro · Questor Negócio: atenção na captura",
          `<p>A captura paralela (origem: ${emailUsuario}) encontrou pontos de atenção:</p>` +
          `<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse"><tr><th>Empresa</th><th>Liquidada no banco × aberta no app</th><th>Divergência de valor</th><th>Só na API</th></tr>${linhas}</table>` +
          `<p>Detalhes no app: Sistema → Empresas → Integração Questor Negócio. Nada foi gravado (modo paralelo).</p>`);
      }
      return resposta({ ok: true, resumo });
    }

    if (acao === "sincronizar") {   // v2.23.0 — FONTE ÚNICA: grava títulos e aplica baixas
      const daAgenda = emailUsuario === "agenda";   // v1.6: agenda horária (08–20h)
      if (!daAgenda && perfil !== "diretor") return resposta({ ok: false, erro: "sincronizar (fonte única) é permitido só ao diretor" }, 403);
      const cfg = await restServico(`cob_automacao_config?select=questor_api_modo&tenant_id=eq.${tenantId}&limit=1`) as Record<string, unknown>[];
      const modo = String(cfg[0]?.questor_api_modo || "paralelo");
      if (modo !== "fonte" && !daAgenda) {
        return resposta({ ok: false, erro: "o modo fonte única está desligado — ligue em Sistema → Empresas (enquanto isso, use Capturar agora, que é só leitura)" }, 400);
      }
      const empresas = await restServico(
        `cob_empresas?select=id,apelido,nome,questor_cnpj&tenant_id=eq.${tenantId}&ativo=is.true&questor_cnpj=not.is.null&order=nome`) as Record<string, unknown>[];
      if (!empresas.length) {
        const resumo = { aviso: "nenhuma empresa ativa com o CNPJ do estabelecimento do Questor vinculado — preencha em Sistema → Empresas" };
        await registrarExecucao(tenantId, "atencao", resumo, null, emailUsuario, iniciadoEm);
        return resposta({ ok: true, resumo });
      }
      // v1.13: base de títulos da API das últimas rodadas (detecta lista vazia/parcial) e liberação do lote pelo diretor
      const baseApi = await baseApiAnterior(tenantId);
      const liberarCriacao = !daAgenda && perfil === "diretor" && p.liberar_criacao === true;
      // grava (só com o modo 'fonte'; a agenda com o modo desligado pula esta parte)
      const porEmpresa = [];
      if (modo === "fonte") {
        for (const e of empresas) {
          const apelido = String(e.apelido || e.nome || "—");
          porEmpresa.push(await sincronizarEmpresa(qn, tenantId, {
            id: String(e.id), apelido, questor_cnpj: String(e.questor_cnpj) }, { baseTitulos: baseApi.get(apelido) || 0, liberarCriacao }));
        }
      }
      // v1.6: conferência pós-sincronização — compara de novo e monta o quadro do que não fecha
      const conferencia = [];
      for (const e of empresas) {
        const c = await compararEmpresa(qn, tenantId, {
          id: String(e.id), apelido: String(e.apelido || e.nome || "—"), questor_cnpj: String(e.questor_cnpj) });
        (c as Record<string, unknown>).api_anomalia = anomaliaQueda(c.api_titulos, baseApi.get(c.empresa) || 0);   // v1.13: o disparo retém tudo
        conferencia.push(c);
      }
      const comErro = porEmpresa.some((r) => r.erros.length > 0);
      const freios = porEmpresa.filter((r) => r.freio_criacao);
      const anomalias = conferencia.filter((r) => (r as Record<string, unknown>).api_anomalia);
      const naoFecha = conferencia.some((r) =>
        r.api_liquidada_app_aberta > 0 || r.divergencia_valor > 0 || r.so_api > 0 || r.so_app > 0 || r.duplicadas_app > 0) || freios.length > 0 || anomalias.length > 0;
      const resumo = {
        modo: modo === "fonte" ? "fonte (gravou títulos e baixas; conferido em seguida)"
          : "paralelo (agenda — só conferiu, nada foi gravado)",
        por_empresa: porEmpresa.length ? porEmpresa : conferencia,
        conferencia,
        freio_criacao: freios.length ? freios.map((r) => ({ empresa: r.empresa, ...(r.freio_criacao as Record<string, unknown>) })) : undefined,
        liberou_criacao: liberarCriacao || undefined,
      };
      await registrarExecucao(tenantId, (comErro || naoFecha) ? "atencao" : "ok", resumo, null, emailUsuario, iniciadoEm);
      // v1.13: FREIO / lista da API anormal → pausa o disparo automático e avisa por e-mail (uma vez por quadro)
      if (freios.length || anomalias.length) {
        const motivo = [
          ...freios.map((r) => `freio de criação: ${(r.freio_criacao as Record<string, unknown>).titulos_novos} títulos novos de uma vez em ${r.empresa}`),
          ...anomalias.map((r) => `lista da API anormal em ${r.empresa}: ${r.api_titulos} títulos (base ${baseApi.get(String(r.empresa)) || 0})`),
        ].join("; ");
        await pausarEnvio(tenantId, "Pausa automática (questor-sync v1.13) — " + motivo);
        const hf = await hashTexto(JSON.stringify([freios.map((r) => [r.empresa, (r.freio_criacao as Record<string, unknown>).titulos_novos]),
          anomalias.map((r) => [r.empresa, r.api_titulos])]));
        const cfgF = await restServico(`cob_automacao_config?select=questor_freio_hash&tenant_id=eq.${tenantId}&limit=1`).catch(() => []) as Record<string, unknown>[];
        if (String(cfgF[0]?.questor_freio_hash || "") !== hf) {
          const ex = freios.flatMap((r) => ((r.freio_criacao as Record<string, unknown>).exemplos as Record<string, unknown>[] || []).map((x) =>
            [r.empresa, x.cliente, x.documento || x.id, fmtData(x.vencimento), fmtBRL(x.valor)]));
          const enviou = await alertarEmail(tenantId, "Cobrança Pro · ENVIO AUTOMÁTICO PAUSADO — conferir a sincronização com o Questor",
            `<p><b>O envio automático das cobranças foi pausado pelo sistema.</b> Motivo: ${esc(motivo)}.</p>` +
            `<p>Nada foi criado de lote suspeito. Confira no Questor Negócio e, estando certo, abra o app em <b>Sistema → Empresas</b>: ` +
            `use <i>Sincronizar</i> (diretor) e confirme a liberação do lote; depois retome o envio pela barra do topo ("Envio: PAUSADO → Retomar").</p>` +
            (ex.length ? tabelaHtml("Títulos que seriam criados (até 10 por empresa)", ["Empresa", "Cliente", "Título", "Vencimento", "Valor"], ex,
              freios.reduce((s, r) => s + Number((r.freio_criacao as Record<string, unknown>).titulos_novos || 0), 0)) : "") +
            (anomalias.length ? `<p>Lista da API abaixo do esperado: ${anomalias.map((r) => `${esc(r.empresa)} (${r.api_titulos} títulos, base ${baseApi.get(String(r.empresa)) || 0})`).join("; ")}.</p>` : ""));
          if (enviou) await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${tenantId}`, { questor_freio_hash: hf }).catch(() => {});
        }
      } else {
        await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${tenantId}`, { questor_freio_hash: "" }).catch(() => {});
      }
      // v1.6: relatório detalhado por e-mail SÓ quando o quadro do "não fecha" muda
      if (naoFecha || comErro) {
        const rel = relatorioNaoFecha(conferencia as unknown as Record<string, unknown>[]);
        const errosSinc = porEmpresa.flatMap((r) => (r.erros || []).map((x) => `${r.empresa}: ${x}`));
        const h = await hashTexto(rel.assinatura + "|" + errosSinc.join(";"));
        const cfgH = await restServico(`cob_automacao_config?select=questor_alerta_hash&tenant_id=eq.${tenantId}&limit=1`) as Record<string, unknown>[];
        if (String(cfgH[0]?.questor_alerta_hash || "") !== h) {
          const enviou = await alertarEmail(tenantId, "Cobrança Pro · Questor Negócio: relatório — informações que não fecham",
            `<p>Conferência de ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} ` +
            `(${daAgenda ? "agenda horária" : "sincronização do diretor"}) — o que não fecha entre o app e o Questor Negócio:</p>` +
            rel.html +
            (errosSinc.length ? `<h4>⚠️ Erros na sincronização</h4><ul>${errosSinc.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "") +
            `<p style="font-size:12px;color:#777;">Este relatório sai só quando o quadro muda (a conferência roda de hora em hora, 08:00–20:00). ` +
            `Detalhes no app: Sistema → Empresas → Integração Questor Negócio.</p>`);
          // v1.11: só marca como "já avisado" se o e-mail saiu de verdade; senão tenta de novo na próxima sincronização
          if (enviou) await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${tenantId}`, { questor_alerta_hash: h }).catch(() => {});
          else console.warn("relatório 'não fecha' NÃO enviado — trava de repetição não gravada (nova tentativa na próxima sincronização)");
        }
      } else {
        // tudo fechou: solta a trava para avisar de novo se voltar a divergir
        await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${tenantId}`, { questor_alerta_hash: "" }).catch(() => {});
      }
      return resposta({ ok: true, resumo });
    }

    if (acao === "boleto_pdf") {   // v2.23.0 — 2ª via em PDF (base64) pela API
      const ids = (Array.isArray(p.questor_ids) ? p.questor_ids : []).map(Number).filter((n: number) => Number.isFinite(n) && n > 0).slice(0, 5);
      if (!ids.length) return resposta({ ok: false, erro: "informe o id do título na API (boleto sincronizado com o Questor)" }, 400);
      const r = await fetch(`${qn.base}/api/v1/Boleto/ReimprimirBoletoParcela`, {
        method: "POST", signal: AbortSignal.timeout(40000),
        headers: { Authorization: `Bearer ${qn.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(ids),
      });
      const j = await r.json().catch(() => null) as Record<string, unknown> | null;
      if (!r.ok || !j || j.Sucesso !== true) return resposta({ ok: false, erro: `reimpressão falhou (HTTP ${r.status})` }, 502);
      const parcs = (((j.Dados ?? {}) as Record<string, unknown>).Parcelas as Record<string, unknown>[]) || [];
      const boletos = parcs.filter((x) => x.Arquivo).map((x) => ({
        questor_id: Number(x.ParcelaId) || 0,
        nome: `boleto-${String(x.NumeroDocumento ?? x.ParcelaId ?? "2a-via")}.pdf`,
        base64: String(x.Arquivo),
      }));
      if (!boletos.length) return resposta({ ok: false, erro: "a API não devolveu o PDF (a parcela tem boleto emitido?)" }, 404);
      return resposta({ ok: true, boletos });
    }

    return resposta({ ok: false, erro: "ação desconhecida" }, 400);
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    if (tenantId) {
      await registrarExecucao(tenantId, "erro", null, msg, emailUsuario, iniciadoEm).catch(() => {});
      await alertarEmail(tenantId, "Cobrança Pro · Questor Negócio: ERRO na execução",
        `<p>A execução (origem: ${emailUsuario || "?"}) falhou:</p><p><b>${msg.replace(/</g, "&lt;")}</b></p>`);   // v1.4
    }
    return resposta({ ok: false, erro: msg }, 500);
  }
});
