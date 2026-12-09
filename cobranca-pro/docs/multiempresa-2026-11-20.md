# Multiempresa + integração Questor Negócio — plano aprovado (20/11/2026)

> **CORTE CONCLUÍDO em 21/11/2026, 14:27 — fonte única LIGADA e primeira sincronização validada:**
> 25 baixas aplicadas (R$ 17.622,24; incluía 2 títulos vencidos já pagos no banco), 42 títulos novos
> importados (R$ 65.397,96), 15 clientes novos, 228 títulos adotaram o id da API, 0 erros. Validado
> também: captura agendada (pg_cron) funcionando, alerta por e-mail funcionando, e a agenda
> NÃO consegue acionar a fonte única (403 — só o diretor pelo app). O .CRT e o relatório do Questor
> instalado agora são contingência. Pendência operacional: as baixas contínuas dependem do diretor clicar
> "Sincronizar agora" — avaliar estender a agenda para sincronizar quando o modo for 'fonte'.
>
> **Horários definidos pelo usuário (21/11, v2.23.2 + questor-sync v1.5):** captura 10:00 e 16:00 (Brasília),
> sem e-mail; alerta diário 10:30 (ação 'alertar' — e-mail só se houver risco/erro, destino
> cob_automacao_config.questor_alerta_email); janela de envio mantida 08:00–20:00; aviso a vencer = 5 dias
> (o duplo aviso automático 5+1 dia é a v2.24, a fazer); robô do ARTEAPP01 "desativado até segunda ordem" —
> pelo app ficou 1×/dia às 03:00, e a desativação total é no servidor (Agendador de Tarefas → desabilitar
> "Artecon Robo Cobranca" + fechar o vigia). Obs.: todas as empresas do grupo usam o mesmo banco (Sicredi).
>
> **01/12 (v2.23.3 + questor-sync v1.6, pedido do usuário — "saldo não bate"):** a agenda passou a
> SINCRONIZAR de hora em hora (08:00–20:00 de Brasília; `questor-sincronizacao-horaria`, que substituiu a
> captura 10:00/16:00) — ela grava SÓ com o modo 'fonte' ligado pelo diretor (em 'paralelo' só confere); após
> cada sincronização a função confere de novo e manda por e-mail o RELATÓRIO DETALHADO do que não fecha
> (liquidado×aberto, divergência de valor, só na API, só no app — título a título, até 60 por categoria),
> com trava de repetição (`cob_automacao_config.questor_alerta_hash`: e-mail só quando o quadro muda).
> O alerta diário das 10:30 continua. Causa do "saldo não bate" de 01/12: 10 dias sem sincronizar (resolvido
> pela agenda horária) + ~157 títulos abertos só no app que a API não conhece (21 vencidos antes da janela de
> 400 dias; o restante é histórico sem boleto no Questor Negócio) + divergências de valor (encargos no
> ValorRestante da API) — tudo agora listado no relatório.

**Status (20/11/2026, madrugada): v2.19.0 → v2.21.0 CONCLUÍDAS E PUBLICADAS.** v2.20.0 (PR #17) e
v2.21.0 (PR #18) mescladas na main; GitHub Pages conferido servindo a v2.21.0. Todas as migrations aplicadas
no banco na ordem segura: v2.19.0, v2.20.0 (view), v2.21.0 parte A (antes do merge) e parte B
(`migration_v2_21_1`, depois do Pages servir a v2.21.0) — a unicidade do nosso número agora é por empresa.
Se alguém estava com o app aberto na v2.20 durante a troca, basta recarregar a página (F5).
**Próximos passos:** cadastrar as demais empresas em Sistema → Empresas e, com a chave x-api-key no Vault,
começar a v2.22.0 (integração Questor Negócio em modo paralelo).
Apresentação visual (mockups e tabelas): artefato no Claude — https://claude.ai/artifact/2sgN2wEk2EYyH2HzMgKnQU

## Decisões do usuário
1. **4 empresas do mesmo grupo**, com cadastro **aberto** (pode passar de 4). Cadastro na aba Sistema, depois.
2. Boletos vêm do Questor; a captura muda para a **API do Questor Negócio** (coleção oficial analisada,
   https://documenter.getpostman.com/view/2374833/2s93mAVLCQ).
3. O **mesmo cliente pode ser cobrado por mais de uma empresa** → cadastro de clientes continua único (tenant).
4. **Envio compartilhado**: mesmo número de WhatsApp e mesmo e-mail; muda só a assinatura da empresa dona do boleto.
5. **Todos os usuários veem todas as empresas** (sem restrição por empresa).
6. **Juros, multa e níveis 1/2/3 iguais** para todas (cob_politicas segue por tenant).
7. Conta do Questor Negócio: `arteconartes.questornegocio.com.br` — **uma conta só** para o grupo (confirmado);
   o **retorno bancário é processado dentro do Questor Negócio** (confirmado) → o .CRT pode sair do fluxo do app
   no corte; **não há ambiente de testes** → a v2.22.0 roda obrigatoriamente em modo paralelo antes do corte.

## Desenho
- **Um tenant só** (Grupo Artecon). Nível novo `cob_empresas` + `empresa_id` nas tabelas operacionais
  (parcelas, pagamentos, conciliações, confrontos, fila de envios, fila WhatsApp, eventos).
- Compartilhado (fica no tenant): clientes e contatos, templates, filas/sessão de envio, usuários, políticas,
  feriados, índices, auditoria.
- Seletor "Todas / empresa" no topo do app (lembrado por usuário); "Todas" = consolidado com quebra por empresa.
- Nosso número passa a ser único **por empresa** — mas só na v2.21.0 (ver aviso abaixo).

## ⚠ Aviso de sequência (não quebrar o app)
O app faz `upsert` com `onConflict: 'tenant_id,nosso_numero'` em `cob_parcelas`
(importações, boleto manual — index.html ~5601, 5609, 9915, 9919). O índice único
`cob_parcelas_tenant_id_nosso_numero_key` **não pode ser trocado antes** do app passar a enviar
`empresa_id` nesses upserts. A troca para `(tenant_id, empresa_id, nosso_numero)` acontece na
**v2.21.0**, migration + app juntos. A v2.19.0 de propósito não mexe nesse índice.

## Etapas
| Versão | Entrega | Situação |
|---|---|---|
| v2.19.0 | Banco: `cob_empresas` (com `padrao`, `questor_cnpj`), `empresa_id` + backfill para a Artecon, gatilho da empresa padrão no insert, trava de troca de empresa (diretor/robô), índices, `cob_parcelas.questor_id` | **concluída — aplicada no banco em 20/11** |
| v2.20.0 | App: tela Sistema → Empresas do grupo (só diretor), seletor "Todas as empresas" no topo (lembrado por usuário), filtro por empresa no Painel e em Conferir → Parcelas (com etiqueta), variáveis `{{empresa_cobradora}}`/`{{empresa_cnpj}}` nos modelos; migration `v2_20_0_view_empresa.sql` (view do Painel com `empresa_id`, security_invoker preservado) | **banco aplicado; app pronto — publicar `index.html`** |
| v2.21.0 | Importações lançam na empresa do seletor (senão a padrão); boleto manual com empresa na confirmação e checagem de duplicidade por empresa; Relatórios (4 abas) seguem o seletor; Painel em "Todas" com quebra por empresa; mensagens (e-mail, WhatsApp, cartão) assinadas pela empresa dona dos boletos (`v2210Emissora`; mista = padrão; Pix e logotipo só da padrão); índice do nosso número por empresa em 2 partes (A antes do merge — aplicada; B depois — `migration_v2_21_1`) | **concluída — publicada em 20/11 (PR #18), partes A e B aplicadas** |
| v2.22.0 | Integração Questor Negócio em **modo paralelo**: Edge Function `questor-sync` (publicada no Supabase) autentica com a chave do cofre (`segredo_servico('questor_api_key')`), lê títulos (janela −400d/+60d) e baixas (7d) por empresa (`questor_cnpj`) e compara com o app **sem gravar nada** — resumo por empresa (só na API, API liquidada × app aberta, divergência de valor, baixas) na tela Empresas e nas execuções (etapa/origem `questor_api`). Botões (só diretor): Testar conexão, Importar estabelecimentos (vincula CNPJs), Capturar agora. Migration `v2_22_0_questor_api.sql` aplicada (origem nova + chaves `questor_api_key`/`questor_api_url` na lista do cofre — registrar no artecon-supabase/docs/DECISOES.md). **Falta: o usuário cadastrar o segredo `questor_api_key` no Vault** (Dashboard → Integrations → Vault) | **publicada em 20/11 (PR #19); aguardando a chave no Vault** |
| v2.23.0 | **Fonte única com interruptor** (`cob_automacao_config.questor_api_modo`, padrão `paralelo`; só diretor liga via RPC `cob_questor_modo_set`, confirmando "FONTE"): ação `sincronizar` da `questor-sync` grava títulos novos (origem `questor_api`, cria cliente pelo CNPJ), adota o id da API nos títulos do CSV/remessa e aplica baixas (aberta liquidada na API → `cob_pagamentos` forma `boleto` + `paga`; estornadas puladas — v2.18); ação `boleto_pdf` → botão **2ª via (PDF)** em Conferir → Parcelas (boletos com `questor_id`). Migration `v2_23_0_questor_fonte.sql` aplicada. **Ligar a fonte só depois do paralelo rodar sem divergências.** Fora do escopo por limite externo: anexar o PDF no e-mail/WhatsApp (o hub de e-mail e o serviço artecon-whats não aceitam anexo PDF hoje) e agendamento automático (opções: robô chama a função com o token dele, ou pg_cron+pg_net com chave de serviço no Vault) | **concluída e publicada; interruptor em `paralelo`** |
| v2.23.0 | Corte: API vira a fonte (captura, baixas automáticas, 2ª via em PDF nos envios); relatório do Questor instalado e .CRT viram contingência; robô aposentado aos poucos | a fazer |

## API Questor Negócio — resumo do que importa
- Base: `https://arteconartes.questornegocio.com.br`. Autenticação: `GET /api/v1/Autenticacao/Autenticar`
  com header `x-api-key` → token JWT usado como `Authorization: Bearer`. Paginação `Pagina`/`QuantidadePagina`
  (máx. 500); envelope `{Sucesso, Dados, Erros[{Codigo, Descricao, Correcao}]}`.
- **A chave x-api-key vai para o Vault do Supabase** (mesmo caminho das chaves de e-mail, `segredo_servico`).
  Nunca no `index.html`, nunca em commit, nunca em mensagem.
- Endpoints que vamos usar:
  - `GET /api/v1/Estabelecimento` — estabelecimentos da conta → vínculo com `cob_empresas.questor_cnpj`.
  - `GET /api/v1/ContaReceber/ConsultarContasReceber?EstabelecimentosInscricaoFederal=…&DataVencimentoInicial=…&DataVencimentoFinal=…`
    — títulos com `Id`/`IntegracaoId`, `Valor`, `ValorRestante`, `DataVencimento`, `Parcela`, `DocumentoFiscal`,
    `NossoNumeroGeracao`/`NossoNumeroRetorno`, `ConvenioBoleto`, `SituacaoBoleto`
    (0 Salvo | 1 Falha | 2 Emitido | 3 Rejeitado | 4 Registrado | 5 Liquidado | 6 Baixado | 99 Sem Boleto),
    `EstabelecimentoInscricaoFederal` e o objeto `Pessoa` (CNPJ/CPF, razão social, contatos com e-mail/celular
    e marca "EnviaBoleto").
  - `GET /api/v1/ContaReceber/ConsultarBaixaContasReceber?…DataLancamentoInicial=…` — baixas
    (`ContaReceberId`, `BaixaArquivoRetorno`, `BaixaInternetBanking`, `ConvenioBoleto`) → pagamentos conciliados.
  - `GET /api/v1/ContaReceberVencidos/ConsultarPorEstabelecimento` — vencidos → confronto diário/níveis.
  - `POST /api/v1/Boleto/ConsultarParcelaAberta` — parcelas em aberto de um cliente (consulta pontual).
  - `POST /api/v1/Boleto/ReimprimirBoletoParcela` — **PDF da 2ª via em base64** → anexo no e-mail / arquivo no WhatsApp.
  - `GET /api/v1/Pessoa` — conferência de cadastro/contatos.
- De→para: `EstabelecimentoInscricaoFederal` → `empresa_id` (via `cob_empresas.questor_cnpj`);
  `Id`/`IntegracaoId` do título → `cob_parcelas.questor_id` (chave do upsert); `SituacaoBoleto` Falha/Rejeitado →
  aba Erros; baixas → `cob_pagamentos` respeitando o estorno da v2.18 (item `ignorada` não baixa de novo).
- Captura pode rodar em **Edge Function agendada do Supabase** (sem depender do ARTEAPP01), registrando em
  `cob_automacao_execucoes` para o painel.

## v2.20.0 — limites de propósito (para a v2.21.0)
- O seletor filtra **Painel** (títulos, recebimentos, envios do dia) e **Conferir → Parcelas**. Rotina (passos 1–5),
  filas de envio/ligação (RPCs `cob_fila_disparos_email` etc.), relatórios, confronto e robô continuam "todas" —
  o Painel avisa ao lado do carimbo de atualização.
- `{{empresa_cobradora}}`/`{{empresa_cnpj}}` valem nos **modelos personalizados** (`aplicarVariaveis`); os layouts
  fixos de e-mail/WhatsApp (v2.9.7/v2.10.0) seguem assinando "Artecon Artes Contábeis" — hoje todos os boletos
  são da Artecon; a troca entra na v2.21.0, quando os disparos saem separados por empresa.
- Empresa do disparo: resolvida em `v297Titulos` (parcelas do cliente); carteira mista = assinatura da padrão.

## v2.24.0 (03/12/2026) — disparo automático das cobranças
Pedido do usuário: "envio automático às 10h, depois de ter conferido com o Questor, de hora em hora inclusive às 10h".
- **Fluxo**: a sincronização horária (`questor-sincronizacao-horaria`, 08–20h) conferiu com o Questor às 10:00 →
  `questor-sync` v1.7 grava em `resumo.conferencia[]` a lista `bloquear_clientes` (clientes cujo título está liquidado no
  banco mas aberto no app, ou com valor divergente) → a agenda `cobranca-disparo-automatico` (`5,20,35,50 13-14 * * 1-5`
  UTC = 10:05–11:50 Brasília, dias úteis) chama a Edge Function `cobranca-disparo` (`acao:'disparar'`).
- **Travas** (em dúvida, não envia): G0 interruptor `cob_automacao_config.disparo_auto_ativo` (nasce **false**; só o
  diretor liga — RPC `cob_disparo_auto_set`, botão em Sistema → Empresas); G1 dia útil + janela de envio das
  Configurações; G2 `questor_api_modo='fonte'`; G3 conferência ≤ 75 min, sem erro, com `bloquear_clientes` de todas as
  empresas ativas; G4 clientes retidos não são cobrados; G5 falha ao ler políticas → não envia; G6 trava de concorrência
  (`disparo_lock_ate`) + orçamento de 100 s por execução + limite de 30 clientes por rodada (máx. 200); G7 (v1.1) a central
  de e-mail precisa responder à verificação antes de qualquer envio; 3 falhas de envio seguidas interrompem a rodada.
- **Regras do Passo 3 portadas**: `nao_notificar`, vencidos em aberto, já cobrado hoje, `disparo_ignorado`, promessa em
  aberto pausa, `forma_envio` (email/whatsapp/ambos), todos os e-mails ativos, nomes de contato, níveis 1/2/3 (2/3 só se
  liberados), valor atualizado (view `cob_parcelas_abertas_com_encargos`), Pix copia e cola (só empresa padrão; **sem QR**),
  emissora por empresa. Intervalo mínimo entre cobranças: `disparo_intervalo_dias` (1–30; RPC `cob_disparo_intervalo_set`).
- **WhatsApp**: só entra na fila `cob_whatsapp_fila` com a sessão `conectado` e sinal ≤ 5 min; texto apenas (sem o cartão
  em imagem). Cliente só-WhatsApp com a sessão fora do ar fica "adiado" (não é dado como cobrado). 'Ambos' sai só por e-mail.
- **Falhas**: eventos `disparo_auto_falha`; ≥ 2 falhas ou qualquer falha ambígua (timeout/queda) no dia → cliente fica
  "falhou" (sem reenvio automático — conferir). Falha registrada em teste leva `detalhe.teste=true` e não conta no real.
  Se o e-mail sair e o registro em `cob_eventos` falhar → o interruptor se desliga sozinho e avisa por e-mail.
- **Relatório**: cada rodada real registra `cob_automacao_execucoes` (etapa/origem `disparo_auto`, `resumo.envios[]` com
  data/hora de cada envio) e manda e-mail a `questor_alerta_email` (só @artecon.cnt.br). Rodada bloqueada registra UMA
  execução `atencao` por dia.
- **Validação**: `acao:'simular'` (qualquer hora, não envia) e `acao:'disparar', modo:'teste', limite:N` (só para o e-mail/
  WhatsApp de teste); o diretor logado pode ambos pelo botão **🔎 Simular**; o disparo real só pela agenda.
- **Pendências**: (1) ~~em 03/12 a central de e-mail `tjnqloycikukvvnconqn.supabase.co` não resolve no DNS~~ — **resolvido em 08/12/2026:
  era endereço desatualizado, ver seção "08/12/2026" abaixo** (projeto
  pausado/removido/fora da conta?) — afeta TODOS os e-mails do app (mail-proxy, alertas, disparo); o teste ponta a ponta
  do layout do e-mail ficou pendente; (2) reconectar a sessão do WhatsApp (QR) no artecon-whats; (3) decidir intervalo
  (1 = diário, como no manual); (4) feriados não são tratados (só seg–sex); (5) aviso automático de boleto a vencer
  (5 e 1 dia) = próxima versão; (6) anexo do PDF (2ª via) no e-mail/WhatsApp; (7) nota: o arquivo local usa o regex
  `/[\u0300-\u036f]/g` e a cópia publicada traz os caracteres literais (equivalentes).

## v2.25.0 (03/12/2026) — WhatsApp espaçado, boletos por cliente e boletos futuros

**WhatsApp anti-spam.** O serviço `artecon-whats` (ARTEAPP01) manda sozinho o que está `pendente` em `cob_whatsapp_fila`; em 02/12 ele
espaçava só 25–60 s entre mensagens (medido nas linhas enviadas) e o app/disparo enfileirava tudo de uma vez. Como o serviço não é
alterável daqui, o espaçamento ficou no banco: gatilho `cob_whats_agendar` (toda mensagem nova nasce `agendado`) + `cob_whats_gotejar()`
no pg_cron (`cobranca-whats-gotejar`, `* * * * *`), que libera uma por vez. Regras: intervalo sorteado (padrão 1–3 min, em minutos
inteiros porque o cron roda por minuto), janela `janela_envio_inicio/fim`, limite diário (200; só mensagens reais), sessão `conectado`
com sinal < 5 min, uma de cada vez (pendente/enviando há < 10 min conta como "com o serviço"), vencimento no fim do dia (`expirado`).
Propostas fica fora (tem `prop_whats_gotejar` próprio) — exceto em pausa. **Pausa manual** `whats_pausado_ate` (RPC `cob_whats_pausar`,
só diretor): para conta suspensa/restrita pelo WhatsApp; o disparo automático também a respeita (`cobranca-disparo` v1.2: canal fora do ar).
Efeito colateral intencional: as 27 mensagens `pendente` de 02/12 (venceram no fim do dia) viraram `expirado` na primeira rodada.
Ao ligar o disparo automático com muitos clientes, o envio de WhatsApp leva horas (≈ 2 min por mensagem em média) — ajuste o
intervalo em Configurações se precisar de mais vazão (e lembre: ritmo maior = mais risco de restrição).

**Relatórios.** Nova aba *Por cliente* (cada cliente com todos os boletos, vencidos e a vencer, subtotal e CSV) e atalhos
Vencidos / A vencer / Vencem hoje / Vencem em 7 dias em *Boletos em aberto*. **Painel:** *Ver boletos futuros* (horizonte 7–90 dias ou
todos). A view `cob_parcelas_abertas_com_encargos` só traz parcelas vencidas; os futuros vêm direto de `cob_parcelas` (valor original,
sem encargos). Em 03/12: 204 boletos vencidos (R$ 235,8 mil original) e 253 a vencer (R$ 545,8 mil).

## Pendências (do usuário)
- Nome, CNPJ e apelido das outras 3+ empresas (cadastro será feito na tela da v2.20.0).
- Convênio bancário de cada empresa (para a detecção na transição).
- Chave x-api-key → direto no Vault quando a v2.22.0 for começar (nunca em texto aberto).

## Varredura de bugs — 03/12/2026
- **Corrigido (banco):** a falha de envio do WhatsApp voltava direto para `pendente` (furava o espaçamento) → agora volta para `agendado`; `prop_whats_cancelar` e `prop_assinatura_fecha_canais` não cancelavam mensagem `agendado`; mensagens da Agenda (`contexto.origem='agenda'`) ficavam presas à janela de envio → isentas, como as de Propostas (exceto durante a pausa manual). Detalhes na seção 6 de `migration_v2_25_0_whatsapp_espacado.sql`.
- **Corrigido (Edge Function `questor-sync` v1.8, publicada como versão 9):** o casamento do cliente pelo documento comparava a string inteira; a API manda o CPF/CNPJ com zeros à esquerda (`00959061932`) e os cadastros antigos (CSV/Excel) guardam sem eles (`959061932`) → cada título em aberto desses clientes criava um **cliente duplicado**, sem contatos. Agora compara sem zeros à esquerda e, havendo dois, prefere o cadastro mais antigo.
- **Unificado em 03/12/2026 (a pedido do usuário):** os 49 pares de clientes duplicados (criados antes da v1.8) foram unificados numa transação única pelo `execute_sql`: 62 parcelas e 3 eventos passaram do cadastro novo (vazio, sem contatos) para o antigo (com contatos, códigos legados e histórico), o CNPJ do antigo foi padronizado para o formato completo da API (com zeros à esquerda) e os 49 cadastros novos foram removidos. Cópia para desfazer: esquema `backup_unificacao_20261203` (`clientes_removidos` com a linha inteira, `clientes_cnpj_antes`, `parcelas_movidas`, `eventos_movidos` com o id do cliente antes/depois; fechado para anon/authenticated). Conferido depois: 0 duplicados, 0 parcelas/eventos órfãos, 336 → 287 clientes. **Nomes cortados em 30 caracteres (limite da remessa):** eram 106 clientes; 9 foram completados na hora com o nome inteiro que a API tinha dado aos cadastros duplicados (antes/depois em `backup_unificacao_20261203.nomes_antes`) e os outros 97 são completados pela própria sincronização — `questor-sync` v1.9 (versão 10 no Supabase): quando o nome do app tem exatamente 30 caracteres e é o início da razão social que a API manda para o mesmo CPF/CNPJ, grava o nome inteiro (o resultado vem em `nomes_completados` por empresa). O casamento por nome na importação da remessa (`candidatosPorNome`) aceita um nome ser o início do outro, então nome completo não gera duplicado. Resta: 5 clientes com boleto vencido e sem nenhum contato.

## v2.26.0 — 04/12/2026: intervalo do WhatsApp e botão de reconexão
- **Intervalo anti-spam:** 1–3 min → **1–2 min** (`cob_politicas.whats_intervalo_min/max`, ajustável em Configurações). Não existe regra oficial do WhatsApp; as fontes (fornecedores de API) coincidem em "não mais de 1 mensagem por minuto, com intervalo variável" e em começar com volume baixo depois de problemas. Em 02/12 saíram 43 mensagens em 27 min (≈ 38 s entre elas) e em 03/12 o número foi suspenso por 8 h — por isso o mínimo continua 1 min. Volume real hoje: 69 clientes vencidos (46 no 1º nível) = 1 mensagem por cliente → 1h10 a 1h40 no ritmo de 1–2 min.
- **Botão "Cancelar conexão e reconectar"** (Robô → WhatsApp, só diretor): grava o pedido em `cob_whatsapp_sessao.comando`; o serviço `artecon-whats` (fora do GitHub) precisa ler o pedido e gerar novo QR — contrato em `docs/whatsapp-reconectar-contrato.md`.

## v2.27.0 — 04/12/2026: Pix (QR Code) por empresa
- **Problema:** o Pix das mensagens era fixo no código (`V2100_PIX`, só da Artecon Artes Contábeis); as outras empresas saíam sem QR Code e não havia onde cadastrar.
- **Cadastro:** Sistema → Empresas → Nova/Alterar → seção **Pix das cobranças**: chave Pix (CNPJ, CPF, e-mail, telefone `+55…` ou aleatória), nome do recebedor (até 25) e cidade (até 15), os três juntos ou nenhum, mais o CNPJ da empresa preenchido (ele vai na mensagem para o cliente conferir o recebedor). Banco: `cob_empresas.pix_chave/pix_nome/pix_cidade` + `cob_empresas_pix_ck` (`migration_v2_27_0_pix_por_empresa.sql`, aplicada em 04/12). Escrita só pelo diretor.
- **Regra de envio (`v2270PixConfig`):** o Pix é o da empresa dona dos boletos do disparo (`v2210Emissora`); cadastro ausente ou incompleto = **sem Pix**, nunca o de outra empresa. A empresa padrão sem cadastro próprio continua com o Pix fixo atual (nada muda para a Artecon até ela cadastrar o dela). O QR gerado é conferido (`v2100PixConferir`) contra a chave/nome/cidade da empresa e o valor do saldo; erro = mensagem sai sem Pix. A "conta recebedora" mostrada no e-mail, no WhatsApp e na imagem (PDF/2ª via) vem da empresa (`pix.recebedor`).
- **Cuidados:** a chave de 11 ou 14 dígitos só é aceita se os dígitos verificadores de CPF/CNPJ fecharem (telefone exige `+55`). O botão **🔍 Conferir QR de teste** gera um QR de R$ 1,00 para o diretor escanear no banco e ver o nome do recebedor **antes** de salvar. A lista de empresas mostra o selo `Pix` / `Pix fixo` / `sem Pix` / `Pix incompleto`.
- **Compatibilidade:** antes de rodar a migration, `v2200Iniciar` cai para a consulta sem as colunas do Pix e o app segue como na v2.26.0. Teste: o payload da Artecon é idêntico, byte a byte, ao da v2.25.0 publicada.

## v2.27.1 — 04/12/2026: semáforo de liberação conforme o Questor
- **Sintoma:** o aviso "Disparos ainda não liberados" (Robô e Passo 3) ficava sempre ligado: "Nenhum retorno processado hoje", "5 item(ns) de retorno pendente(s)", "Nenhum confronto feito hoje". Era a regra do fluxo antigo (retorno CNAB + confronto manual todo dia); o disparo automático nunca a usou. No envio manual (`v254PodeEnviar`) só gerava um "enviar mesmo assim?".
- **Itens pendentes:** os 5 eram resíduo de retornos antigos — 4 de 30/11 (nº curto 6–9 casou com o *documento* de parcelas da Gonçalves Participações, nosso nº 240011–240014, que já estavam pagas pelo Questor, com valores diferentes) e 1 de 30/10 (nosso nº 0000009996, R$ 3,00, inexistente no app). Marcados `ignorada` em 04/12 (motivo + `cob_auditoria`); nenhuma baixa foi feita.
- **Regra nova (`cob_liberacao_disparos`, `migration_v2_27_1_semaforo_questor.sql`):** com `questor_api_modo = 'fonte'` vale a regra G3 do `cobranca-disparo` — última execução `questor_api` sem erro, ≤ 75 min, cobrindo todas as empresas ativas com CNPJ do Questor — mais "nenhum item de retorno pendente". Fora do modo fonte, a regra antiga. O JSON ganhou `via`, `conferencia_idade_min`, `clientes_retidos` e `mensagem`.
- **Teste (transação desfeita):** modo paralelo → regra antiga; última execução com erro → "terminou com erro"; execução de 200 min → "83 min atrás" (o relógio da execução foi recuado); item divergente → "1 item(ns) de retorno pendente(s)"; estado normal → liberado.

## 08/12/2026 — disparo automático travado: endereço da central de e-mail desatualizado
- **Sintoma:** com o disparo ligado (`disparo_auto_ativo = true`), a rodada de segunda 07/12 10:05 não enviou nada: trava G7 "a central de e-mail (Artecon Mail) não respondeu — … dns error". O alerta diário das 10:30 também saiu "alerta não enviado". Fila na hora: 63 clientes aptos (R$ 219.920,02), 3 retidos, WhatsApp conectado.
- **Causa:** a central de e-mail (`mail-send`) foi **migrada em 10/11/2026** do projeto `artecon-mail` (`tjnqloycikukvvnconqn`, apagado) para o projeto **Gestão Empresarial e Financeiro** (`vuwgxndahrzinfdlapxz`; `mail-send` v4.1, mesmas chaves por app). O `mail-proxy` e o `prop-email` publicados já tinham sido repontados em 10/11, mas as **cópias deste repositório ficaram com o endereço antigo** — e o `cobranca-disparo` (v1.0–v1.2) e o `questor-sync` (alerta) foram escritos a partir dessas cópias, herdando o endereço morto.
- **Correção:** `cobranca-disparo` v1.3 e `questor-sync` v1.10 apontam para `https://vuwgxndahrzinfdlapxz.supabase.co/functions/v1/mail-send`; cópias do repositório de `mail-proxy` (v2.2) e `prop-email` (v1.6.5) alinhadas com o que está publicado. Nada além do endereço mudou.
- **Lição:** antes de copiar um endereço/segredo do repositório, conferir a versão **publicada** (`get_edge_function`) — o repositório pode estar atrás do painel. O repositório `artecon-supabase` (`projetos/…`) também guarda cópias antigas dessas funções.
- Conferência da central: `mail_chaves` tem a chave `cobranca` ativa; `mail_log` mostra envios `ok` de `cobranca-pro` (04/12), CCT Monitor (08/12 06:25) e Rescisões Pro (08/12 08:00).


## v2.27.2 — 08/12/2026: pagamento parcial fora de "A conferir" + trava do relatório de e-mail
- **Tela Robô → Recebimentos no caixa / PIX.** A lista "A conferir" vem do **robô** (ARTEAPP01, fora deste repositório): grava em `cob_automacao_execucoes` (etapa `recebimentos`) o `resumo.lista_conferir` (documento, cliente, vencimento, `valor_app`, `receber`, `recebido`, `data_recebimento`, `motivo`). O app só lê. O robô marca como "diferente" todo pagamento **parcial**, porque o Questor traz o título cheio e o app guarda o saldo.
- **Como o relatório do Questor se comporta:** cada linha traz o saldo do título **antes** daquele pagamento (`receber`) e o valor pago (`recebido`). Na lista de 8 linhas conferida em 08/12 (U15331-2 ×5, D4870 ×2, D5000 ×1) só 3 linhas batiam isoladamente (`receber − recebido = valor_app`); as outras 5 eram pagamentos anteriores do mesmo título (ex.: U15331-2: 4.086,46 → 3.858,38 → 3.640,58 → 3.422,75 → 3.201,17 → 2.979,62 = parcela no app).
- **Regra do app (`v2272SepararParciais`):** agrupa por título (documento + cliente + vencimento) e usa o pagamento **mais recente**: se `receber − recebido` ≈ `valor_app` (tolerância R$ 0,05, com `recebido > 0` e `receber > recebido`), o título está com o saldo refletido → sai de "a conferir" e vai para a lista recolhida **"com pagamento parcial"** (nº de pagamentos, total pago, saldo no Questor, parcela no app). Quem não fecha continua em "A conferir" e o alerta só fica verde sem pendência. O texto avisa quando a lista é de uma busca com 2 dias ou mais (o botão ↻ Atualizar só relê a última busca).
- **Atenção:** a última busca `recebimentos` do robô é de **03/10/2026 20:38** (8 itens) — o robô não grava essa etapa desde então; a lista que aparece no app é essa, não uma busca nova. Para a lista refletir hoje é preciso o robô voltar a buscar o relatório Recebimentos (fora do repositório). **Pendente:** corrigir o robô para não listar pagamento parcial (mesma regra acima).
- **`questor-sync` v1.11:** `alertarEmail` devolve `true` só quando a central responde 2xx; o relatório "informações que não fecham" só grava `cob_automacao_config.questor_alerta_hash` quando o e-mail **saiu**. Antes, com a central fora do ar (07/12 e 08/12 até as 10:00), o quadro era dado como avisado e não era tentado de novo enquanto não mudasse.

## 08/12/2026 (tarde) — casamento título × parcela trocava de cliente (questor-sync v1.12, publicada às 15:43)
- **Sintoma:** o e-mail "informações que não fecham" das 12:00 listou 27 "divergências de valor" absurdas (valor no app sempre R$ 370/380; "restante na API" de R$ 126 a R$ 4.774) e 3 clientes retidos (2 A TERRAPLANAGEM, LIC INVESTIMENTOS, ROTH & POSSELT).
- **Causa:** título da API sem espécie (`Especie` vazio) tem só o número do documento ("2", "4", "5"…) e esse número se **repete entre clientes** (10 clientes com o título "2"). O mapa de casamento guardava **uma** parcela por chave, então todo título com o mesmo número caía na mesma parcela do app (de outro cliente) — e `U`+documento ("U16792") casou RJL LINO com uma parcela da LIC INVESTIMENTOS. Efeitos: (1) divergência falsa e cliente dono da parcela **retido** do disparo; (2) os títulos dos demais clientes **nunca foram importados** (continuam sem cobrança); (3) na sincronização (modo fonte), a baixa vai para a parcela do outro cliente.
- **Estrago medido (só leitura):** 82 baixas feitas pela API desde 21/11; 7 delas com id de título da API diferente do que a parcela adotou — 4 com valor muito diferente (OFICINA MECANICA JOANILSON doc. 6: 2.038,93 × API 1.138,65; ALMERINDA SARTORI doc. 10: 224,26 × 13.856,34; BELTRAME E MARTENDAL doc. 13: 900,00 × 800,00 — duas parcelas baixadas pelo mesmo título 316; 2 A TERRAPLANAGEM doc. 1: 370,00 × 918,00 em 01/12) e 3 com valor igual (CANA VERDE, M2, INSTITUTO CIENCIA E ARTE — provavelmente título reemitido, a conferir). Essas parcelas ficaram `paga` sem conferência no Questor.
- **Correção (publicada em 08/12 às 15:43 — versão 13 da função no Supabase; conferida por hash):** `questor-sync` v1.12 — ordem: id da API (`questor_id`) → nosso número do banco (6+ dígitos, como sempre) → número curto **só no mesmo cliente** (CPF/CNPJ iguais; sem documento de um lado, nome igual/início do nome) e só se a parcela não pertencer a outro título da API. Criação: nosso número já ocupado vira `QN<id da API>` (o índice é único por empresa). Testes (Deno) com os casos reais: `matcher_test.ts` (7 casos, todos passam).
- **O que muda quando publicar:** os 3 clientes deixam de ser retidos; os títulos hoje "perdidos" passam a ser importados como parcelas abertas na próxima sincronização — e o disparo automático passa a cobrá-los (decisão do dono: ver valores/vencimentos antes).
- **Resultado da 1ª sincronização com a v1.12 (16:00):** sem erros, nenhuma baixa nova, divergências 27 → 7; **84 parcelas novas importadas** (R$ 94.050,02, 27 clientes, 78 vencidas) que antes eram "perdidas" pelo casamento errado — o disparo automático de 09/12 (10:05) passaria a cobrá-las. **5 clientes seguem retidos** por `questor_id` adotado errado (v1.11 e anteriores): a prioridade do `questor_id` na v1.12 mantém o vínculo errado. **Proposta v1.13 (não feita):** validar o cliente também no casamento por `questor_id` e desfazer o vínculo errado (ex.: parcela U16792 da LIC com `questor_id=403`).
- **Baixas suspeitas (conferir no Questor):** OFICINA MECANICA JOANILSON doc. 6 (R$ 2.038,93 × API 1.138,65), ALMERINDA SARTORI doc. 10 (R$ 224,26 × 13.856,34), BELTRAME E MARTENDAL doc. 13 (R$ 900 × 800; o título 316 baixou 2 parcelas), 2 A TERRAPLANAGEM doc. 1 (R$ 370 × 918). Se não estiverem liquidadas no Questor, reabrir pelo Estorno de pagamento.

## v2.28.0 — 08/12/2026: só Questor Negócio, telas explicadas, relatórios com gráficos clicáveis
- **Questor local fora da tela.** Pedido do dono: a conferência passa a ser só pelo Questor Negócio (API). Saíram do app: botão "Conferir agora com o Questor" e o pedido ao robô (Passo 2 / Robô), a senha do Questor (`v28Senha*`), o cartão "A conferir / pagamento parcial" (`v29RecebimentosCarregar`, `v2272SepararParciais` — vinham do robô antigo) e os blocos de confronto/robô da aba Robô. Na tela Configurações os campos do robô antigo (pastas, usuário, executável, escritório, leiaute, frequência) ficam num bloco **oculto** (`#cfgRoboLocal`) para o salvamento continuar gravando os valores já existentes; o bloco do Sicredi virou seção própria ("pausada") com botão "Salvar Sicredi". O **modo da integração continua `fonte`** (grava títulos e baixas) — o "modo paralelo" do título antigo era só rótulo; trocar o modo segue sendo decisão do diretor na tela Empresas.
- **Pendência fora do repositório:** a tarefa agendada do robô no Windows (ARTEAPP01, "Artecon Robo Cobranca") continua existindo — desligar no servidor (o app não consegue).
- **Telas explicadas:** Robô (quadro "Como a cobrança automática funciona" + 4 seções numeradas), Configurações (quadro "Como usar esta tela" + nota por bloco), Empresas (quadro de 3 itens, "Questor Negócio — integração por API" com botões em português: Testar conexão / Importar estabelecimentos / **Conferir agora (só leitura)** — mesmo `v2220Capturar`; "Envio automático das cobranças" no lugar de "Disparo automático"). Textos de estado dos selos ajustados em `v2230ModoCarregar`/`v2240Carregar`.
- **Relatórios:** em todas as abas o card de cima traz controles + indicadores + gráficos; clicar numa barra (ou nas linhas "Por forma"/"Clientes que mais pagaram") abre abaixo a lista dos dados com total e CSV. Mecanismo: `v26Barras(..., { click: 'chave' })` põe `onclick="v2280Clique('chave', i, série)"` (chave é constante do código; `série` = -1 quando o clique é na coluna toda); cada gráfico registra seu tratador em `V2280.h[chave]`; `v2280Detalhe(elId, título, colunas, linhas)` desenha a lista (`colunas[{t, v, h, num, money, soma}]`; `h` devolve HTML já escapado) e `v2280DetCsv` exporta. Painéis: `v2280AbDet`, `v2280CliDet`, `v2280EnvDet`, `v2280RecDet`, `v2280GerDet1/2`. Aba **Por cliente** ganhou 2 gráficos. A aba **Visão geral** passou os indicadores (KPIs) para depois dos gráficos. A relação (tabela) de cada aba fica num segundo card abaixo da lista do gráfico.
- **Legibilidade:** variável `--desc` (#E2DBDD) e regras no fim do `<style>` aumentam/clareiam subtítulos de card, títulos de bloco, descrições do menu lateral e textos com `color:var(--muted)` inline; `.v22-emp` (seletor de empresas do Painel) com letras pretas em fundo branco.

## 09/12/2026 — incidente: boletos duplicados cobrados em dobro (questor-sync v1.12) → v2.29.0

**O que aconteceu.** A v1.12 do `questor-sync` (publicada 08/12 15:43) só casava título × parcela pelo documento curto ("2", "4"…), mas os boletos do app trazem "D5146"/"U16594". Na sincronização das 16:00 foram criadas **84 parcelas novas, 71 delas cópias** de boletos que o app já tinha. No disparo das 10:05 de 09/12 cerca de 18 clientes receberam saldo inflado (~R$ 88 mil a mais; total do dia R$ 362 mil contra R$ 251 mil do dia anterior). O envio automático foi **pausado** (diretor, 09/12) e fica assim até o diretor conferir e retomar.

**Correções aplicadas em 09/12 (nesta ordem):**
1. Limpeza dos dados: as 71 cópias viraram `cancelada` (eventos de auditoria) com backup no esquema `backup_duplicatas_20261209` (`pares` e `parcelas_antes`; para desfazer, restaurar `questor_id`/`status` do original e da cópia). Os 5 pares "API × API" (dois títulos reais do Questor com o mesmo cliente/vencimento/valor) foram cancelados no fim do dia (a cópia sem confirmação), também com backup (`pares` = 76 linhas); depois disso: 441 parcelas abertas, 0 grupos repetidos, 33 abertas sem `questor_id`.
2. **`questor-sync` v1.13** (Supabase versão 14): casa também por **cliente + vencimento + valor** entre parcelas abertas ainda sem `questor_id` (`acharPorValor`; parcelas idênticas são intercambiáveis); **freio de criação** (> 10 títulos novos por empresa numa rodada → nada é criado, envio pausado, e-mail uma vez por quadro via `questor_freio_hash`; só o diretor libera com `sincronizar` + `liberar_criacao:true`, a agenda não consegue); **anomalia da lista** (queda > 10% sobre o maior das últimas 12 rodadas, base ≥ 20 → nenhuma gravação nessa empresa, `api_anomalia` na conferência, pausa + e-mail); **desfaz vínculo de id errado** (só quando os dois documentos existem e diferem); conferência traz `duplicadas_app` e retém esses clientes; título liquidado na API com boleto idêntico em aberto e sem vínculo é só sinalizado (não baixa sozinho). Primeira rodada real (09/12 19:00 UTC): 42 ids adotados, 49 vínculos errados desfeitos, 4 títulos novos, nenhum freio/anomalia, 5 pares duplicados API × API sinalizados.
3. **`cobranca-disparo` v1.4** (Supabase versão 7): só cobra boleto **com `questor_id`** (`cob_automacao_config.disparo_exige_vinculo`, padrão ligado) — o que existe só no app fica **fora** da mensagem e do saldo (aparece em `fora_cobranca` na Simulação e no relatório; cliente só com isso = `sem_vinculo`); boletos repetidos (mesmo vencimento e valor) → cliente `retido`; **G8** salto do saldo (> 25% **e** > R$ 15 mil acima do último dia cobrado com ≥ 20 clientes; não vale em modo de teste; `disparo_conferi_em` de hoje libera) → nada é enviado, pausa por `sistema`, e-mail; **G9** `api_anomalia` → nada é enviado; pausa por canal (`disparo_email_ativo`/`disparo_whats_ativo`); motivo/autor da pausa no retorno do G0.
4. **App v2.29.0** (ainda não publicada): botão fixo na barra do topo **Envio automático: LIGADO/PAUSADO** (`v2290Pill`/`v2290Carregar`) + faixa vermelha quando pausado (`v2290Faixa`) + janela de controle (`v2290Abrir`/`v2290Desenhar`): Pausar (qualquer usuário, `cob_envio_pausar`), Retomar (só diretor, Simular + "Conferi" + digitar RETOMAR, `cob_envio_retomar`), canais separados (`cob_envio_canais`), conferência com o Questor e **Liberar este lote** do freio (`v2290LiberarCriacao`; também aparece no resumo do Sincronizar, `v2230ResumoHtml`). A Simulação mostra os boletos fora da cobrança.
5. Banco: `migration_v2_29_0_pausa_envio.sql` (colunas `disparo_pausa_motivo/em/por`, `disparo_email_ativo`, `disparo_whats_ativo`, `questor_freio_hash`, `disparo_exige_vinculo`, `disparo_conferi_em`; RPCs `cob_envio_pausar`, `cob_envio_retomar`, `cob_envio_canais`; `cob_disparo_auto_set` atualizado) — **aplicada em 09/12**.

**Pendências abertas:** (a) **33 boletos em aberto sem título no Questor** (R$ 50.774,82 em 14 clientes; confrontamento/remessa antigos, a maioria de 2025; PANIFICADORA DOCE VIDA U16157-1..4 = R$ 19.461,71) — o diretor confere no Questor e decide baixar/cancelar/manter; enquanto isso não são cobrados (`fora_cobranca` na Simulação); (b) aviso de correção aos ~18 clientes cobrados a mais — **texto e envio dependem de decisão do diretor** (nada foi enviado); (c) 4 baixas suspeitas a conferir (Joanilson doc 6, Almerinda doc 10, Beltrame doc 13, 2 A Terraplanagem doc 1); (d) retomar o envio só depois de Simular + conferência; (e) publicar o app v2.29.0 (PR para a main) quando o usuário pedir.

**Verificação do `cobranca-disparo` v1.4 no ar (09/12 16:37 BRT, `simular`, nada enviado):** sem gates, conferência 37 min ("atenção", 3 clientes retidos), 62 clientes com vencido, 55 já cobrados hoje, 5 elegíveis (R$ 7.894,54), `fora_cobranca` 33 boletos / R$ 50.774,82, 1 cliente retido (2 A TERRAPLANAGEM — não fecha com o Questor). O interruptor (G0) segue PAUSADO; `simular` não aplica o G0.

**Lição:** deploy de função que grava títulos precisa de teste com cenário real (boletos antigos "D…" × títulos "2", "4"…) e de freios (limite de criação, queda da lista, salto do saldo) — agora existem os três. Testes simulados: `questor-sync` 13 cenários e `cobranca-disparo` 19 cenários (banco, API e e-mail simulados, relógio fixo).
