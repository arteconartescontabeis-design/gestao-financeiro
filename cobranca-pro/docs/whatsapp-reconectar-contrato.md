# WhatsApp — "Cancelar conexão e reconectar" (v2.26.0): o que o serviço `artecon-whats` precisa fazer

O app só consegue falar com o serviço `artecon-whats` (ARTEAPP01, código **fora do GitHub**, piloto Baileys) pelo banco. O botão
**Robô → WhatsApp → 🔄 Cancelar conexão e reconectar…** (só diretor) grava um *pedido* na linha da sessão; o serviço precisa lê-lo.

## O pedido (no banco)
Tabela `cob_whatsapp_sessao` (uma linha por escritório), campos novos da migration `migration_v2_26_0_whatsapp_reconectar.sql`:

| campo | valor | quem escreve |
|---|---|---|
| `comando` | `'reconectar'` ou `null` | app (RPC `cob_whats_reconectar`) · serviço (RPC `cob_whatsapp_comando_ok` limpa) |
| `comando_em` | hora do pedido | app |
| `comando_por` | e-mail de quem pediu | app |

Ao pedir, o banco também: põe `status = 'conectando'` e `qr = null`, e devolve para a espera (`agendado`) as mensagens `pendente`
(o gotejador só libera mensagem com a sessão `conectado`). O botão **Cancelar pedido** chama a mesma RPC com `p_cancelar = true`.

## O que o serviço deve fazer (a cada leitura/sinal que já faz)
1. Ler a sessão: `select comando from cob_whatsapp_sessao where tenant_id = …` (já tem acesso — a tabela é lida pelo usuário do serviço).
2. Se `comando = 'reconectar'`:
   1. aguardar terminar a mensagem em andamento (status `enviando`), se houver;
   2. encerrar a sessão atual (Baileys: `sock.logout()`; apagar a pasta de autenticação da sessão para forçar o QR novo);
   3. subir de novo e, a cada QR gerado, chamar `cob_whatsapp_sessao_set(p_status => 'aguardando_qr', p_qr => <data:image/png;base64,…>)` — o app mostra o QR e relê a tela a cada 4 s;
   4. chamar `cob_whatsapp_comando_ok(p_tenant_id)` **assim que começar a atender** (limpa o pedido; senão o app continua avisando "ainda não atendeu");
   5. depois da leitura do QR, `cob_whatsapp_sessao_set(p_status => 'conectado', …)` como já faz hoje.
3. O serviço **não deve** usar `comando` para outra coisa; valores novos exigem alterar o `check` da tabela.

## Sem o serviço atualizado
O botão não quebra nada: o pedido fica pendente, a tela avisa depois de 3 minutos ("o serviço ainda não atendeu") e o jeito
manual continua valendo — reiniciar o `artecon-whats` no ARTEAPP01. Se o serviço ainda mandar o sinal `conectado` na sequência,
o status volta sozinho a `conectado` (o pedido segue registrado até o **Cancelar pedido** ou o `cob_whatsapp_comando_ok`).
