# Rastreio da Intelipost no painel (aba Pedidos)

Data: 09/12/2026 · Status: aguardando aprovação do usuário

## Por quê
A loja usa a Intelipost para o rastreio das entregas por transportadora. Hoje essa informação não está no painel
e, em parte, nem na VTEX: a **Azul Cargo não manda o rastreio para a VTEX** (o painel só mostra "N Azul" numa
contagem), e os pedidos de marketplace faturados aparecem como "Aguardando coleta" só pela regra de prazo, sem saber
se a transportadora coletou de verdade. O usuário conseguiu a chave da API (pasta `Desktop/Intelipost`, 09/12).

Três usos, ditos pelo usuário (09/12):
1. **Atendimento:** o cliente pergunta "onde está meu pedido?". O cliente informa **número do pedido ou número da
   nota** (não CPF nem nome).
2. **Já foi despachado?** Saber se o pedido faturado já saiu (a transportadora coletou) ou ainda está aqui.
3. **Logística:** saber se ainda tem pedido para despachar.

## Metas
- Uma sub-aba **Rastreio** na aba Pedidos (perfis que já veem Pedidos: Gestão e Atendimento) com:
  - **busca** por número do pedido (id da VTEX, ex. `1682081041957-01`, ou o número do marketplace, ex.
    `251003823`, `MZN-...`) ou número da nota fiscal;
  - **cartões** com contagens: Aguardando coleta · Em trânsito · Saiu para entrega · Atrasados · Problema na
    entrega · Entregues hoje;
  - **lista** dos pedidos acompanhados, filtrável pelo cartão clicado e por transportadora; "Aguardando coleta"
    do mais antigo para o mais novo (é a lista da logística).
- No resultado de um pedido: situação em português, último evento (mensagem + cidade quando houver + data/hora),
  previsão de entrega com "no prazo / atrasado", transportadora e método, NF, histórico completo em
  expansível, **botão "Copiar link de rastreio"** (o `tracking_url` público da Intelipost, para mandar ao cliente)
  e, se entregue, a data de entrega e o link do comprovante (imagem).
- Vale para **todo pedido faturado que está na Intelipost**: site e marketplaces (o exemplo do usuário é um pedido
  Pague Menos). Pedido sem transportadora (Bisturi Express, retirada) não é consultado.
- A coleta roda **no mesmo job** do despacho (`painel-despacho.yml`, de 30 em 30 min no expediente), como passo
  separado: falha dela não derruba despacho nem pedidos do site, e vice-versa.

## Não-metas
- **Sem aviso automático (webhook) da Intelipost** por enquanto (abordagem B, ver abaixo); pode vir depois gravando
  nas mesmas tabelas.
- Sem e-mail nem issue: tudo só no painel.
- Não muda as regras existentes do "Falta faturar" dos marketplaces nem dos "Pedidos do site" (travados, sem
  rastreio, duplicados). A linha "Azul Cargo: N sem rastreio" do Site passa a apontar para a sub-aba Rastreio
  (texto + link), sem mudar a contagem.
- Busca de pedidos antigos fora da janela de acompanhamento (ver Regras): a busca só olha o que está no banco.
- Nenhuma escrita na Intelipost (criar, cancelar, mudar status).
- Ferramentas do MCP do painel não ganham rastreio agora.

## Anti-metas (seria fracasso mesmo funcionando)
- **Vazar ou expor a chave da Intelipost.** Ela é de **acesso total** (a mesma chave cancela e cria envios — doc
  oficial). Fica só como secret do GitHub (`INTELIPOST_API_KEY` em `bisturi-automacoes`), nunca no código, no
  Cloudflare, no log ou no navegador.
- **Gravar dado pessoal no banco do painel.** A resposta da Intelipost traz nome, CPF, telefone e endereço do
  cliente e, no comprovante, nome e documento de quem recebeu. **Nada disso é gravado** (nem em coluna JSON de
  "resposta bruta"). O que se grava: ids, NF, transportadora, estados, mensagens do transportador, datas, links.
  Mensagens do transportador podem conter cidade; isso pode.
- Estourar a cota de minutos do GitHub Actions (2.000/mês, já apertada: projeção ~2.100 com o despacho a cada
  30 min). Ver Restrições.
- Atendente ver "Em trânsito" quando o pedido já foi entregue há horas sem saber que o dado é de até 30 min atrás:
  mostrar sempre "Atualizado às HH:MM" e, por pedido, quando foi consultado.

## Restrições
- **A API não tem listagem em lote** (doc oficial, docs.intelipost.com.br/docs/tms-embarcador, lida 09/12): só
  consulta por chave (pedido, NF, chave da NF, tracking code, sales_order_number). Então o painel parte da lista de
  faturados da VTEX e consulta um a um.
- **Ligação VTEX → Intelipost CONFIRMADA em 09/12 (testes só GET):** o `order_number` da Intelipost é o **próprio
  orderId da VTEX** (site `1640020979491-01`; `VNC-1682227444394-01` Correios; `PVL-1682190785653-01` Azul Cargo,
  faturado 09/12). Busca pela NF também acha (`/shipment_order/invoice/000403581` e `/403581`, NF atual série 050 na
  faixa 403xxx). Amazon (`MZN-…`) e Raia (`RDM-…`) **não estão** na Intelipost (entrega do marketplace). Um
  Pague Menos recente (`PGM-…`) não foi achado pelo orderId (o exemplo antigo de PGM tem `order_number` =
  número do marketplace). **Regra:** consultar `GET /shipment_order/{orderId}`; se "desconhecido", tentar
  `GET /shipment_order/invoice/{invoiceNumber da OMS}`; se também não, "Não está na Intelipost".
- (Texto original, substituído pela linha acima) **Ligação VTEX → Intelipost pela NF.** Teste de 09/12: o pedido do exemplo (`251003823`) é achado por
  `/shipment_order/{n}` e por `/shipment_order/invoice/341143`; pedidos do site procurados pelo id da VTEX
  (`1682081041957-01`, sem e com `-01`, e por `sales_order_number`) **não foram achados** — mas eram possivelmente
  não faturados. A NF vem de `packageAttachment.packages[].invoiceNumber` na OMS. **Primeira tarefa do plano:
  confirmar com 3 pedidos do site faturados por transportadora (1 Azul) e 2 de marketplace** que
  `GET /shipment_order/invoice/{nf}` acha o pedido e que o retorno é único. A Azul **está** na Intelipost com
  rastreio completo (o exemplo de 09/12 é Azul Cargo, entregue, com histórico e comprovante); o que está quebrado é
  só o envio Intelipost → VTEX (comentário em `travados-regras.mjs`). Se a NF voltar mais de um envio (NF de
  número repetido entre séries/filiais), desempatar pela `invoice_key` (chave da NF, também na OMS, campo
  `invoiceKey`) com o endpoint por chave. Se a NF não achar pedidos do site, parar e voltar ao usuário.
- **Limite de consultas desconhecido.** A doc só diz que "algumas APIs" respondem 429 com `ratelimit-reset` /
  `x-ratelimit-remaining-minute`. O cliente respeita esses cabeçalhos (espera e tenta de novo) e para de consultar
  na rodada se receber 429 três vezes, gravando o que já tem.
- **Tempo por rodada (chamada minha, 09/12):** o GitHub cobra cada job arredondado para o minuto de cima, e o job
  do despacho hoje leva de 50 s a 1m30s (cobrado 1 ou 2 min). O passo do rastreio tem um **orçamento de tempo
  rígido de 30 s**: ao bater 30 s ele para de consultar, grava o que tem e o resto fica para a próxima rodada (a
  prioridade garante que todos rodem). Assim o job fica em até 2 min. A meta é **até ~30 s a mais** por execução do job (resposta média medida: ~150 ms). Usar
  algumas consultas em paralelo (construtor escolhe, começando por 4) e um **teto de consultas por rodada**
  (construtor escolhe, ex. 300), priorizando: (1) faturados novos nunca consultados; (2) os não finalizados
  consultados há mais tempo. Medir na primeira rodada real e registrar no log: consultas, 429s, duração.
- Chave só no passo do rastreio (env do passo, não do job).
- O cliente HTTP da Intelipost no código só expõe **GET** (teste garante que não há outro método).
- Mesmo esqueleto dos outros coletores: `criarVtex`, `criarD1Rest`, `aplicarComRetentativa`, `registrarColeta`
  (fonte `rastreio`), `limparErro`; `coletas` dá o "Atualizado às" e a saúde.

## Abordagens consideradas
- **A. Coletor a cada 30 min no job do despacho (ESCOLHIDA pelo usuário, 09/12).** Resolve os três usos já, sem
  depender da Intelipost, no padrão do painel; busca e lista leem do D1 (abrem na hora). Custo: dado até 30 min
  atrasado e centenas de consultas por rodada.
- B. Aviso automático (webhook) da Intelipost para uma Function do painel. Na hora e sem consultas repetidas, mas
  depende do suporte cadastrar a URL, não cobre o passado e põe a chave de acesso total no Cloudflare. Fica como
  evolução (grava nas mesmas tabelas).
- C. Consulta ao vivo na busca. Sempre atual, mas a lista da logística ainda precisa da A e a chave vai para o
  Cloudflare: dois caminhos para manter. Descartada.

## Como fica

### Regras
- **Universo:** pedidos da OMS em `invoiced` (todos os canais: site e marketplaces) com NF emitida nos **últimos 15
  dias** (construtor pode ajustar; Azul leva até ~5 dias úteis), exceto entrega própria — reusar `tipoFrete` de
  `travados-regras.mjs` (`propria` = Bisturi Express ou retirada), aplicado a qualquer canal.
- **Finalizado** = `DELIVERED` ou `CANCELLED` na Intelipost: não é mais consultado; fica no banco por **30 dias**
  depois de finalizar (para a busca "foi entregue?"), depois é apagado.
- **Encontrado e não finalizado que sai da janela de 15 dias (chamada minha):** continua sendo consultado até
  finalizar ou até **45 dias** da emissão da NF (é justamente o caso mais atrasado, ex. Azul parada). Depois de
  45 dias deixa de ser consultado, fica marcado "sem atualização há N dias" e é apagado aos 60 dias.
- **Não encontrado** na Intelipost (404/"desconhecido"): guarda o pedido com situação "Não está na Intelipost" e
  tenta de novo no máximo a cada 2 h e só enquanto a NF tiver até 2 dias (chamada minha 09/12, para não gastar
  consultas); depois fica parado até sair da janela.
- **Marketplaces sem Intelipost (chamada minha 09/12):** Amazon (`MZN`) e Raia (`RDM`) não estão na Intelipost
  (teste de 09/12). Lista no config da instância, `rastreio.semIntelipost: ["MZN","RDM"]`: esses pedidos não são
  consultados nem aparecem no Rastreio. Aparece na lista com esse rótulo (pode ser pedido de
  marketplace com entrega própria do marketplace — informativo, não é alerta).
- **Situação mostrada** (a partir do macro estado `shipment_order_volume_state` do volume; com mais de um volume,
  o menos avançado):
  - Aguardando coleta: `NEW`, `CREATED_AT_LOGISTIC_PROVIDER`, `LABEL_CREATED`, `READY_FOR_SHIPPING`,
    `WAITING_FOR_DROP_OFF`
  - Em trânsito: `SHIPPED`, `IN_TRANSIT`
  - Saiu para entrega: `TO_BE_DELIVERED`
  - Problema na entrega: `CLARIFY_DELIVERY_FAIL`, `DELIVERY_FAILED`, `CLARIFY_ADDRESS`, `CLARIFY_LABEL_FAIL`
  - Entregue: `DELIVERED` · Cancelado: `CANCELLED`
  - Outro valor: mostrar o `shipment_order_volume_state_localized` da Intelipost, contar em "Em trânsito".
- **Atrasado:** não entregue e a previsão atual (`estimated_delivery_date` do pedido; se nula, a original) já
  passou; ou entregue com `delivered_date` depois da previsão original. **Não usar** `delivered_late` da
  Intelipost (no exemplo de 09/12 a entrega foi 4 dias depois da previsão original e veio `delivered_late: false`).
- **Entregues hoje:** `delivered_date` no dia de hoje (fuso do painel).
- **Cartão "Atrasados" e o número da sub-aba contam só pedidos NÃO entregues (chamada minha).** Entregue com
  atraso é só um rótulo no resultado e na lista ("entregue com atraso"), para não inflar o alerta por 30 dias.
- **Aguardando coleta** vem ordenada do mais antigo para o mais novo pela emissão da NF, com "há N h úteis"
  (reusar `horasUteis`).

### Banco (migração 0009)
- `rastreio` (chave `pedido_id`): `pedido_id`, `numero_mkt` (`marketplaceOrderId` da OMS, para a busca pelo número
  do marketplace; nulo no site), `canal` (rótulo: Site ou o marketplace, como no despacho), `nf`, `nf_emissao`,
  `transportadora`, `metodo`, `estado` (macro), `estado_rotulo` (texto em português da Intelipost), `ultimo_evento`
  (mensagem do transportador, ou a descrição do micro estado), `ultimo_evento_em`, `previsao`,
  `previsao_original`, `entregue_em`, `link` (`tracking_url`), `comprovante` (URL da imagem do comprovante, se
  houver; **sem** nome nem documento), `historico` (JSON: lista de `{em, estado, mensagem}` — só esses campos),
  `encontrado` (0/1), `consultado` (ISO da última consulta), `finalizado` (ISO ou nulo), `atualizado`.
  Índices: `nf`, `numero_mkt`, `estado`.
- `coletas`: fonte `rastreio`.

### Coletor (`coletores/coletar-rastreio.mjs` + regras puras em `coletores/rastreio-regras.mjs`)
- Lista faturados da OMS na janela (paginado como em `coletar-travados.mjs`, mas sem filtro de canal), abre o
  detalhe só de quem ainda não está em `rastreio` (para NF, `marketplaceOrderId`, SLA), escolhe quem consultar pela
  prioridade, consulta `GET /shipment_order/invoice/{nf}`, converte com as regras puras e grava (upsert).
  Apaga finalizados com mais de 30 dias e não encontrados fora da janela.
- Regras puras testadas: mapeamento estado → situação, atrasado, volume menos avançado, extração do que se grava
  (teste garante que nenhum campo de `end_customer` nem `additional_information` do comprovante sai), prioridade e
  teto de consultas, tratamento de 404 e 429.
- Saída no log: `Rastreio: N acompanhados, X consultados, Y não encontrados, Z 429, T s`.

### API (`functions/api/pedidos/rastreio.js`)
- `GET /api/pedidos/rastreio` → cartões (contagens) + lista (sem histórico), `atualizado`. Exige aba `pedidos`.
- `GET /api/pedidos/rastreio?q=<texto>` → busca: pedido_id exato ou começando com o texto, `numero_mkt` contendo o
  texto, ou `nf` igual. Devolve até 10 resultados, com histórico.

### Tela (sub-aba "Rastreio" em `public/js/views/pedidos.js`)
```
Pedidos:  Site · Marketplaces · Rastreio · Histórico dos marketplaces
[ Nº do pedido ou da nota fiscal...            ] [Buscar]
 Aguardando coleta 12 | Em trânsito 140 | Saiu p/ entrega 9 | Atrasados 6 | Problema 2 | Entregues hoje 31
 Transportadora [Todas ▾]                                   Atualizado às 14:37
 Pedido · Canal · Transportadora · NF · Situação · Último evento · Previsão
```
Resultado da busca:
```
 Pedido 1682…-01 · Site · Azul Cargo · NF 341143
 ● Em trânsito — Campinas - Em transferência entre filiais (23/12 09:43)
 Previsão: 26/12 · no prazo                    [Copiar link de rastreio]
 ▸ Histórico (6 eventos)          consultado às 14:37
```
- Número na sub-aba: Atrasados + Problema na entrega (alerta quando > 0).
- Visual igual ao resto (cartões, `htmlSubAbas`, tabela), celular legível.

### Instância (`bisturi-automacoes`, PR à parte)
- Secret `INTELIPOST_API_KEY` (gravado pelo usuário pela tela do GitHub, ou por `gh secret set` lendo o arquivo
  sem imprimir — com OK).
- Passo novo **"Coletar rastreio"** no `painel-despacho.yml`, depois de "Coletar pedidos do site", com
  `if: !cancelled() && steps.despacho.conclusion != 'skipped'`, env só desse passo.
- `agenda.rastreio` no `painel/config.json` igual a `agenda.travados` (selo de coleta atrasada).
- README (seção Prazo de despacho ganha o passo) e vigia se preciso.
- Versão do produto: v0.13.0, `PAINEL_VERSAO` atualizado antes do merge do PR da instância (mesma ordem de sempre).

## Fica com o construtor
- Concorrência e teto exatos (dentro da meta de ~30 s), janela exata (15 dias como ponto de partida).
- Detalhes de layout e textos curtos da tela.
- Onde o mapa de estados fica (constante nas regras puras).

## Pendente do usuário
- Dar acesso ao painel (Access + cadastro com perfil Atendimento) às pessoas do atendimento que vão usar.
