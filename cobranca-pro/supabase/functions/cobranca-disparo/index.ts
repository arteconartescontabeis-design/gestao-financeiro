// ============================================================
// COBRANÇA PRO — Edge Function: cobranca-disparo  (v1.4 · app v2.29.0)
// Disparo AUTOMÁTICO das cobranças (pedido do usuário em 02/12/2026): todo dia útil, a partir
// das 10:00 (Brasília) e DEPOIS da conferência com o Questor Negócio (sincronização das 10:00).
//
// Chamadores:
//   • agenda do banco (pg_cron + pg_net): header x-cron-token = segredo 'questor_cron_token';
//     ações 'disparar' (envia de verdade, só com o interruptor ligado) e 'simular';
//     com modo:'teste' envia SÓ para o e-mail/WhatsApp de teste (nunca para cliente) — usado
//     para validar ponta a ponta sem tocar em ninguém;
//   • usuário logado com perfil de diretor: 'simular' e 'disparar' com modo:'teste'.
//
// Regras do Passo 3 portadas do app (index.html): cliente com título vencido em aberto e
// nao_notificar=false · quem já recebeu hoje fica de fora · "disparo_ignorado" hoje sai ·
// promessa de pagamento em aberto pausa · forma de envio do cadastro (e-mail / whatsapp / ambos) ·
// todos os e-mails ativos da ficha · níveis 1/2/3 (2 e 3 só se liberados nas Configurações) ·
// valor atualizado (multa e juros) · Pix copia e cola só para a empresa padrão · modo de teste.
//
// Travas do modo automático (em dúvida, NÃO envia):
//   G0 interruptor cob_automacao_config.disparo_auto_ativo (só o diretor liga) — exceto simular/teste;
//   G1 dia útil (seg–sex) e janela de envio das Configurações (08:00–20:00);
//   G2 integração com o Questor em modo 'fonte';
//   G3 conferência recente (≤ 75 min), sem erro e feita pela v1.7+ (traz bloquear_clientes);
//   G4 cliente que NÃO fecha com o Questor (liquidado no banco × aberto no app, divergência de
//      valor) fica retido e vai listado no relatório — não é cobrado automaticamente;
//   G5 leitura das políticas falhou → não envia;
//   G6 trava de concorrência (disparo_lock_ate) e orçamento de tempo por execução;
//   G7 (v1.1) central de e-mail (Artecon Mail) precisa responder à verificação ANTES de qualquer envio
//      (e 3 falhas de envio seguidas interrompem a execução — disjuntor); falha registrada em teste não conta no real.
//   v1.2: WhatsApp espaçado — mensagens entram 'agendado' (o banco libera uma por vez, v2.25.0) e contam como já cobradas hoje;
//         pausa manual do WhatsApp (cob_politicas.whats_pausado_ate) = canal WhatsApp fora do ar (só-WhatsApp aguarda, 'ambos' sai por e-mail)
//   v1.3 (08/12/2026): endereço da central de e-mail CORRIGIDO — o hub Artecon Mail foi migrado em 10/11/2026 para o projeto Gestão Empresarial
//         e Financeiro (vuwgxndahrzinfdlapxz); a versão anterior apontava para o projeto antigo (apagado) e o disparo travava na trava G7 ("central de e-mail não respondeu").
//   v1.4 (09/12/2026) — INCIDENTE DA DUPLICAÇÃO (boletos repetidos entraram na mesma cobrança, ~R$ 88 mil a mais em ~18 clientes):
//         • SÓ BOLETOS LIGADOS A UM TÍTULO DO QUESTOR (questor_id) entram na mensagem e no saldo (cob_automacao_config.disparo_exige_vinculo,
//           padrão ligado); boleto "só no app" fica FORA da cobrança até o diretor decidir; cliente só com boletos assim = status 'sem_vinculo';
//         • cliente com BOLETOS REPETIDOS (mesmo vencimento e valor) fica RETIDO — não é cobrado automaticamente;
//         • G8 salto do saldo: soma do dia > 25% (e > R$ 15 mil) acima do último dia cobrado com ≥ 20 clientes → NADA é enviado e o envio é
//           PAUSADO (pausa 'sistema', e-mail); o diretor retoma pela barra do topo confirmando "conferi" (vale o dia: disparo_conferi_em);
//         • G9 lista da API anormal (queda brusca, questor-sync v1.13: api_anomalia) → nada é enviado;
//         • pausa por canal (cob_automacao_config.disparo_email_ativo / disparo_whats_ativo) e motivo/autor/hora da pausa no aviso do G0.
// WhatsApp: só entra na fila com a sessão do artecon-whats 'conectado' e sinal vivo (< 5 min);
// cliente só-WhatsApp com a sessão fora do ar NÃO é dado como cobrado — tenta de novo na próxima.
// Segredos: nenhum novo (chave do hub = segredo 'mail_hub_key_cobranca' do cofre).
// ============================================================

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SB_SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const MAIL_SEND_URL = "https://vuwgxndahrzinfdlapxz.supabase.co/functions/v1/mail-send";
const LOGO_URL = "https://arteconartescontabeis-design.github.io/gestao-financeiro/cobranca-pro/logo-artecon.png";
const PIX = { chave: "79876769000128", nome: "ARTECON ARTES CONTABEIS", cidade: "PALHOCA",
  razaoExibida: "Artecon Artes Contábeis", cnpjExibido: "79.876.769/0001-28" };
const FONES = "(48) 99174-6841 e (48) 3242-0530";
const EMAIL_RESPOSTA = "artecon@artecon.cnt.br";

const ORCAMENTO_MS = 100_000;          // para de iniciar novos clientes depois disso (o limite da função é maior)
const LIMITE_PADRAO = 30, LIMITE_MAX = 200;
const LIMITE_TESTE_PADRAO = 3, LIMITE_TESTE_MAX = 10;
const CONFERENCIA_MAX_MIN = 75;        // idade máxima da conferência com o Questor
const SESSAO_ZAP_MAX_MIN = 5;          // sinal vivo da sessão do WhatsApp
const LOCK_MIN = 5;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function resposta(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

type Linha = Record<string, unknown>;

// ── cofre e banco ──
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
async function restUsuario(token: string, caminho: string): Promise<Linha[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, { headers: { apikey: SB_ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`consulta (usuário) falhou: ${caminho.split("?")[0]} ${r.status}`);
  return await r.json();
}
async function restServico(caminho: string): Promise<Linha[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, { headers: { apikey: SB_SRK, Authorization: `Bearer ${SB_SRK}` } });
  if (!r.ok) throw new Error(`consulta falhou: ${caminho.split("?")[0]} ${r.status}`);
  return await r.json();
}
// o PostgREST devolve no máximo 1.000 linhas por consulta — pagina até o fim
async function restServicoTudo(caminho: string): Promise<Linha[]> {
  const tudo: Linha[] = [];
  for (let de = 0; de < 100000; de += 1000) {
    const lote = await restServico(`${caminho}&limit=1000&offset=${de}&order=id`);
    tudo.push(...(Array.isArray(lote) ? lote : []));
    if (!Array.isArray(lote) || lote.length < 1000) break;
  }
  return tudo;
}
async function restServicoEscrever(metodo: string, caminho: string, body: unknown): Promise<Linha[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, {
    method: metodo, signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", apikey: SB_SRK, Authorization: `Bearer ${SB_SRK}`, Prefer: "return=representation" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${caminho.split("?")[0]}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 180)}`);
  return await r.json().catch(() => []);
}
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── datas (Brasília = UTC-3, sem horário de verão) ──
const agoraBRT = () => new Date(Date.now() - 3 * 3600_000);
const hojeBRT = () => agoraBRT().toISOString().slice(0, 10);
const hhmmBRT = () => agoraBRT().toISOString().slice(11, 16);
const meiaNoiteUTC = (dia: string) => `${dia}T03:00:00.000Z`;                  // 00:00 de Brasília
const diaSemanaBRT = () => agoraBRT().getUTCDay();                              // 0 = domingo
const diasEntre = (a: string, b: string) => Math.round((Date.parse(a.slice(0, 10) + "T00:00:00Z") - Date.parse(b.slice(0, 10) + "T00:00:00Z")) / 86400000);
const somaDias = (dia: string, n: number) => new Date(Date.parse(dia + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const fmtDataBR = (iso: string) => { const [a, m, d] = String(iso).slice(0, 10).split("-"); return d ? `${d}/${m}/${a}` : String(iso); };

// ── formatação ──
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const brl = (v: unknown) => {
  const [i, d] = (Math.round((Number(v) || 0) * 100) / 100).toFixed(2).split(".");
  return "R$ " + i.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + d;
};
const chaveNome = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const soDigitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");

// ── empresa que assina (porta de v2210Emissora) ──
type Empresa = { id: string; nome: string; apelido: string; assinatura: string; cnpj: string; padrao: boolean };
type Emissora = { nome: string; curto: string; padrao: boolean };
function emissora(empresaId: string | null, empresas: Empresa[]): Emissora {
  const e = (empresaId && empresas.find((x) => x.id === empresaId)) || empresas.find((x) => x.padrao) || null;
  return {
    nome: (e && (e.assinatura || e.nome)) || "Artecon Artes Contábeis",
    curto: (e && (e.apelido || e.assinatura || e.nome)) || "Artecon",
    padrao: !e || !!e.padrao,
  };
}

// ── níveis de cobrança (porta de v2140Nivel) ──
const NIVEIS: Record<number, { rot: string; selo: string; titulo: [string, string]; assunto: string }> = {
  1: { rot: "Cobrança", selo: "AVISO FINANCEIRO", titulo: ["Vamos regularizar", "seus pagamentos?"], assunto: "Artecon | Títulos em aberto" },
  2: { rot: "Aviso de suspensão", selo: "AVISO DE SUSPENSÃO DOS SERVIÇOS", titulo: ["Seus serviços", "serão suspensos"], assunto: "Artecon | Aviso de suspensão dos serviços" },
  3: { rot: "Serviços suspensos", selo: "SERVIÇOS SUSPENSOS", titulo: ["Seus serviços", "estão suspensos"], assunto: "Artecon | Serviços suspensos por falta de pagamento" },
};
type Nivel = { n: number; aviso: string; rot: string; selo: string; titulo: [string, string]; assunto: string };
function nivelDe(diasBruto: number, lib: { n2: boolean; n3: boolean }, hoje: string): Nivel {
  const dias = Math.max(0, Math.floor(Number(diasBruto) || 0));
  const nAtraso = dias >= 60 ? 3 : dias >= 30 ? 2 : 1;
  // nível não liberado nas Configurações cai para a cobrança normal (1º nível)
  const n = (nAtraso === 3 && !lib.n3) || (nAtraso === 2 && !lib.n2) ? 1 : nAtraso;
  const dataSusp = fmtDataBR(somaDias(hoje, Math.max(0, 60 - dias)));
  const aviso = n === 2 ? `Seus títulos estão em atraso há ${dias} dias. Se não forem regularizados, os serviços prestados pela Artecon serão suspensos a partir de ${dataSusp}, quando o atraso completar 60 dias.`
    : n === 3 ? `Em razão de títulos em atraso há ${dias} dias (60 dias ou mais), os serviços prestados pela Artecon estão suspensos. Para restabelecê-los, regularize o saldo abaixo ou entre em contato para negociar.` : "";
  return { n, aviso, ...NIVEIS[n] };
}

// ── Pix copia e cola (BR Code estático; porta de v2100PixPayload/v2100PixConferir) ──
function crc16(txt: string): string {
  let crc = 0xFFFF;
  for (let i = 0; i < txt.length; i++) {
    crc ^= txt.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
function campoPix(id: string, valor: string): string {
  if (valor.length > 99) throw new Error("campo Pix " + id + " longo demais");
  return id + String(valor.length).padStart(2, "0") + valor;
}
const asciiPix = (txt: string, max: number) => String(txt || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()
  .replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
function pixPayload(valor: number, txid: string): string {
  if (!(valor > 0) || valor > 99999999.99) throw new Error("valor do Pix inválido");
  const chave = soDigitos(PIX.chave);
  if (chave.length !== 14) throw new Error("chave Pix (CNPJ) inválida");
  const id = String(txid || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***";
  const semCrc = campoPix("00", "01")
    + campoPix("26", campoPix("00", "br.gov.bcb.pix") + campoPix("01", chave))
    + campoPix("52", "0000") + campoPix("53", "986") + campoPix("54", valor.toFixed(2)) + campoPix("58", "BR")
    + campoPix("59", asciiPix(PIX.nome, 25)) + campoPix("60", asciiPix(PIX.cidade, 15))
    + campoPix("62", campoPix("05", id)) + "6304";
  return semCrc + crc16(semCrc);
}
function pixConferir(p: string, valorEsperado: number): string {
  try {
    if (p.length < 60 || p.slice(-8, -4) !== "6304") return "código Pix incompleto";
    if (crc16(p.slice(0, -4)) !== p.slice(-4)) return "dígito verificador do Pix não confere";
    const campos: Record<string, string> = {}; let i = 0;
    while (i < p.length) { const id = p.substr(i, 2), n = parseInt(p.substr(i + 2, 2), 10); if (isNaN(n)) return "código Pix malformado"; campos[id] = p.substr(i + 4, n); i += 4 + n; }
    if (!String(campos["26"] || "").includes("br.gov.bcb.pix") || !String(campos["26"]).endsWith(PIX.chave)) return "chave Pix diferente da configurada";
    if (campos["53"] !== "986" || campos["58"] !== "BR") return "moeda ou país inválidos";
    if (Math.abs(Number(campos["54"]) - valorEsperado) > 0.004) return "valor do Pix diferente do saldo";
    return "";
  } catch { return "código Pix não pôde ser conferido"; }
}
type PixInfo = { codigo: string; valor: number };

// ── textos (portas de v2100EmailHtml / v2100WhatsTexto) ──
type Titulo = { documento: string; vencimento: string; original: number; atualizado: number };
type Base = { titulos: Titulo[]; total: number; totalOriginal: number; qtd: number };
type Cobranca = { razaoSocial: string; base: Base; niv: Nivel; emi: Emissora; pix: PixInfo | null; hoje: string };
const ponto = (nome: string) => (/\.\s*$/.test(String(nome || "")) ? "" : ".");
const resumoQtd = (n: number) => (n === 1 ? "1 título em aberto" : n + " títulos em aberto");
const mailto = (assunto: string) => "mailto:" + EMAIL_RESPOSTA + "?subject=" + encodeURIComponent(assunto);

function emailHtml(c: Cobranca, nomeContato: string): string {
  const { base, niv, emi, pix } = c;
  const empresa = esc(c.razaoSocial || "");
  const resumo = resumoQtd(base.qtd), hojeBR = fmtDataBR(c.hoje);
  const acresc = Math.max(0, base.total - (base.totalOriginal || 0));
  const saud = nomeContato ? `Olá, ${esc(nomeContato)}.` : `Olá, equipe da <strong>${empresa}</strong>${ponto(c.razaoSocial)}`;
  const F = "font-family:Arial,Helvetica,sans-serif;";
  const linhas = base.titulos.map((t) => `
                  <tr>
                    <td valign="middle" style="padding:13px 9px; font-size:12px; line-height:1.45; border-bottom:1px solid #E6EBED; color:#606062;"><strong style="color:#303338;">${esc(t.documento)}</strong><br><span style="font-size:11px; color:#606062;">${t.vencimento}</span></td>
                    <td align="right" valign="middle" style="padding:13px 9px; font-size:12px; line-height:1.45; border-bottom:1px solid #E6EBED; white-space:nowrap; color:#606062;">${brl(t.original)}</td>
                    <td align="right" valign="middle" style="padding:13px 9px; font-size:12px; line-height:1.45; font-weight:bold; border-bottom:1px solid #E6EBED; white-space:nowrap; color:#B13437;">${brl(t.atualizado)}</td>
                  </tr>`).join("");
  // no envio automático o QR Code (imagem) não é gerado: vai só o Pix Copia e Cola
  const blocoPix = pix ? `
          <tr>
            <td style="padding:16px 32px 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F7FAFB" style="width:100%; background-color:#F7FAFB; border:1px solid #E0E5E7; border-radius:10px;">
                <tr><td style="padding:20px; ${F}">
                  <p style="margin:0 0 5px; font-size:16px; line-height:1.4; font-weight:bold; color:#303338;">Pagamento via Pix</p>
                  <p style="margin:0 0 16px; font-size:12px; line-height:1.6; color:#606062;">Use o Pix Copia e Cola abaixo no aplicativo do seu banco e confira o beneficiário antes de confirmar.</p>
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
                    <tr>
                      <td valign="middle" style="padding:0; text-align:left; ${F}">
                        <p style="margin:0 0 13px; font-size:10px; line-height:1.5; letter-spacing:1px; font-weight:bold; color:#B13437;">CONTA RECEBEDORA</p>
                        <div style="font-size:10px; line-height:1.5; color:#606062;">Razão social</div>
                        <div style="padding-top:3px; font-size:13px; line-height:1.55; font-weight:bold; color:#303338;">${esc(PIX.razaoExibida)}</div>
                        <div style="padding-top:12px; font-size:10px; line-height:1.5; color:#606062;">CNPJ</div>
                        <div style="padding-top:3px; font-size:13px; line-height:1.5; font-weight:bold; color:#303338;">${PIX.cnpjExibido}</div>
                        <div style="padding-top:12px; font-size:10px; line-height:1.5; color:#606062;">Valor</div>
                        <div style="padding-top:3px; font-size:13px; line-height:1.5; font-weight:bold; color:#303338;">${brl(pix.valor)}</div>
                      </td>
                    </tr>
                  </table>
                  <p style="margin:16px 0 5px; font-size:12px; line-height:1.5; font-weight:bold; color:#303338;">Pix Copia e Cola</p>
                  <div style="padding:10px; background-color:#FFFFFF; border:1px solid #E0E5E7; ${F} font-size:11px; line-height:1.6; color:#606062; word-break:break-all; overflow-wrap:anywhere;">${esc(pix.codigo)}</div>
                </td></tr>
              </table>
            </td>
          </tr>` : "";
  return `
<div style="display:none; font-size:1px; line-height:1px; color:#F1F3F4; max-height:0; max-width:0; opacity:0; overflow:hidden;">${resumo} — saldo atualizado de ${brl(base.total)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F1F3F4" style="width:100%; background-color:#F1F3F4;">
  <tr>
    <td align="center" style="padding:28px 12px;">
      <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" bgcolor="#FBFEFE" style="width:100%; max-width:640px; background-color:#FBFEFE; text-align:left; border:1px solid #E0E5E7; border-radius:14px;">
          <tr>
            <td style="padding:0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="80%" height="5" bgcolor="#B13437" style="height:5px; line-height:5px; font-size:1px; background-color:#B13437; border-radius:14px 0 0 0;">&nbsp;</td>
                  <td width="14%" height="5" bgcolor="#00AEEF" style="height:5px; line-height:5px; font-size:1px; background-color:#00AEEF;">&nbsp;</td>
                  <td width="6%" height="5" bgcolor="#FFD700" style="height:5px; line-height:5px; font-size:1px; background-color:#FFD700; border-radius:0 14px 0 0;">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:25px 32px 23px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="middle" style="font-family:Georgia,'Times New Roman',serif; font-size:24px; color:#606062;">
                    ${emi.padrao ? '<img src="' + LOGO_URL + '" width="160" alt="' + esc(emi.nome) + '" style="display:block; width:160px; max-width:100%; height:auto; border:0;">' : '<strong style="font-size:20px; color:#303338;">' + esc(emi.nome) + '</strong>'}
                  </td>
                  <td align="right" valign="middle" style="${F}">
                    <div style="font-size:10px; line-height:1.5; letter-spacing:1.4px; font-weight:bold; color:#606062;"><span style="color:#007DA8;">&#8226;</span>&nbsp; FINANCEIRO</div>
                    <div style="padding-top:4px; font-size:10px; line-height:1.5; color:#777B80;">Palhoça / SC</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr><td style="padding:0 32px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td height="1" bgcolor="#E6EBED" style="height:1px; font-size:1px; line-height:1px; background-color:#E6EBED;">&nbsp;</td></tr></table></td></tr>
          <tr>
            <td style="padding:29px 32px 20px; ${F}">
              <p style="margin:0 0 11px; font-size:10px; line-height:1.5; letter-spacing:1.6px; font-weight:bold; color:#B13437;">${niv.selo}</p>
              <h1 style="margin:0 0 18px; font-size:32px; line-height:1.16; letter-spacing:-.7px; font-weight:700; color:#303338;">${niv.titulo[0]}<br>${niv.titulo[1]}</h1>
              <p style="margin:0 0 9px; font-size:14px; line-height:1.6; color:#606062;">${saud}</p>
              <p style="margin:0; font-size:14px; line-height:1.65; color:#606062;">Identificamos <strong>${resumo}</strong> em nosso financeiro${nomeContato ? ", em nome de <strong>" + empresa + "</strong>" + ponto(c.razaoSocial) : "."} Confira os valores${pix ? " e os dados da conta recebedora abaixo para regularização via Pix" : " abaixo"}.</p>${niv.aviso ? `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${niv.n === 3 ? "#FBEAEA" : "#FFF6E5"}" style="width:100%; margin-top:16px; background-color:${niv.n === 3 ? "#FBEAEA" : "#FFF6E5"}; border-left:4px solid ${niv.n === 3 ? "#B13437" : "#E8A317"}; border-radius:6px;">
                <tr><td style="padding:14px 16px; font-size:14px; line-height:1.6; color:#303338; ${F}"><strong>${niv.n === 3 ? "Serviços suspensos." : "Aviso de suspensão."}</strong> ${esc(niv.aviso)}</td></tr>
              </table>` : ""}
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#303338" style="width:100%; background-color:#303338; border-radius:12px;">
                <tr>
                  <td style="padding:21px 24px 22px; ${F}">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="font-size:10px; line-height:1.5; letter-spacing:1px; font-weight:bold; color:#E3E6E8;">SALDO ATUALIZADO</td>
                        <td align="right" style="font-size:10px; line-height:1.5; color:#F2F4F5;"><span style="color:#FFD700;">&#8226;</span>&nbsp; ${resumo}</td>
                      </tr>
                    </table>
                    <div style="padding:9px 0 5px; font-size:43px; line-height:1.16; letter-spacing:-1.6px; font-weight:bold; color:#FFFFFF; white-space:nowrap;">${brl(base.total)}</div>
                    <div style="font-size:11px; line-height:1.5; color:#D3D8DC;">Posição em ${hojeBR}</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;">
                      <tr><td colspan="2" height="1" bgcolor="#55585C" style="height:1px; line-height:1px; font-size:1px; background-color:#55585C;">&nbsp;</td></tr>
                      <tr>
                        <td width="48%" valign="top" style="padding:12px 10px 0 0; ${F}">
                          <div style="font-size:10px; line-height:1.5; color:#D3D8DC;">Valor original</div>
                          <div style="padding-top:2px; font-size:14px; line-height:1.5; font-weight:bold; color:#FFFFFF;">${brl(base.totalOriginal || 0)}</div>
                        </td>
                        <td width="52%" valign="top" style="padding:12px 0 0 10px; ${F}">
                          <div style="font-size:10px; line-height:1.5; color:#D3D8DC;">Atualização dos valores</div>
                          <div style="padding-top:2px; font-size:14px; line-height:1.5; font-weight:bold; color:#FFFFFF;">${brl(acresc)}</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>${blocoPix}
          <tr>
            <td style="padding:12px 32px 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFF9EA" style="width:100%; background-color:#FFF9EA; border-left:3px solid #FFD700; border-radius:0 8px 8px 0;">
                <tr><td style="padding:14px 16px; ${F}">
                  <div style="font-size:13px; line-height:1.5; font-weight:bold; color:#303338;">Proteja-se de golpes</div>
                  <p style="margin:5px 0 7px; font-size:12px; line-height:1.65; color:#606062;">Aceite cobranças por telefone ou WhatsApp <strong>somente dos números oficiais da ${esc(emi.curto)}:</strong><br><strong style="color:#303338;">${FONES}</strong></p>
                  <p style="margin:0; font-size:12px; line-height:1.65; color:#606062;">Antes de confirmar o Pix, confira a <strong>razão social, o CNPJ e o valor</strong> no aplicativo do seu banco. Em caso de divergência ou dúvida, não pague e confirme pelo contato oficial que você já utiliza com a ${esc(emi.curto)}.</p>
                </td></tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:12px 32px 24px; ${F} text-align:center; font-size:12px; line-height:1.5; color:#606062;">
              Precisa alinhar uma data? <a href="${mailto("Previsão de pagamento — " + (c.razaoSocial || ""))}" style="font-weight:bold; text-decoration:underline; color:#606062;">Informe sua previsão de pagamento.</a>
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px; ${F}">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr><td style="padding:0 0 10px; font-size:15px; line-height:1.4; font-weight:bold; color:#303338;">Detalhamento dos títulos</td><td align="right" style="padding:0 0 10px; font-size:10px; line-height:1.5; color:#777B80;">Valores em reais</td></tr>
              </table>
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; border-collapse:collapse; ${F} color:#606062;">
                <thead>
                  <tr bgcolor="#F1F4F5" style="background-color:#F1F4F5;">
                    <th align="left" style="padding:11px 9px; font-size:10px; line-height:1.4; font-weight:bold; color:#606062; border-top:1px solid #E1E7E9; border-bottom:1px solid #E1E7E9;">TÍTULO / VENCIMENTO</th>
                    <th align="right" style="padding:11px 9px; font-size:10px; line-height:1.4; font-weight:bold; color:#606062; border-top:1px solid #E1E7E9; border-bottom:1px solid #E1E7E9;">ORIGINAL</th>
                    <th align="right" style="padding:11px 9px; font-size:10px; line-height:1.4; font-weight:bold; color:#606062; border-top:1px solid #E1E7E9; border-bottom:1px solid #E1E7E9;">ATUALIZADO</th>
                  </tr>
                </thead>
                <tbody>${linhas}
                </tbody>
              </table>
              <p style="margin:10px 0 0; font-size:11px; line-height:1.6; color:#606062;">Valores atualizados em ${hojeBR}. O saldo poderá ser recalculado até a data do pagamento, conforme as condições aplicáveis.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F1F7F9" style="width:100%; background-color:#F1F7F9; border-left:3px solid #00AEEF; border-radius:0 8px 8px 0;">
                <tr><td style="padding:15px 17px; ${F}"><div style="font-size:13px; line-height:1.5; font-weight:bold; color:#303338;">O pagamento já foi realizado?</div><div style="padding-top:4px; font-size:12px; line-height:1.6; color:#606062;"><a href="${mailto("Comprovante de pagamento — " + (c.razaoSocial || ""))}" style="font-weight:bold; color:#606062; text-decoration:underline;">Envie o comprovante</a> respondendo a este e-mail para conferirmos a baixa e atualizarmos seu cadastro.</div></td></tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:21px 32px 26px; ${F}">
              <p style="margin:0 0 13px; font-size:13px; line-height:1.6; color:#606062;">Por favor, regularize os títulos ou informe uma previsão de pagamento. Nossa equipe está à disposição para ajudar.</p>
              <p style="margin:0; font-size:12px; line-height:1.6; color:#606062;">Atenciosamente,<br><strong style="font-size:13px; color:#303338;">Equipe Financeira</strong><br>${esc(emi.nome)}</p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#F5F7F8" style="padding:15px 32px 17px; background-color:#F5F7F8; border-top:1px solid #E3E8EA; border-radius:0 0 14px 14px; ${F}">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="font-size:10px; line-height:1.6; color:#606062;">${esc(emi.nome)}<br>Relacionamento e atendimento financeiro</td><td align="right" style="font-size:10px; line-height:1.6; color:#606062;">Dúvidas ou divergências?<br>Responda a este e-mail.</td></tr></table>
            </td>
          </tr>
      </table>
    </td>
  </tr>
</table>`;
}

function whatsTexto(c: Cobranca, nomeContato: string): string {
  const { base, niv, emi, pix } = c;
  const linhas = base.titulos.map((t) => `• *${t.documento}* · venc. ${t.vencimento} · ${brl(t.original)}` +
    (Math.abs(t.atualizado - t.original) > 0.004 ? ` → *${brl(t.atualizado)}*` : "")).join("\n");
  const texto = [
    "*" + emi.nome + "* · Financeiro",
    "*" + niv.titulo.join(" ") + (niv.n === 1 ? "" : ".") + "*",
    niv.aviso ? "⚠️ " + niv.aviso : "",
    "",
    nomeContato ? `Olá, ${nomeContato}.` : `Olá, equipe da *${c.razaoSocial || ""}*${ponto(c.razaoSocial)}`,
    `Identificamos *${resumoQtd(base.qtd)}* em nosso financeiro${nomeContato ? ", em nome de *" + (c.razaoSocial || "") + "*" + ponto(c.razaoSocial) : "."}`,
    "",
    `*Saldo atualizado: ${brl(base.total)}* (posição em ${fmtDataBR(c.hoje)})`,
    linhas ? "\n" + linhas : "",
    pix ? `\n*Pagamento via Pix* — conta recebedora: ${PIX.razaoExibida}, CNPJ ${PIX.cnpjExibido}. Confira razão social, CNPJ e valor no aplicativo do seu banco antes de confirmar.` : "",
    "",
    `_Proteja-se de golpes: a ${emi.curto} só cobra pelos números ${FONES}._`,
    "",
    "Já pagou? Envie o comprovante por aqui. Precisa alinhar uma data? Informe sua previsão de pagamento.",
    "",
    "Equipe Financeira · " + emi.nome,
  ].join("\n").replace(/\n{3,}/g, "\n\n");
  return texto + (pix ? "\n\nPix Copia e Cola:\n" + pix.codigo : "");
}

// ── hub de e-mail ──
async function enviarEmail(chave: string, to: string, assunto: string, html: string): Promise<{ ok: boolean; ambiguo?: boolean; erro?: string }> {
  try {
    const r = await fetch(MAIL_SEND_URL, { method: "POST", signal: AbortSignal.timeout(25000),
      headers: { "Content-Type": "application/json", "x-api-key": chave },
      body: JSON.stringify({ app: "cobranca-pro", to, assunto, html }) });
    const j = await r.json().catch(() => ({})) as Linha;
    if (!r.ok || j.ok === false) return { ok: false, erro: `${r.status}: ${String(j.erro ?? "").slice(0, 80)}` };
    return { ok: true };
  } catch (e) {   // tempo esgotado/queda: o hub pode ter entregado — não reenviar sozinho
    return { ok: false, ambiguo: true, erro: String(e).slice(0, 80) };
  }
}
// v1.1: confere a central de e-mail ANTES de qualquer envio (a central pode estar pausada ou fora do DNS) — não envia nada
async function verificarHub(chave: string): Promise<{ ok: boolean; erro?: string }> {
  if (!chave) return { ok: false, erro: "chave da central não encontrada no cofre" };
  try {
    const r = await fetch(MAIL_SEND_URL, { method: "POST", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", "x-api-key": chave }, body: JSON.stringify({ verificar: true }) });
    const j = await r.json().catch(() => ({})) as Linha;
    return r.ok && j.ok === true ? { ok: true } : { ok: false, erro: `a central respondeu ${r.status}` };
  } catch (e) { return { ok: false, erro: String(e).slice(0, 100) }; }
}

// ── fila (porta de dataFetchFilaDisparosReal + travas do modo automático) ──
type Parcela = { id: string; cliente_id: string; nosso_numero: string; documento: string; valor_original: number; data_vencimento: string; empresa_id: string | null; questor_id: string | null };
type Candidato = {
  clienteId: string; razaoSocial: string; forma: string; emails: string[]; whatsapps: string[];
  nomes: Map<string, string>; parcelas: Parcela[]; total: number; diasAtrasoMax: number;
  status: "pendente" | "teste" | "enviado" | "pausado" | "ignorado" | "retido" | "intervalo" | "falhou" | "sem_contato" | "sem_vinculo";
  motivo?: string; empresaId: string | null;
  fora: Parcela[];   // v1.4: boletos vencidos que NÃO entram na cobrança (sem título no Questor)
};
type Contexto = {
  hoje: string; empresas: Empresa[]; niveis: { n2: boolean; n3: boolean }; intervaloDias: number;
  encargos: Map<string, number>; bloqueados: Set<string>; exigeVinculo: boolean;
};

async function montarFila(tenantId: string, ctx: Contexto): Promise<Candidato[]> {
  const meia = meiaNoiteUTC(ctx.hoje);
  const parcelas = (await restServicoTudo(
    `cob_parcelas?select=id,cliente_id,nosso_numero,documento,valor_original,data_vencimento,empresa_id,questor_id` +
    `&tenant_id=eq.${tenantId}&status=eq.aberta&data_vencimento=lt.${ctx.hoje}`)) as unknown as Parcela[];
  const porCliente = new Map<string, Parcela[]>();
  for (const p of parcelas) { if (!p.cliente_id) continue; (porCliente.get(p.cliente_id) ?? porCliente.set(p.cliente_id, []).get(p.cliente_id)!).push(p); }
  const ids = [...porCliente.keys()];
  if (!ids.length) return [];

  const clientes: Linha[] = [];
  for (let i = 0; i < ids.length; i += 40) {
    clientes.push(...await restServico(
      `cob_clientes?select=id,razao_social,email,forma_envio&tenant_id=eq.${tenantId}&nao_notificar=eq.false&id=in.(${ids.slice(i, i + 40).join(",")})`));
  }
  const desdeEv = intervaloDesde(ctx.hoje, ctx.intervaloDias);
  const [contatos, promessas, eventos, ignorados, filaZap] = await Promise.all([
    restServicoTudo(`cob_clientes_contatos?select=cliente_id,nome,tipo,valor,whatsapp&tenant_id=eq.${tenantId}&ativo=eq.true`),
    restServicoTudo(`cob_promessas?select=cliente_id,data_prometida,cumprida,criado_em&tenant_id=eq.${tenantId}`),
    restServicoTudo(`cob_eventos?select=cliente_id,tipo,criado_em,detalhe&tenant_id=eq.${tenantId}` +
      `&tipo=in.(email_enviado,email_simulado,email_teste,whatsapp_enviado,whatsapp_teste,disparo_auto_falha)&criado_em=gte.${desdeEv}`),
    restServicoTudo(`cob_atividades?select=cliente_id&tenant_id=eq.${tenantId}&tipo=eq.disparo_ignorado&criado_em=gte.${meia}`),
    restServicoTudo(`cob_whatsapp_fila?select=cliente_id,status,teste,criado_em&tenant_id=eq.${tenantId}&criado_em=gte.${desdeEv}&status=in.(agendado,pendente,enviando,enviado)`),   // v1.2: 'agendado' = na espera do espaçamento (v2.25.0) — já conta como cobrado hoje
  ]);

  const mails = new Map<string, string[]>(), zaps = new Map<string, string[]>(), nomes = new Map<string, Map<string, string>>();
  const razaoPorId = new Map(clientes.map((c) => [String(c.id), String(c.razao_social || "")]));
  for (const k of contatos) {
    const cid = String(k.cliente_id);
    if (k.tipo === "email") { const v = String(k.valor || "").trim().toLowerCase(); if (v) (mails.get(cid) ?? mails.set(cid, []).get(cid)!).push(v); }
    if (k.tipo === "telefone" && k.whatsapp) { const v = soDigitos(k.valor); if (v) (zaps.get(cid) ?? zaps.set(cid, []).get(cid)!).push(v); }
    const nome = String(k.nome || "").trim();                                    // nome de pessoa (≠ razão social) para a saudação
    if (nome && chaveNome(nome) !== chaveNome(razaoPorId.get(cid))) {
      const m = nomes.get(cid) ?? nomes.set(cid, new Map()).get(cid)!;
      m.set(k.tipo === "email" ? String(k.valor || "").toLowerCase() : soDigitos(k.valor), nome);
    }
  }
  const promPor = new Map<string, Linha>();
  for (const p of promessas) {   // a mais recente de cada cliente (porta de v254UltimaPromessa)
    const cid = String(p.cliente_id), atual = promPor.get(cid);
    if (!p.data_prometida) continue;
    if (!atual || String(p.criado_em || p.data_prometida) > String(atual.criado_em || atual.data_prometida)) promPor.set(cid, p);
  }
  const enviadoHoje = new Set<string>(), testeHoje = new Set<string>(), falhasHoje = new Map<string, number>(), ambiguoHoje = new Set<string>();
  const ultimaReal = new Map<string, string>();   // data (BRT) da última cobrança real de cada cliente
  for (const e of eventos) {
    const cid = String(e.cliente_id), dia = new Date(Date.parse(String(e.criado_em)) - 3 * 3600_000).toISOString().slice(0, 10);
    if (e.tipo === "disparo_auto_falha") {
      if ((e.detalhe as Linha | null)?.teste) continue;   // v1.1: falha ocorrida em teste não conta para o envio real
      if (dia === ctx.hoje) {
        falhasHoje.set(cid, (falhasHoje.get(cid) || 0) + 1);
        if ((e.detalhe as Linha | null)?.ambiguo) ambiguoHoje.add(cid);
      }
      continue;
    }
    if (/_teste$/.test(String(e.tipo))) { if (dia === ctx.hoje) testeHoje.add(cid); continue; }
    if (dia === ctx.hoje) enviadoHoje.add(cid);
    if (!ultimaReal.has(cid) || dia > String(ultimaReal.get(cid))) ultimaReal.set(cid, dia);
  }
  for (const f of filaZap) {
    const cid = String(f.cliente_id), dia = new Date(Date.parse(String(f.criado_em)) - 3 * 3600_000).toISOString().slice(0, 10);
    if (f.teste) { if (dia === ctx.hoje) testeHoje.add(cid); continue; }
    if (dia === ctx.hoje) enviadoHoje.add(cid);
    if (!ultimaReal.has(cid) || dia > String(ultimaReal.get(cid))) ultimaReal.set(cid, dia);
  }
  const ignoradoHoje = new Set(ignorados.map((x) => String(x.cliente_id)));

  const lista: Candidato[] = [];
  for (const c of clientes) {
    const cid = String(c.id);
    if (ignoradoHoje.has(cid)) continue;                                           // "disparo_ignorado" hoje: sai da fila
    const todas = (porCliente.get(cid) || []).slice().sort((a, b) => String(a.data_vencimento).localeCompare(String(b.data_vencimento)));
    const ps = ctx.exigeVinculo ? todas.filter((p) => p.questor_id) : todas;      // v1.4: só boleto com título no Questor
    const fora = ctx.exigeVinculo ? todas.filter((p) => !p.questor_id) : [];
    const vistos = new Set<string>(); let repetido = false;                         // v1.4: mesmo vencimento e valor = boleto repetido
    for (const p of ps) { const k = String(p.data_vencimento) + "|" + Math.round((Number(p.valor_original) || 0) * 100); if (vistos.has(k)) repetido = true; vistos.add(k); }
    const empIds = [...new Set(ps.map((p) => p.empresa_id).filter(Boolean))] as string[];
    const email = String(c.email || "").trim().toLowerCase();
    const emails = [...new Set([...(email ? [email] : []), ...(mails.get(cid) || [])])];
    let total = 0, dias = 0;
    for (const p of ps) {
      total += Number(p.valor_original) || 0;
      dias = Math.max(dias, diasEntre(ctx.hoje, p.data_vencimento));
    }
    const d: Candidato = { clienteId: cid, razaoSocial: String(c.razao_social || ""), forma: String(c.forma_envio || ""), emails,
      whatsapps: [...new Set(zaps.get(cid) || [])], nomes: nomes.get(cid) ?? new Map(), parcelas: ps,
      total: Math.round(total * 100) / 100, diasAtrasoMax: dias, status: "pendente", empresaId: empIds.length === 1 ? empIds[0] : null, fora };
    const prom = promPor.get(cid);
    if (enviadoHoje.has(cid)) d.status = "enviado";
    else if (!ps.length) { d.status = "sem_vinculo"; d.motivo = "só tem boletos vencidos sem título no Questor (fora da cobrança até o diretor decidir)"; }
    else if (ctx.bloqueados.has(cid)) { d.status = "retido"; d.motivo = "não fecha com o Questor (título liquidado no banco, valor divergente ou boleto repetido)"; }
    else if (repetido) { d.status = "retido"; d.motivo = "boletos repetidos (mesmo vencimento e valor) — conferir no Questor"; }
    else if (prom && !prom.cumprida && String(prom.data_prometida) >= ctx.hoje) { d.status = "pausado"; d.motivo = "promessa de pagamento até " + fmtDataBR(String(prom.data_prometida)); }
    else if (ambiguoHoje.has(cid) || (falhasHoje.get(cid) || 0) >= 2) { d.status = "falhou"; d.motivo = "falha de envio hoje — conferir antes de reenviar"; }
    else if (ctx.intervaloDias > 1 && ultimaReal.has(cid) && diasEntre(ctx.hoje, String(ultimaReal.get(cid))) < ctx.intervaloDias) {
      d.status = "intervalo"; d.motivo = `última cobrança em ${fmtDataBR(String(ultimaReal.get(cid)))} (intervalo de ${ctx.intervaloDias} dias)`;
    } else if (testeHoje.has(cid)) d.status = "teste";                              // enviado só em teste: continua pendente para o envio real
    lista.push(d);
  }
  return lista.sort((a, b) => b.total - a.total);
}
// v1.4: data (BRT) de um timestamp ISO
const diaBRT = (iso: string) => new Date(Date.parse(iso) - 3 * 3600_000).toISOString().slice(0, 10);
// v1.4: último dia (antes de hoje) em que a agenda COBROU de verdade pelo menos 20 clientes, e quanto somou
async function ultimoDiaCobrado(tenantId: string, hoje: string): Promise<{ dia: string; total: number; clientes: number } | null> {
  const ex = await restServico(`cob_automacao_execucoes?select=iniciado_em,resumo&tenant_id=eq.${tenantId}&etapa=eq.disparo_auto` +
    `&iniciado_em=gte.${meiaNoiteUTC(somaDias(hoje, -12))}&order=iniciado_em.desc&limit=200`);
  const porDia = new Map<string, { total: number; clientes: number }>();
  for (const e of ex) {
    const rz = (e.resumo ?? {}) as Linha;
    if (rz.modo_envio !== "real" || rz.simulacao || !Array.isArray(rz.envios)) continue;
    const dia = diaBRT(String(e.iniciado_em));
    if (dia >= hoje) continue;
    const env = (rz.envios as Linha[]).filter((x) => (Array.isArray(x.email) && x.email.length) || Number(x.zaps) > 0);
    const a = porDia.get(dia) ?? { total: 0, clientes: 0 };
    a.total += env.reduce((s, x) => s + (Number(x.total) || 0), 0); a.clientes += env.length;
    porDia.set(dia, a);
  }
  const dias = [...porDia.entries()].filter(([, v]) => v.clientes >= 20 && v.total > 0).sort((a, b) => b[0].localeCompare(a[0]));
  return dias.length ? { dia: dias[0][0], total: Math.round(dias[0][1].total * 100) / 100, clientes: dias[0][1].clientes } : null;
}
// desde quando ler os eventos: meia-noite de hoje, ou mais atrás quando há intervalo mínimo entre cobranças
function intervaloDesde(hoje: string, intervaloDias: number): string {
  return meiaNoiteUTC(somaDias(hoje, -Math.max(0, intervaloDias - 1)));
}

function montarBase(d: Candidato, ctx: Contexto): Base {
  const titulos: Titulo[] = d.parcelas.map((p) => {
    const original = Number(p.valor_original) || 0;
    return { documento: p.documento || p.nosso_numero || "—", vencimento: fmtDataBR(p.data_vencimento), original,
      atualizado: ctx.encargos.has(p.id) ? Number(ctx.encargos.get(p.id)) : original };
  });
  const total = Math.round(titulos.reduce((s, t) => s + t.atualizado, 0) * 100) / 100;
  const totalOriginal = Math.round(titulos.reduce((s, t) => s + t.original, 0) * 100) / 100;
  return { titulos, total, totalOriginal, qtd: titulos.length };
}
function pixDoDisparo(d: Candidato, base: Base, emi: Emissora, hoje: string): PixInfo | null {
  try {
    if (!(base.total > 0) || !emi.padrao) return null;   // a chave Pix cadastrada é da conta da empresa padrão
    const txid = "ART" + hoje.replace(/-/g, "") + d.clienteId.replace(/[^A-Za-z0-9]/g, "").slice(0, 10).toUpperCase();
    const codigo = pixPayload(base.total, txid);
    return pixConferir(codigo, base.total) ? null : { codigo, valor: base.total };
  } catch { return null; }
}
const canaisDe = (forma: string) => ({ email: forma !== "whatsapp", whatsapp: forma === "whatsapp" || forma === "ambos" });

// ── envio de UM cliente ──
type Resultado = { clienteId: string; cliente: string; nivel: number; total: number; email: string[]; zaps: number; falhas: string[]; adiado?: string; hora: string; erroEnvio?: boolean };
type Config = { chaveHub: string; teste: { ativo: boolean; email: string; whatsapp: string }; zapOk: boolean; modo: "real" | "teste"; emailAtivo: boolean; whatsAtivo: boolean };

async function registrarEvento(linha: Linha): Promise<void> {
  let erro = "";
  for (let t = 0; t < 3; t++) {
    try { await restServicoEscrever("POST", "cob_eventos", linha); return; } catch (e) { erro = String(e); await esperar(400 * (t + 1)); }
  }
  throw new Error("REGISTRO_FALHOU: " + erro);
}

// falha de envio: o registro é para não repetir tentativa — se ele mesmo falhar, só segue (nada saiu)
async function registrarFalha(linha: Linha): Promise<void> {
  try { await restServicoEscrever("POST", "cob_eventos", linha); } catch (e) { console.warn("falha não registrada:", String(e)); }
}

async function enviarUm(tenantId: string, d: Candidato, ctx: Contexto, cfg: Config): Promise<Resultado> {
  const r: Resultado = { clienteId: d.clienteId, cliente: d.razaoSocial, nivel: 1, total: 0, email: [], zaps: 0, falhas: [], hora: new Date().toISOString() };
  const base = montarBase(d, ctx);
  if (!base.qtd) { r.falhas.push("sem títulos vencidos em aberto"); return r; }
  const emi = emissora(d.empresaId, ctx.empresas);
  const niv = nivelDe(d.diasAtrasoMax, ctx.niveis, ctx.hoje);
  const pix = pixDoDisparo(d, base, emi, ctx.hoje);
  const cob: Cobranca = { razaoSocial: d.razaoSocial, base, niv, emi, pix, hoje: ctx.hoje };
  r.nivel = niv.n; r.total = base.total;
  const canaisCad = canaisDe(d.forma);
  const canais = { email: canaisCad.email && cfg.emailAtivo, whatsapp: canaisCad.whatsapp && cfg.whatsAtivo };   // v1.4: canal pausado pelo diretor
  if (!canais.email && !canais.whatsapp) { r.adiado = "canal de envio pausado pelo diretor (e-mail/WhatsApp)"; return r; }
  const emTeste = cfg.modo === "teste";
  const destinosReais = canais.email ? d.emails : [];
  const zapsReais = canais.whatsapp ? d.whatsapps : [];
  if (canais.email && !destinosReais.length && !zapsReais.length) { r.falhas.push(canais.whatsapp ? "sem e-mail e sem telefone marcado como WhatsApp" : "sem e-mail cadastrado"); return r; }
  if (!canais.email && !zapsReais.length) { r.falhas.push("sem telefone marcado como WhatsApp"); return r; }
  // WhatsApp só com a sessão do artecon-whats conectada: senão a mensagem expiraria sem sair e o cliente
  // constaria como cobrado. Cliente só-WhatsApp fica para a próxima tentativa.
  const zapPode = cfg.zapOk;
  if (!canais.email && !zapPode) { r.adiado = "WhatsApp fora do ar (sessão não conectada)"; return r; }

  const nomeEmail = (dest: string) => d.nomes.get(String(dest || "").toLowerCase()) || "";
  const nomeTel = (tel: string) => d.nomes.get(soDigitos(tel)) || "";
  const tom = "nivel" + niv.n + (base.qtd > 1 ? "_multi" : "_unico");
  let assunto = (emi.padrao ? niv.assunto : niv.assunto.replace(/^Artecon/, emi.curto)) + " — " + (d.razaoSocial || "");
  const destinos = emTeste ? (destinosReais.length && cfg.teste.email ? [cfg.teste.email] : []) : destinosReais;
  if (emTeste) assunto = "[TESTE → " + destinosReais.join(", ") + "] " + assunto;

  // WhatsApp (fila do artecon-whats; só texto — o cartão-imagem do app não é gerado aqui)
  if (zapsReais.length && zapPode) {
    const alvos = emTeste
      ? (cfg.teste.whatsapp ? [{ tel: cfg.teste.whatsapp, orig: zapsReais.join(", "), nome: nomeTel(zapsReais[0]) }] : [])
      : zapsReais.map((t) => ({ tel: t, orig: null as string | null, nome: nomeTel(t) }));
    for (const a of alvos) {
      const prefixo = emTeste ? "[TESTE → " + a.orig + "]\n" : "";
      try {
        if (a.tel.length < 10 || a.tel.length > 13) throw new Error("telefone inválido");
        await restServicoEscrever("POST", "cob_whatsapp_fila", {
          tenant_id: tenantId, cliente_id: d.clienteId, telefone: a.tel, mensagem: prefixo + whatsTexto(cob, a.nome),
          teste: emTeste, destinatario_original: a.orig,
          contexto: { assunto, tom, total: base.total, qtd_parcelas: base.qtd, dias_atraso: d.diasAtrasoMax, automatico: true },
          criado_por: null, ...(d.empresaId ? { empresa_id: d.empresaId } : {}) });
        r.zaps++;
      } catch (e) { r.falhas.push("WhatsApp " + a.tel + ": " + String(e).slice(0, 90)); }
    }
  }

  // e-mail: um por destinatário
  for (const dest of destinos) {
    let html = emailHtml(cob, nomeEmail(emTeste ? destinosReais[0] : dest));
    if (emTeste) html = '<div style="background:#BC151B;color:#fff;padding:10px 14px;font:700 13px Arial;">MENSAGEM DE TESTE — o envio real iria para: ' + esc(destinosReais.join(", ")) + "</div>" + html;
    const env = await enviarEmail(cfg.chaveHub, dest, assunto, html);
    if (!env.ok) {
      r.falhas.push(`${dest} (${env.erro})`);
      r.erroEnvio = true;
      await registrarFalha({ tenant_id: tenantId, cliente_id: d.clienteId, tipo: "disparo_auto_falha", canal: "email",
        detalhe: { destinatario: dest, erro: env.erro, ambiguo: !!env.ambiguo, automatico: true, ...(emTeste ? { teste: true } : {}) }, ...(d.empresaId ? { empresa_id: d.empresaId } : {}) });
      continue;
    }
    r.email.push(dest);
    // o e-mail saiu: se o registro falhar, o cliente seria cobrado de novo — REGISTRO_FALHOU interrompe tudo
    await registrarEvento({ tenant_id: tenantId, cliente_id: d.clienteId, tipo: emTeste ? "email_teste" : "email_enviado", canal: "email",
      detalhe: emTeste ? { assunto, tom, destinatario: dest, teste: true, destinatarios_originais: destinosReais, automatico: true }
        : { assunto, tom, destinatario: dest, automatico: true }, ...(d.empresaId ? { empresa_id: d.empresaId } : {}) });
    await esperar(150);
  }
  if (!r.email.length && !r.zaps && !r.falhas.length) r.falhas.push(emTeste ? "modo de teste sem e-mail/WhatsApp de teste configurado" : "nada para enviar");
  return r;
}

// ── relatório por e-mail ──
const tabela = (cab: string[], linhas: unknown[][]) =>
  `<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-size:13px;"><tr>${cab.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>` +
  linhas.map((l) => `<tr>${l.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("") + "</table>";

async function relatorioEmail(tenantId: string, assunto: string, corpo: string): Promise<void> {
  try {
    const cfg = await restServico(`cob_automacao_config?select=questor_alerta_email&tenant_id=eq.${tenantId}&limit=1`);
    const dest = String(cfg[0]?.questor_alerta_email || "").trim().toLowerCase();
    if (!dest || !dest.endsWith("@artecon.cnt.br")) return;
    const chave = await segredo("mail_hub_key_cobranca");
    if (!chave) return;
    await enviarEmail(chave, dest, assunto, corpo);
  } catch (e) { console.warn("relatório não enviado:", String(e)); }
}
async function registrarExecucao(tenantId: string, status: string, resumo: unknown, erro: string | null, quem: string, iniciadoEm: string) {
  try {
    await restServicoEscrever("POST", "cob_automacao_execucoes", { tenant_id: tenantId, etapa: "disparo_auto", status, origem: "disparo_auto",
      resumo, erro, usuario_email: quem, iniciado_em: iniciadoEm, concluido_em: new Date().toISOString() });
  } catch (e) { console.warn("execução não registrada:", String(e)); }
}

// ── execução ──
type Pedido = { tenantId: string; acao: "disparar" | "simular"; modo: "real" | "teste"; limite: number; quem: string; clienteIds?: string[] };

async function executar(p: Pedido): Promise<Linha> {
  const iniciadoEm = new Date().toISOString(), t0 = Date.now(), hoje = hojeBRT();
  const simular = p.acao === "simular", teste = p.modo === "teste";
  const gates: string[] = [];          // motivos que impedem o envio
  const avisos: string[] = [];

  // políticas e configuração — sem elas, não envia
  let pol: Linha, cfgDb: Linha, empresas: Empresa[];
  try {
    pol = (await restServico(`cob_politicas?select=teste_ativo,teste_email,teste_whatsapp,nivel2_liberado,nivel3_liberado,janela_envio_inicio,janela_envio_fim,whats_pausado_ate&tenant_id=eq.${p.tenantId}&limit=1`))[0];
    cfgDb = (await restServico(`cob_automacao_config?select=disparo_auto_ativo,disparo_lock_ate,disparo_intervalo_dias,questor_api_modo,disparo_pausa_motivo,disparo_pausa_em,disparo_pausa_por,disparo_email_ativo,disparo_whats_ativo,disparo_exige_vinculo,disparo_conferi_em&tenant_id=eq.${p.tenantId}&limit=1`))[0];
    empresas = (await restServico(`cob_empresas?select=id,nome,apelido,assinatura,cnpj,padrao&tenant_id=eq.${p.tenantId}&ativo=is.true`))
      .map((e) => ({ id: String(e.id), nome: String(e.nome || ""), apelido: String(e.apelido || ""), assinatura: String(e.assinatura || ""), cnpj: String(e.cnpj || ""), padrao: !!e.padrao }));
    if (!pol || !cfgDb) throw new Error("política ou configuração do tenant não encontrada");
  } catch (e) {   // G5
    return { ok: false, bloqueado: true, motivo: "não foi possível ler as políticas/configuração — nada foi enviado (" + String(e).slice(0, 120) + ")" };
  }

  const emTesteBanco = !!pol.teste_ativo;      // modo de teste ligado nas Configurações do app: tudo vai para o destino de teste
  const modoEnvio: "real" | "teste" = teste || emTesteBanco ? "teste" : "real";
  const testeCfg = { ativo: modoEnvio === "teste", email: String(pol.teste_email || "").trim().toLowerCase(), whatsapp: soDigitos(pol.teste_whatsapp) };
  const intervaloDias = Math.min(30, Math.max(1, Number(cfgDb.disparo_intervalo_dias) || 1));

  // G0 interruptor
  if (!simular && !teste && !cfgDb.disparo_auto_ativo) {
    const mot = cfgDb.disparo_pausa_motivo ? " — " + String(cfgDb.disparo_pausa_motivo) + (cfgDb.disparo_pausa_por ? " (" + String(cfgDb.disparo_pausa_por) + ")" : "") : "";
    return { ok: true, ignorado: true, motivo: "disparo automático desligado/pausado" + mot };
  }
  // G1 dia útil e janela (simular/teste ignoram: servem para validar a qualquer hora)
  if (!simular && !teste) {
    const dow = diaSemanaBRT();
    if (dow === 0 || dow === 6) gates.push("fim de semana — o disparo automático só roda de segunda a sexta");
    const hm = hhmmBRT(), ini = String(pol.janela_envio_inicio || "08:00").slice(0, 5), fim = String(pol.janela_envio_fim || "20:00").slice(0, 5);
    if (hm < ini || hm > fim) gates.push(`agora são ${hm}, fora da janela de envio (${ini} às ${fim})`);
  }
  // G2 integração em modo fonte
  if (String(cfgDb.questor_api_modo) !== "fonte") gates.push("integração com o Questor não está em modo 'fonte' — a conferência não grava baixas");
  // G3 conferência recente
  const bloqueados = new Set<string>();
  let confIdade = -1, confStatus = "";
  try {
    const ult = await restServico(`cob_automacao_execucoes?select=iniciado_em,concluido_em,status,resumo&tenant_id=eq.${p.tenantId}&etapa=eq.questor_api&order=iniciado_em.desc&limit=1`);
    const ex = ult[0];
    if (!ex) gates.push("nenhuma conferência com o Questor registrada");
    else {
      confStatus = String(ex.status);
      confIdade = Math.round((Date.now() - Date.parse(String(ex.concluido_em || ex.iniciado_em))) / 60000);
      const rz = (ex.resumo ?? {}) as Linha;
      const conf = (rz.conferencia ?? rz.por_empresa) as Linha[] | undefined;
      if (confStatus === "erro") gates.push("a última sincronização com o Questor terminou com erro");
      else if (confIdade > CONFERENCIA_MAX_MIN) gates.push(`a última conferência com o Questor é de ${confIdade} min atrás (limite ${CONFERENCIA_MAX_MIN} min)`);
      else if (!Array.isArray(conf) || !conf.length) gates.push("a última execução não trouxe a conferência por empresa");
      else if (conf.some((c) => !Array.isArray(c.bloquear_clientes))) gates.push("a conferência é anterior à v1.7 (sem a lista de clientes retidos) — aguardando a próxima sincronização");
      else if (conf.some((c) => c.api_anomalia)) gates.push("G9: a lista de títulos que o Questor devolveu veio com queda brusca (vazia ou parcial) — nada é enviado até conferir");
      else {
        for (const c of conf) for (const id of (c.bloquear_clientes as unknown[])) bloqueados.add(String(id));
        // toda empresa ativa com CNPJ do Questor precisa ter sido conferida
        const esperadas = await restServico(`cob_empresas?select=apelido&tenant_id=eq.${p.tenantId}&ativo=is.true&questor_cnpj=not.is.null`);
        if (conf.length < esperadas.length) gates.push(`a conferência cobriu ${conf.length} de ${esperadas.length} empresas`);
      }
    }
  } catch (e) { gates.push("não foi possível ler a conferência com o Questor (" + String(e).slice(0, 100) + ")"); }

  // sessão do WhatsApp
  let zapOk = false, zapStatus = "sem sessão";
  try {
    const s = (await restServico(`cob_whatsapp_sessao?select=status,sinal_em&tenant_id=eq.${p.tenantId}&limit=1`))[0];
    if (s) {
      const idade = s.sinal_em ? (Date.now() - Date.parse(String(s.sinal_em))) / 60000 : 1e9;
      zapStatus = String(s.status) + (idade > SESSAO_ZAP_MAX_MIN ? " (sem sinal há " + (idade > 1e8 ? "muito tempo" : Math.round(idade) + " min") + ")" : "");
      zapOk = s.status === "conectado" && idade <= SESSAO_ZAP_MAX_MIN;
    }
  } catch { zapStatus = "não foi possível ler a sessão"; }
  // v1.2: pausa manual do WhatsApp (ex.: conta suspensa) — não enfileira nada enquanto durar; só-WhatsApp aguarda
  const pausaAte = pol.whats_pausado_ate ? Date.parse(String(pol.whats_pausado_ate)) : 0;
  if (pausaAte > Date.now()) {
    zapOk = false;
    zapStatus += " — PAUSADO até " + new Date(pausaAte).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  // v1.1: central de e-mail (Artecon Mail) — sem ela nada sai; confere antes de montar a fila, sem enviar nada
  const chaveHub = await segredo("mail_hub_key_cobranca");
  const hub = await verificarHub(chaveHub);
  if (!hub.ok) gates.push("a central de e-mail (Artecon Mail) não respondeu — " + hub.erro);

  // valor atualizado (multa e juros): sem a visão, o valor ao cliente ficaria sem encargos — não envia
  const encargos = new Map<string, number>();
  let fila: Candidato[] = [];
  try {
    for (const x of await restServicoTudo(`cob_parcelas_abertas_com_encargos?select=id,valor_atualizado&tenant_id=eq.${p.tenantId}`)) encargos.set(String(x.id), Number(x.valor_atualizado));
    const ctx0: Contexto = { hoje, empresas, niveis: { n2: !!pol.nivel2_liberado, n3: !!pol.nivel3_liberado }, intervaloDias, encargos, bloqueados, exigeVinculo: cfgDb.disparo_exige_vinculo !== false };
    fila = await montarFila(p.tenantId, ctx0);
  } catch (e) { gates.push("não foi possível montar a fila (" + String(e).slice(0, 120) + ")"); }
  const ctx: Contexto = { hoje, empresas, niveis: { n2: !!pol.nivel2_liberado, n3: !!pol.nivel3_liberado }, intervaloDias, encargos, bloqueados, exigeVinculo: cfgDb.disparo_exige_vinculo !== false };

  const por = (s: Candidato["status"]) => fila.filter((x) => x.status === s);
  // G8 (v1.4): salto do saldo — a soma que seria cobrada hoje não pode ficar muito acima do último dia cobrado, a menos que o diretor tenha
  // conferido hoje (botão Retomar com "conferi"). Pega boleto repetido/criado em massa que ninguém viu (09/12: +R$ 111 mil de um dia para o outro).
  if (!simular && modoEnvio === "real" && !gates.length) {   // modo de teste (do pedido OU das Configurações) não passa pelo G8: nada vai a cliente
    try {
      const conferiHoje = cfgDb.disparo_conferi_em ? diaBRT(String(cfgDb.disparo_conferi_em)) === hoje : false;
      const diaTotal = Math.round(fila.filter((x) => x.status === "pendente" || x.status === "teste" || x.status === "enviado").reduce((s, x) => s + x.total, 0) * 100) / 100;
      const ref = await ultimoDiaCobrado(p.tenantId, hoje);
      if (ref && !conferiHoje && diaTotal > ref.total * 1.25 && diaTotal - ref.total > 15_000) {
        const pct = Math.round((diaTotal / ref.total - 1) * 100);
        gates.push(`G8: o saldo a cobrar hoje (${brl(diaTotal)}) está ${pct}% acima do último dia cobrado (${fmtDataBR(ref.dia)}: ${brl(ref.total)}) — nada foi enviado; confira os boletos e retome o envio pela barra do topo ("conferi")`);
        await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${p.tenantId}`,
          { disparo_auto_ativo: false, disparo_pausa_motivo: gates[gates.length - 1].slice(0, 500), disparo_pausa_em: new Date().toISOString(), disparo_pausa_por: "sistema" }).catch(() => {});
      }
    } catch (e) { console.warn("G8 não avaliado:", String(e)); }
  }
  let elegiveis = fila.filter((x) => x.status === "pendente" || x.status === "teste");
  if (p.clienteIds?.length) elegiveis = elegiveis.filter((x) => p.clienteIds!.includes(x.clienteId));   // validação dirigida (teste)
  if (teste && !zapOk) elegiveis = elegiveis.filter((x) => canaisDe(x.forma).email && x.emails.length);    // teste sem WhatsApp: só quem tem e-mail
  const resumoFila = { clientes_com_titulo_vencido: fila.length, elegiveis: elegiveis.length, ja_cobrados_hoje: por("enviado").length,
    retidos_conferencia: por("retido").length, sem_vinculo_clientes: por("sem_vinculo").length,
    fora_cobranca_boletos: fila.reduce((s, x) => s + x.fora.length, 0),
    fora_cobranca_valor: Math.round(fila.reduce((s, x) => s + x.fora.reduce((t, p) => t + (Number(p.valor_original) || 0), 0), 0) * 100) / 100,
    pausados_promessa: por("pausado").length, falha_hoje: por("falhou").length, intervalo: por("intervalo").length,
    por_nivel: [1, 2, 3].map((n) => elegiveis.filter((x) => nivelDe(x.diasAtrasoMax, ctx.niveis, hoje).n === n).length),
    total_elegivel: Math.round(elegiveis.reduce((s, x) => s + x.total, 0) * 100) / 100 };
  const retidos = por("retido").map((x) => ({ cliente: x.razaoSocial, total: x.total, motivo: x.motivo || "" }));
  const foraCobranca = fila.filter((x) => x.fora.length).map((x) => ({ cliente: x.razaoSocial, boletos: x.fora.length,
    valor: Math.round(x.fora.reduce((t, p) => t + (Number(p.valor_original) || 0), 0) * 100) / 100 })).sort((a, b) => b.valor - a.valor);
  const pausados = por("pausado").map((x) => ({ cliente: x.razaoSocial, motivo: x.motivo }));

  const base: Linha = { modo_envio: modoEnvio, simulacao: simular, hoje, hora_brt: hhmmBRT(), gates, conferencia: { idade_min: confIdade, status: confStatus, clientes_retidos: bloqueados.size },
    whatsapp: { sessao: zapStatus, pode_enfileirar: zapOk }, email_hub: { ok: hub.ok, erro: hub.erro ?? null }, fila: resumoFila, intervalo_dias: intervaloDias };

  if (simular) {
    return { ok: true, ...base, retidos, pausados, fora_cobranca: foraCobranca.slice(0, 100),
      amostra: elegiveis.slice(0, 15).map((x) => ({ cliente: x.razaoSocial, nivel: nivelDe(x.diasAtrasoMax, ctx.niveis, hoje).n, total: x.total, parcelas: x.parcelas.length,
        canais: x.forma || "email", emails: x.emails.length, whatsapps: x.whatsapps.length })) };
  }

  // bloqueado: registra UMA vez por dia (e avisa por e-mail), sem enviar nada
  if (gates.length) {
    const jaHoje = await restServico(`cob_automacao_execucoes?select=id&tenant_id=eq.${p.tenantId}&etapa=eq.disparo_auto&status=eq.atencao&iniciado_em=gte.${meiaNoiteUTC(hoje)}&limit=1`).catch(() => []);
    if (!jaHoje.length && elegiveis.length) {
      await registrarExecucao(p.tenantId, "atencao", { ...base, bloqueado: true }, "disparo não realizado: " + gates.join(" · "), p.quem, iniciadoEm);
      await relatorioEmail(p.tenantId, "Cobrança Pro · disparo automático NÃO realizado hoje",
        `<p>O disparo automático das ${hhmmBRT()} (Brasília) <b>não enviou nenhuma cobrança</b>:</p><ul>${gates.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>` +
        `<p>${elegiveis.length} cliente(s) aguardavam cobrança. As próximas tentativas seguem até o fim da janela; se o motivo persistir, a cobrança do dia pode ser feita manualmente pela Rotina (Passo 3).</p>`);
    }
    return { ok: true, bloqueado: true, ...base };
  }
  if (!elegiveis.length) return { ok: true, nada_a_enviar: true, ...base, retidos, pausados };
  if (modoEnvio === "teste" && !testeCfg.email) return { ok: false, erro: "modo de teste sem e-mail de teste configurado (Configurações)", ...base };

  // trava de concorrência (G6)
  const agoraIso = new Date().toISOString();
  const lock = await restServicoEscrever("PATCH",
    `cob_automacao_config?tenant_id=eq.${p.tenantId}&or=(disparo_lock_ate.is.null,disparo_lock_ate.lt.${encodeURIComponent(agoraIso)})`,
    { disparo_lock_ate: new Date(Date.now() + LOCK_MIN * 60_000).toISOString() });
  if (!lock.length) return { ok: true, ocupado: true, motivo: "outra execução do disparo está em andamento", ...base };

  const resultados: Resultado[] = [];
  let erroFatal = "";
  try {
    if (!chaveHub) throw new Error("chave do hub de e-mail não encontrada no cofre");
    const cfg: Config = { chaveHub, teste: testeCfg, zapOk, modo: modoEnvio, emailAtivo: cfgDb.disparo_email_ativo !== false, whatsAtivo: cfgDb.disparo_whats_ativo !== false };
    let falhasSeguidas = 0;   // v1.1 disjuntor: 3 falhas de envio seguidas = central instável, para a execução
    for (const d of elegiveis.slice(0, p.limite)) {
      if (Date.now() - t0 > ORCAMENTO_MS) { avisos.push("orçamento de tempo da execução esgotado — o restante segue na próxima tentativa"); break; }
      if (falhasSeguidas >= 3) { avisos.push("3 falhas de envio seguidas — execução interrompida (central de e-mail instável?); o restante segue na próxima tentativa"); break; }
      try { resultados.push(await enviarUm(p.tenantId, d, ctx, cfg)); }
      catch (e) {
        if (String(e).startsWith("Error: REGISTRO_FALHOU") || String(e).includes("REGISTRO_FALHOU")) {
          // o e-mail saiu mas o registro não: desliga o interruptor para não cobrar de novo e avisa
          erroFatal = "o e-mail de " + d.razaoSocial + " SAIU, mas o registro no histórico falhou — disparo automático DESLIGADO por segurança (" + String(e).slice(0, 160) + ")";
          await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${p.tenantId}`, { disparo_auto_ativo: false }).catch(() => {});
          break;
        }
        resultados.push({ clienteId: d.clienteId, cliente: d.razaoSocial, nivel: 1, total: d.total, email: [], zaps: 0, falhas: ["erro inesperado: " + String(e).slice(0, 120)], hora: new Date().toISOString(), erroEnvio: true });
      }
      const ult = resultados[resultados.length - 1];
      falhasSeguidas = ult && ult.erroEnvio && !ult.email.length && !ult.zaps ? falhasSeguidas + 1 : 0;
    }
  } catch (e) { erroFatal = String(e).slice(0, 200); }
  finally { await restServicoEscrever("PATCH", `cob_automacao_config?tenant_id=eq.${p.tenantId}`, { disparo_lock_ate: null }).catch(() => {}); }

  const enviados = resultados.filter((r) => r.email.length || r.zaps);
  const adiados = resultados.filter((r) => r.adiado);
  const comFalha = resultados.filter((r) => r.falhas.length);
  const resumo = { ...base, avisos, processados: resultados.length, enviados: enviados.length,
    emails: enviados.reduce((s, r) => s + r.email.length, 0), whatsapps_na_fila: enviados.reduce((s, r) => s + r.zaps, 0),
    valor_cobrado: Math.round(enviados.reduce((s, r) => s + r.total, 0) * 100) / 100,
    adiados_whatsapp: adiados.length, com_falha: comFalha.length, duracao_ms: Date.now() - t0,
    envios: resultados.slice(0, 200).map((r) => ({ cliente: r.cliente, nivel: r.nivel, total: r.total, email: r.email, zaps: r.zaps, falhas: r.falhas, adiado: r.adiado, hora: r.hora })) };
  const status = erroFatal ? "erro" : (comFalha.length || adiados.length || avisos.length ? "atencao" : "ok");
  await registrarExecucao(p.tenantId, status, resumo, erroFatal || null, p.quem, iniciadoEm);

  if (!teste && (enviados.length || erroFatal || comFalha.length)) {
    const restantes = elegiveis.length - resultados.length;
    await relatorioEmail(p.tenantId, `Cobrança Pro · disparo automático: ${enviados.length} cliente(s) cobrado(s)` + (erroFatal ? " — ATENÇÃO" : ""),
      (erroFatal ? `<p style="color:#B13437;"><b>${esc(erroFatal)}</b></p>` : "") +
      `<p>Disparo das ${hhmmBRT()} (Brasília)${modoEnvio === "teste" ? " <b>em MODO DE TESTE (nada foi para clientes)</b>" : ""}: <b>${enviados.length}</b> cliente(s) cobrado(s), ` +
      `${resumo.emails} e-mail(s), ${resumo.whatsapps_na_fila} WhatsApp na fila, ${brl(resumo.valor_cobrado)} em aberto. ` +
      `Conferência com o Questor de ${confIdade} min atrás.</p>` +
      (restantes > 0 ? `<p>${restantes} cliente(s) ainda pendentes — seguem nas próximas tentativas.</p>` : "") +
      `<p>WhatsApp: sessão <b>${esc(zapStatus)}</b>${zapOk ? "" : " — mensagens de WhatsApp NÃO foram enfileiradas; clientes só-WhatsApp aguardam a reconexão"}.</p>` +
      (enviados.length ? "<h4>Cobranças enviadas</h4>" + tabela(["Hora (BRT)", "Cliente", "Nível", "Valor", "E-mails", "WhatsApp"],
        enviados.slice(0, 100).map((r) => [new Date(Date.parse(r.hora) - 3 * 3600_000).toISOString().slice(11, 16), r.cliente, r.nivel, brl(r.total), r.email.join(", "), r.zaps])) : "") +
      (adiados.length ? `<h4>Adiados (WhatsApp fora do ar) — ${adiados.length}</h4>` + tabela(["Cliente", "Valor"], adiados.slice(0, 60).map((r) => [r.cliente, brl(r.total)])) : "") +
      (comFalha.length ? `<h4>Com falha — ${comFalha.length}</h4>` + tabela(["Cliente", "Falha"], comFalha.slice(0, 60).map((r) => [r.cliente, r.falhas.join(" | ")])) : "") +
      (retidos.length ? `<h4>Retidos — ${retidos.length}</h4>` + tabela(["Cliente", "Saldo", "Motivo"], retidos.slice(0, 60).map((x) => [x.cliente, brl(x.total), x.motivo])) +
        "<p>Esses clientes não são cobrados automaticamente até o quadro fechar (veja o relatório do que não fecha).</p>" : "") +
      (foraCobranca.length ? `<h4>Boletos FORA da cobrança (sem título no Questor) — ${resumoFila.fora_cobranca_boletos} boleto(s), ${brl(resumoFila.fora_cobranca_valor)}</h4>` +
        tabela(["Cliente", "Boletos", "Valor"], foraCobranca.slice(0, 60).map((x) => [x.cliente, x.boletos, brl(x.valor)])) +
        "<p>Não entram na mensagem nem no saldo cobrado. O diretor decide o que fazer com eles (conferir no Questor, baixar ou cancelar no app).</p>" : "") +
      (pausados.length ? `<h4>Pausados por promessa de pagamento — ${pausados.length}</h4>` + tabela(["Cliente", "Motivo"], pausados.slice(0, 60).map((x) => [x.cliente, x.motivo])) : ""));
  }
  return { ok: !erroFatal, erro: erroFatal || undefined, ...resumo, envios: undefined, resultados: resultados.slice(0, 50) };
}

// ── servidor ──
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return resposta({ ok: false, erro: "método não permitido" }, 405);
  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return resposta({ ok: false, erro: "sem token" }, 401);
    const p = await req.json().catch(() => ({})) as Linha;
    const acao = String(p.acao || "");
    const tenantId = String(p.tenant_id || "");
    if (!/^[0-9a-f-]{36}$/.test(tenantId)) return resposta({ ok: false, erro: "tenant inválido" }, 400);
    if (acao !== "disparar" && acao !== "simular") return resposta({ ok: false, erro: "ação inválida (use disparar ou simular)" }, 400);
    const teste = p.modo === "teste";

    let quem = "";
    const cronToken = req.headers.get("x-cron-token") || "";
    if (cronToken) {   // agenda do banco
      const esperado = await segredo("questor_cron_token");
      if (!esperado || cronToken !== esperado) return resposta({ ok: false, erro: "token da agenda inválido" }, 401);
      quem = "agenda";
    } else {           // usuário logado: só o diretor, e só para simular ou testar
      const u = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON, Authorization: `Bearer ${token}` } });
      if (!u.ok) return resposta({ ok: false, erro: "usuário não autenticado" }, 401);
      const usuario = await u.json();
      quem = String(usuario?.email || "").trim().toLowerCase();
      const vinc = await restUsuario(token, `cob_usuarios_tenants?select=perfil&tenant_id=eq.${tenantId}&usuario_id=eq.${usuario.id}&ativo=eq.true&limit=1`);
      if (!Array.isArray(vinc) || !vinc.length) return resposta({ ok: false, erro: "sem acesso a este tenant" }, 403);
      if (String(vinc[0].perfil || "") !== "diretor") return resposta({ ok: false, erro: "permitido só ao diretor" }, 403);
      if (acao === "disparar" && !teste) return resposta({ ok: false, erro: "o disparo real é feito pela agenda; manualmente só em modo de teste" }, 403);
    }
    const lim = Number(p.limite);
    const limite = Math.max(1, Math.min(teste ? LIMITE_TESTE_MAX : LIMITE_MAX, Number.isFinite(lim) && lim > 0 ? Math.floor(lim) : (teste ? LIMITE_TESTE_PADRAO : LIMITE_PADRAO)));
    const clienteIds = Array.isArray(p.cliente_ids) ? (p.cliente_ids as unknown[]).map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 10) : undefined;
    const r = await executar({ tenantId, acao, modo: teste ? "teste" : "real", limite, quem, clienteIds });
    return resposta(r);
  } catch (e) {
    console.error("cobranca-disparo:", String(e));
    return resposta({ ok: false, erro: String(e).slice(0, 300) }, 500);
  }
});
