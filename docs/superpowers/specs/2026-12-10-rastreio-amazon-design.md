# Rastreio da Amazon (DBA) no painel

Data: 10/12/2026 · Status: aguardando aprovação do usuário

## Por quê
Na sub-aba Pedidos › Marketplaces, o pedido faturado mostra **Coletado / Não coletado** a partir do rastreio da
Intelipost (v0.14.0) e da Raia (v0.15.1). A **Amazon (afiliado `MZN`, pedidos `MZN-<orderId>_DBA`)** tem o maior
volume e ainda fica de fora. Quem coleta é a própria Amazon (DBA, "Amazon Logistics", carrier `AMZBR`), então o
pedido aparece como "Aguardando coleta" só pela regra de prazo. Se a Amazon não coleta, ninguém percebe a tempo.

Em 10/12 a Bisturi ganhou acesso à **SP-API** (aplicativo privado "Painel Bisturi Rastreio", só a função
"Inventário e rastreamento de pedidos", sem dado pessoal). Teste real só de leitura, com 4 pedidos DBA:
- os 2 faturados hoje vieram com `packages[].packageStatus = PENDING / PENDING_PICK_UP`;
- os 2 de 07–08/12 vieram com `IN_TRANSIT / PICKED_UP`.

## Metas
- Pedido Amazon DBA faturado ganha linha na tabela `rastreio`, na mesma forma das linhas da Intelipost e da Raia.
  Com isso, **sem mexer em tela nem nas regras do despacho**:
  - aba Marketplaces: Coletado / Não coletado para MZN;
  - sub-aba Rastreio: MZN entra nos cartões e na lista, e "Problema na entrega" (extraviado, recusado,
    devolvido etc.) vira alerta.
- A coleta roda no job `painel-despacho.yml` (de 30 em 30 min no expediente), como **passo próprio**: se falhar, não
  derruba os outros passos.

## Não-metas (ficam para depois, um de cada vez)
- Extras que a API também oferece: aviso de cancelamento, anúncios inativos/com problema/sem estoque (relatórios),
  devoluções, repasse do pedido. O usuário quer todos depois, a coleta primeiro.
- Magalu (outra frente) e pedidos FBA (não existem hoje: todos os MZN no despacho são `_DBA`).
- Aviso por e-mail ou issue: tudo fica só no painel.
- Nenhuma escrita na SP-API (nada de feeds), só GET.

## Antimetas (o que faria falhar, mesmo funcionando)
- Gravar dado pessoal. A função aprovada nem dá acesso, e o coletor **nunca** pede `includedData=BUYER` ou
  `RECIPIENT`. `shipFromAddress` (endereço da própria Bisturi) também não é gravado.
- Ligar o pacote ao pedido errado.
- Credencial (client secret, refresh token, access token) aparecer em log, erro ou no navegador.
- Estourar o limite da Amazon a ponto de bloquear o aplicativo.

## Fonte: SP-API Orders v2026-01-01
- Token: `POST https://api.amazon.com/auth/o2/token` (`grant_type=refresh_token`, `refresh_token`, `client_id`,
  `client_secret`), devolve `access_token` válido por 1 h. Secrets `AMAZON_CLIENT_ID`, `AMAZON_CLIENT_SECRET` e
  `AMAZON_REFRESH_TOKEN` (valores em `Documentos\Amazon\sp-api.txt`, nunca impressos).
- Base `https://sellingpartnerapi-na.amazon.com`, header `x-amz-access-token`. Marketplace Brasil `A2Q3Y263D00KWC`.
- **Lote:** `GET /orders/2026-01-01/orders?marketplaceIds=A2Q3Y263D00KWC&lastUpdatedAfter=<ISO>&fulfilledBy=MERCHANT
  &includedData=FULFILLMENT,PACKAGES&maxResultsPerPage=100` (+ `paginationToken`). Limite **0,0056/s com reserva de
  20**, ou seja, 1 chamada a cada 3 min, com 20 de folga.
  - "Atualização" é qualquer mudança feita pela Amazon ou pelo vendedor. No teste, os 2 pedidos coletados tinham
    `lastUpdatedTime` 09/12 18:18 UTC, os dois no mesmo segundo, o que sugere que a coleta atualiza o pedido.
    **Não é garantido**, por isso existe a conferência individual (abaixo).
- **Individual:** `GET /orders/2026-01-01/orders/{orderId}?includedData=FULFILLMENT,PACKAGES`. Limite 0,5/s com
  reserva de 30.
- Campos usados:
  - `orderId`, `lastUpdatedTime`;
  - `fulfillment.fulfillmentStatus` (PENDING…, UNSHIPPED, PARTIALLY_SHIPPED, SHIPPED, CANCELLED, UNFULFILLABLE);
  - `fulfillment.deliverByWindow.latestDateTime` (prazo de entrega ao cliente);
  - `packages[]`: `carrier`, `shippingService`, `trackingNumber`, `shipTime`, `createdTime` e
    `packageStatus.{status, detailedStatus}`.
- `detailedStatus`: PENDING_SCHEDULE, PENDING_PICK_UP, PENDING_DROP_OFF, PENDING_CARRIER_SCAN, LABEL_CANCELLED,
  PICKED_UP, DROPPED_OFF, AT_ORIGIN_FC, AT_DESTINATION_FC, OUT_FOR_DELIVERY, DELIVERED, REJECTED_BY_BUYER,
  UNDELIVERABLE, RETURNING_TO_SELLER, RETURNED_TO_SELLER, LOST, DAMAGED. `status`: PENDING, IN_TRANSIT, SHIPPED,
  DELIVERED, CANCELLED, UNDELIVERABLE.
- **A API não dá a hora real da coleta nem da entrega.** A documentação diz que `shipTime` é a entrega à
  transportadora, mas no teste ele veio no **futuro** (11/12) para um pedido já coletado, ou seja, é o horário
  agendado. Não é usado como hora da coleta.

## Abordagens (escolha do usuário: A)
- **A, escolhida: busca em lote** pelos pedidos atualizados desde a última rodada, com uma conferência individual
  pequena para quem está perto do alerta. 1 chamada de lote por rodada cobre ~32 pedidos por dia.
- **B: pedido a pedido** (`getOrder` para cada MZN aberto no painel). Mais simples de entender, mas são 60 a 100
  chamadas por rodada a 0,5/s: 2 a 3 min de job e mais chance de bater no limite. Descartada.
- **C: notificações da Amazon** (`ORDER_STATUS_CHANGE` via fila SQS da AWS). Tempo real, mas exige conta e fila na
  AWS. Descartada.

## Desenho

### Banco
Nenhuma migração. A coluna `fonte` (0011) passa a aceitar `'amazon'`.

### Coletor `coletores/coletar-amazon.mjs` + regras puras `coletores/amazon-regras.mjs` + cliente `coletores/amazon.mjs`
**Cliente (`criarAmazon({clientId, clientSecret, refreshToken, fetch, esperar, relogio})`):**
- Pega o token LWA uma vez por rodada.
- Faz só GET na SP-API, timeout de 10 s.
- Em 429, 5xx, timeout ou erro de rede: até 3 tentativas. No 429, respeita `Retry-After`/espera curta.
- Lança erro se faltar credencial. Mensagens de erro sem query, sem tokens e sem segredos.
- `buscar(desdeIso, {prazoMs})` pagina o lote. Quando o orçamento acaba, devolve o parcial marcado como incompleto,
  como na Raia.
- `pedido(orderId)` faz a consulta individual.

**Rodada (`rodarAmazon`):**
1. Sem `cfg.rastreio.amazon`, registra "Amazon desligada" e retorna.
2. **Lote:** `lastUpdatedAfter` = (início da última coleta `amazon` com sucesso − 2 h). Sem coleta anterior, ou com
   uma anterior a mais de 3 dias: agora − 3 dias. A margem cobre rodada que falhou e relógio. Orçamento de 60 s.
3. **Ligação Amazon → painel:** `pedido_id = 'MZN-' + orderId + '_DBA'`, que precisa existir em
   `despacho_historico` (já faturado). Se não existir, pula e conta em "sem ligação". Pedido não faturado ainda não
   entra.
4. **Conferência individual** com `getOrder`, até **20 por rodada**, nesta ordem de prioridade:
   1. linhas `fonte='amazon'` ainda `aguardando` cujo `despacho_historico.prazo` cai **hoje ou antes** (dia local) e
      que não foram consultadas na última hora, com o prazo mais antigo primeiro. Como o job roda até 18:07, o pedido
      do dia é reconferido a cada rodada da tarde, e a última rodada deixa o estado certo antes da virada do dia, que é
      quando o "Não coletado" aparece. Assim o alerta nunca nasce só de uma atualização que o lote não trouxe;
   2. faturados no despacho que ainda não têm linha `amazon` (primeira vez);
   3. linhas em `transito` ou `saiu` não consultadas há 24 h (a mais antiga primeiro), para que extravio, recusa ou
      entrega não dependam só do lote.
5. **Situação** (mesmas chaves de `SITUACOES`), pelo `detailedStatus` de cada pacote:
   - `aguardando`: PENDING_SCHEDULE, PENDING_PICK_UP, PENDING_DROP_OFF, PENDING_CARRIER_SCAN, LABEL_CANCELLED;
   - `transito`: PICKED_UP, DROPPED_OFF, AT_ORIGIN_FC, AT_DESTINATION_FC;
   - `saiu`: OUT_FOR_DELIVERY;
   - `entregue`: DELIVERED;
   - `problema`: REJECTED_BY_BUYER, UNDELIVERABLE, RETURNING_TO_SELLER, RETURNED_TO_SELLER, LOST, DAMAGED;
   - `detailedStatus` desconhecido ou ausente: cai no `status` (PENDING → aguardando, IN_TRANSIT/SHIPPED → transito,
     DELIVERED → entregue, CANCELLED → cancelado, UNDELIVERABLE → problema).

   Com vários pacotes, vale a mesma `ORDEM` da Intelipost: problema manda, depois o menos avançado. Com
   `fulfillmentStatus = CANCELLED`, fica `cancelado`. Sem pacote: `aguardando`.
6. **`coletado_em`:** na primeira rodada em que o pedido aparece num estado posterior à coleta e a linha anterior não
   tinha `coletado_em`. **Todo estado fora do grupo `aguardando` conta como coletado**, inclusive os de problema
   (LOST, DAMAGED, UNDELIVERABLE, REJECTED_BY_BUYER, RETURNING/RETURNED_TO_SELLER): a Amazon só informa esses estados
   quando o pacote já está com a transportadora. Cancelado não conta.
   - se o `detailedStatus` é PICKED_UP ou DROPPED_OFF e `lastUpdatedTime` ≤ agora, usa `lastUpdatedTime`, que no
     teste bateu com o horário provável da coleta;
   - senão, usa a hora da rodada.

   Depois disso, fica mantido entre rodadas. `entregue_em` segue a mesma ideia com DELIVERED.
7. **Histórico:** a API só dá o estado atual. O coletor **acumula** o histórico: acrescenta
   `{em, estado: detailedStatus, mensagem: rótulo em português}` quando o `detailedStatus` muda em relação à linha
   anterior, mantendo os 20 mais recentes.
8. **Linha gravada** (via `linhaCompleta`):
   - `pedido_id`, `numero_mkt` = `orderId`, `canal` = o do despacho;
   - `nf` = null, `nf_emissao` = `despacho_historico.faturado`;
   - `transportadora` = "Amazon" (carrier `AMZBR`; outro carrier aparece como veio);
   - `metodo` = `shippingService` + código de rastreio (ex.: "Std EZ National · TBR492422037");
   - `estado` = `detailedStatus`, `estado_rotulo` = rótulo em português, `situacao`;
   - `ultimo_evento` = rótulo, `ultimo_evento_em` = quando mudou (ou `lastUpdatedTime` na primeira vez);
   - `previsao` = `deliverByWindow.latestDateTime`, `previsao_original` = a primeira previsão vista;
   - `entregue_em`, `link` = null (a Amazon não tem página pública de rastreio para TBR), `comprovante` = null;
   - `historico`, `encontrado` = 1, `consultado`/`atualizado` = agora;
   - `finalizado` = agora se entregue ou cancelado (o anterior é mantido);
   - `coletado_em`, `fonte` = 'amazon'.
9. Um `aplicar` só (upsert por `pedido_id`), limpeza própria igual à da Raia (finalizadas há mais de 30 dias,
   abertas há mais de 60), `registrarColeta(d1, { fonte: 'amazon', ... })` e log:
   `Amazon: N no lote, N conferidos, N gravados, N sem ligação, X s`.

### Ajustes no que já existe
- A Intelipost já só consulta `fonte='intelipost'` e não sobrescreve linha de outra fonte (v0.15.0). MZN continua
  em `rastreio.semIntelipost`.
- `config.mjs`: valida `rastreio.amazon = { marketplaceId (padrão A2Q3Y263D00KWC) }`.

### Tela
Sem mudança obrigatória. A transportadora aparece como "Amazon" e o método traz o código TBR, que dá para consultar
no Seller Central.

### Operação (cada passo com OK do usuário)
1. PR, revisão, merge, tag `v0.16.0`, `PAINEL_VERSAO=v0.16.0` e deploy (sem migração).
2. Secrets `AMAZON_CLIENT_ID`, `AMAZON_CLIENT_SECRET` e `AMAZON_REFRESH_TOKEN` no `bisturi-automacoes`.
3. PR da instância: `"amazon": {}` em `rastreio` e passo "Coletar rastreio da Amazon" no `painel-despacho.yml`,
   depois do da Raia, com o mesmo `if` e `timeout-minutes: 3`.
4. Rodada manual, conferir o log e buscar no painel 1 pedido MZN coletado e 1 aguardando.

## Decisões minhas (para conferir)
- Lote por `lastUpdatedAfter` com margem de 2 h. Rodada incompleta (orçamento esgotado) não avança a janela.
- Conferência individual de até 20 por rodada: primeiro os aguardando com prazo hoje ou antes, depois os novos,
  depois trânsito/saiu parados há 24 h.
- Estado de problema visto pela primeira vez conta como coletado (revisão de 10/12).
- Hora da coleta = `lastUpdatedTime` quando o pacote acabou de ser coletado, senão a hora da rodada. `shipTime` é
  ignorado.
- Código TBR no campo `metodo`, para não criar coluna nova. Sem link.
- LABEL_CANCELLED conta como aguardando (a etiqueta costuma ser refeita). Se o pedido foi cancelado, o
  `fulfillmentStatus` manda.
- Versão 0.16.0 (sem migração, mas é recurso novo).

## Para o construtor
- Conferir com um GET real no início (só leitura) se o lote com `lastUpdatedAfter` traz um pedido que acabou de
  mudar para PICKED_UP. Se não trouxer, a conferência individual cobre, e é preciso registrar isso no plano.
- Formato exato do `paginationToken` e da resposta do lote (`orders[]` e onde vem o token).
- Testes no padrão do repositório (`node --test`), com respostas falsas montadas a partir do teste real, sem PII.
