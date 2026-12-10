# Rastreio da Amazon (DBA) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** os pedidos Amazon DBA faturados ganham linha na tabela `rastreio` (`fonte = 'amazon'`), lida da SP-API
só com GET. Com isso, Marketplaces e Rastreio mostram Coletado / Não coletado sem mudança de tela.

**Architecture:** são três arquivos novos, no molde da Raia: regras puras (`amazon-regras.mjs`), cliente HTTP
(`amazon.mjs`) e coletor (`coletar-amazon.mjs`). O coletor faz a busca em lote por `lastUpdatedAfter` e depois a
conferência individual de até 20 pedidos. A ligação é pelo `pedido_id` do despacho (`MZN-<orderId>_DBA`). Não há
migração.

**Tech Stack:** Node ≥ 22.5 ESM, `node --test`, D1 (`criarD1Falso` nos testes), `fetch` nativo.

**Spec:** `docs/superpowers/specs/2026-12-10-rastreio-amazon-design.md`

## Global Constraints
- Só GET na SP-API. Nunca pedir `includedData=BUYER` ou `RECIPIENT`. Nunca gravar `shipFromAddress` nem dado pessoal.
- Credenciais (client id, client secret, refresh token, access token) nunca em log, erro, URL de erro ou retorno.
  Erros passam por `limparErro(e, segredos)`.
- Token LWA: `POST https://api.amazon.com/auth/o2/token`, form-urlencoded `grant_type=refresh_token`,
  `refresh_token`, `client_id`, `client_secret`. Resposta `{access_token, expires_in: 3600}`.
- Base SP-API `https://sellingpartnerapi-na.amazon.com`, header `x-amz-access-token`. Marketplace padrão
  `A2Q3Y263D00KWC`.
- Lote: `GET /orders/2026-01-01/orders?marketplaceIds=<mkt>&lastUpdatedAfter=<ISO>&fulfilledBy=MERCHANT&includedData=FULFILLMENT,PACKAGES&maxResultsPerPage=100`
  e, na página seguinte, `&paginationToken=<pagination.nextToken>`. Resposta
  `{orders[], pagination?: {nextToken}, lastUpdatedBefore}`. Limite 0,0056/s com reserva de 20.
- Individual: `GET /orders/2026-01-01/orders/{orderId}?includedData=FULFILLMENT,PACKAGES`, resposta `{order}`.
  Limite 0,5/s com reserva de 30.
- Timeout de 10 s por chamada; 3 tentativas no total para 429, 5xx, timeout ou erro de rede; orçamento de 60 s por
  rodada.
- `pedido_id` do painel = `MZN-` + `orderId` + `_DBA`.
- Commits com o autor `alvesblucas`, sem `Co-Authored-By` e sem nenhuma menção a IA. Versão 0.16.0.

## Review Focus
1. Lote que deixa passar uma mudança → o alerta de "Não coletado" não pode depender só dele. A conferência
   individual dos aguardando com prazo hoje ou antes é testada na Task 4.
2. Rodada que esgota o orçamento no meio do lote → grava o parcial e **não** avança a janela (Task 4).
3. Pedido cancelado sem pacote, ou pedido sem pacote ainda → `cancelado` e `aguardando`, sem quebrar (Task 1).
4. `detailedStatus` desconhecido → cai no `status` do pacote, nunca vira `undefined` (Task 1).
5. Segredo dentro de mensagem de erro (por exemplo, o corpo de erro do token LWA) → nunca sai no log (Tasks 2 e 4).

---

### Task 1: Regras puras da Amazon

**Files:**
- Create: `coletores/amazon-regras.mjs`
- Create: `test/fixtures/amazon-pedidos.json` (sintético, no formato real, sem PII)
- Test: `test/amazon-regras.test.mjs`

**Interfaces:**
- Consumes: `ORDEM`, `linhaCompleta` de `coletores/rastreio-regras.mjs`.
- Produces:
  - `ROTULOS: Record<string,string>` (rótulo em português de cada `detailedStatus`, mais `CANCELLED` e `SEM_PACOTE`);
  - `situacaoDoPacote(pacote) -> chave de SITUACOES`;
  - `estadoDoPedido(order) -> {estado, situacao, pacote|null}`;
  - `linhaDaAmazon(order, base, anterior, agoraIso) -> linha`, com `base = {pedido_id, canal, faturado}` e
    `anterior = {previsao_original, finalizado, coletado_em, entregue_em, historico, estado, ultimo_evento_em} | null`.

**Fixture:** um objeto `{ orders: [...] }`, com os pedidos neste formato:

```json
{ "orderId": "701-0000000-0000001", "createdTime": "2026-12-09T19:18:37.750Z", "lastUpdatedTime": "2026-12-10T10:56:12.821Z",
  "salesChannel": { "marketplaceId": "A2Q3Y263D00KWC" },
  "fulfillment": { "fulfillmentStatus": "SHIPPED", "fulfilledBy": "MERCHANT",
    "deliverByWindow": { "earliestDateTime": "2026-12-18T03:00:00Z", "latestDateTime": "2026-12-19T02:59:59Z" } },
  "packages": [ { "carrier": "AMZBR", "shippingService": "Std EZ National", "trackingNumber": "TBR000000001",
    "shipTime": "2026-12-10T21:00:00Z", "createdTime": "2026-12-10T10:55:00.000Z",
    "packageStatus": { "status": "PENDING", "detailedStatus": "PENDING_PICK_UP" } } ] }
```

São 6 pedidos, nesta ordem:
1. `701-0000000-0000001`: PENDING_PICK_UP.
2. `701-0000000-0000002`: PICKED_UP, `lastUpdatedTime` `2026-12-09T18:18:00.265Z`.
3. `701-0000000-0000003`: OUT_FOR_DELIVERY.
4. `701-0000000-0000004`: DELIVERED.
5. `701-0000000-0000005`: `fulfillmentStatus` CANCELLED, `packages` ausente.
6. `701-0000000-0000006`: LOST.

- [ ] **Step 1: Write the failing tests** em `test/amazon-regras.test.mjs` (`AGORA = '2026-12-10T15:00:00.000Z'`,
      `BASE = {pedido_id:'MZN-701-0000000-0000001_DBA', canal:'Amazon', faturado:'2026-12-10T10:51:15.636Z'}`):
  - `situacaoDoPacote mapeia cada detailedStatus`:
    - aguardando: PENDING_SCHEDULE, PENDING_PICK_UP, PENDING_DROP_OFF, PENDING_CARRIER_SCAN, LABEL_CANCELLED;
    - transito: PICKED_UP, DROPPED_OFF, AT_ORIGIN_FC, AT_DESTINATION_FC;
    - saiu: OUT_FOR_DELIVERY; entregue: DELIVERED;
    - problema: REJECTED_BY_BUYER, UNDELIVERABLE, RETURNING_TO_SELLER, RETURNED_TO_SELLER, LOST, DAMAGED.
  - `detailedStatus desconhecido cai no status`: `{status:'IN_TRANSIT', detailedStatus:'XYZ'}` → transito;
    PENDING → aguardando; SHIPPED → transito; DELIVERED → entregue; CANCELLED → cancelado; UNDELIVERABLE → problema;
    sem `packageStatus` → aguardando.
  - `estadoDoPedido`:
    - pedido 5 → `{estado:'CANCELLED', situacao:'cancelado', pacote:null}`;
    - pedido sem pacotes e não cancelado → `{estado:'SEM_PACOTE', situacao:'aguardando'}`;
    - com 2 pacotes (DELIVERED + LOST) → situacao `problema`, estado `LOST`;
    - com 2 pacotes (PICKED_UP + PENDING_PICK_UP) → `aguardando`, porque vale a `ORDEM` de `rastreio-regras`.
  - `linhaDaAmazon do aguardando`, pedido 1, sem anterior:
    - `fonte:'amazon'`, `numero_mkt:'701-0000000-0000001'`, `canal:'Amazon'`, `nf:null`;
    - `nf_emissao: BASE.faturado`, `transportadora:'Amazon'`, `metodo:'Std EZ National · TBR000000001'`;
    - `estado:'PENDING_PICK_UP'`, `estado_rotulo:'Aguardando coleta'`, `situacao:'aguardando'`;
    - `coletado_em:null`, `previsao:'2026-12-19T02:59:59Z'`, `previsao_original` igual, `link:null`;
    - `finalizado:null`, `encontrado:1`, `consultado:AGORA`;
    - `historico` com 1 item `{em:'2026-12-10T10:56:12.821Z', estado:'PENDING_PICK_UP', mensagem:'Aguardando coleta'}`.
  - `coletado_em = lastUpdatedTime quando acabou de ser coletado`: pedido 2 → `coletado_em:'2026-12-09T18:18:00.265Z'`,
    situacao `transito`.
  - `coletado_em = agora quando já passou da coleta`: pedido 3 → `coletado_em: AGORA`, situacao `saiu`.
  - `problema visto pela primeira vez conta como coletado`: pedido 6 → `coletado_em: AGORA`, situacao `problema`,
    `estado_rotulo:'Extraviado'`.
  - `lastUpdatedTime no futuro não é usado`: pedido 2 com `lastUpdatedTime` = AGORA + 1 h → `coletado_em: AGORA`.
  - `entregue`: pedido 4 → `entregue_em` = o `lastUpdatedTime` dele, `finalizado: AGORA`, `coletado_em: AGORA`.
  - `cancelado`: pedido 5 → `situacao:'cancelado'`, `coletado_em:null`, `finalizado:AGORA`, `metodo:null`.
  - `mantém o anterior`: com `anterior = {coletado_em:'X', entregue_em:null, previsao_original:'P0', finalizado:null,
    estado:'PICKED_UP', ultimo_evento_em:'E0', historico: JSON de 1 item}` e o pedido 2 → `coletado_em:'X'`,
    `previsao_original:'P0'`, `ultimo_evento_em:'E0'`, histórico com o mesmo item (sem duplicar).
  - `acumula histórico na mudança`: anterior com estado PICKED_UP e 1 item, mais o pedido 3 → histórico com 2 itens,
    o novo primeiro (`estado:'OUT_FOR_DELIVERY'`, `mensagem:'Saiu para entrega'`), e `ultimo_evento_em` atualizado.
  - `histórico fica com 20 itens`: anterior com 20 itens e estado diferente → 20 itens, o mais antigo sai.
  - `transportadora diferente de AMZBR aparece como veio`: `carrier:'CORREIOS'` → `transportadora:'CORREIOS'`.
  - `linha não tem campo de dado pessoal`: as chaves de `linhaDaAmazon(...)` são exatamente as de `COLUNAS`.

- [ ] **Step 2: Run the tests to verify they fail**
  Run: `node --test test/amazon-regras.test.mjs`
  Expected: FAIL (módulo `amazon-regras.mjs` não existe)

- [ ] **Step 3: Implement `coletores/amazon-regras.mjs`**
  - `ROTULOS`:
    - PENDING_SCHEDULE 'Aguardando agendamento da coleta', PENDING_PICK_UP 'Aguardando coleta',
      PENDING_DROP_OFF 'Aguardando postagem', PENDING_CARRIER_SCAN 'Aguardando leitura da transportadora',
      LABEL_CANCELLED 'Etiqueta cancelada';
    - PICKED_UP 'Coletado', DROPPED_OFF 'Postado', AT_ORIGIN_FC 'No centro de origem',
      AT_DESTINATION_FC 'No centro de destino', OUT_FOR_DELIVERY 'Saiu para entrega', DELIVERED 'Entregue';
    - REJECTED_BY_BUYER 'Recusado pelo destinatário', UNDELIVERABLE 'Não foi possível entregar',
      RETURNING_TO_SELLER 'Voltando para a loja', RETURNED_TO_SELLER 'Devolvido à loja', LOST 'Extraviado',
      DAMAGED 'Avariado';
    - CANCELLED 'Pedido cancelado', SEM_PACOTE 'Sem etiqueta ainda'.
  - Estado desconhecido: o rótulo é o próprio código.
  - O momento da mudança (`mudou`) é o `lastUpdatedTime` se for ≤ agora, senão `agoraIso`.
  - `coletado_em = anterior?.coletado_em ?? (situação ∉ {aguardando, cancelado} ? (estado ∈ {PICKED_UP, DROPPED_OFF} ? mudou : agoraIso) : null)`.
  - `entregue_em` segue a mesma ideia: com estado DELIVERED, vale `mudou`.
  - Histórico: JSON, o mais novo primeiro, no máximo 20 itens. Ganha um item novo só quando
    `estado !== anterior?.estado`.

- [ ] **Step 4: Run the tests to verify they pass**
  Run: `node --test test/amazon-regras.test.mjs`
  Expected: PASS

- [ ] **Step 5: Commit**
  ```bash
  git add coletores/amazon-regras.mjs test/amazon-regras.test.mjs test/fixtures/amazon-pedidos.json
  git commit -m "feat(amazon): regras puras do rastreio DBA (situação, coleta, histórico)"
  ```

### Task 2: Cliente SP-API (só leitura)

**Files:**
- Create: `coletores/amazon.mjs`
- Test: `test/amazon.test.mjs`

**Interfaces:**
- Produces: `criarAmazon({clientId, clientSecret, refreshToken, marketplaceId='A2Q3Y263D00KWC', fetch, esperar, relogio})`,
  que devolve `{ stats, buscar(desdeIso, {prazoMs}) -> order[], pedido(orderId) -> order|null }`.
  - Com o orçamento esgotado, `buscar` lança `Error` com `{esgotado:true, parcial: order[]}`, como na Raia.
  - `pedido` devolve null quando a resposta é 404.

- [ ] **Step 1: Write the failing tests** (com `fetch` falso que registra as chamadas):
  - `exige as 3 credenciais`: faltando qualquer uma, lança `AMAZON_CLIENT_ID vazia`, `AMAZON_CLIENT_SECRET vazia`
    ou `AMAZON_REFRESH_TOKEN vazia`.
  - `pega o token uma vez e usa no header`:
    - 2 chamadas de `pedido` geram 1 POST ao LWA, com corpo form `grant_type=refresh_token&refresh_token=…&client_id=…&client_secret=…`;
    - as duas chamadas ao `GET .../orders/2026-01-01/orders/701-1?includedData=FULFILLMENT%2CPACKAGES` levam
      `x-amz-access-token`.
  - `buscar pagina`:
    - a 1ª resposta é `{orders:[a], pagination:{nextToken:'T1'}}` e a 2ª é `{orders:[b]}` → devolve `[a, b]`;
    - a 2ª URL tem `paginationToken=T1`;
    - a 1ª URL tem `marketplaceIds=A2Q3Y263D00KWC`, `lastUpdatedAfter=<desde>`, `fulfilledBy=MERCHANT`,
      `includedData=FULFILLMENT%2CPACKAGES` e `maxResultsPerPage=100`;
    - nenhuma URL tem `BUYER` nem `RECIPIENT`.
  - `429 repete e respeita Retry-After`: um 429 com `Retry-After: 2` seguido de um 200 → `esperar` chamado com 2000.
    Três 429 seguidos → lança `-> 429 (tentativas esgotadas)`.
  - `orçamento esgotado no meio da paginação`: com o `relogio` falso passando do limite antes da 2ª página → lança
    com `esgotado:true` e `parcial` = a 1ª página.
  - `pedido 404 devolve null`.
  - `erro do LWA não vaza segredo`: o LWA responde 400 com corpo contendo o refresh token → a mensagem é
    `token LWA -> 400` e não contém o token nem o secret.
  - `timeout sem URL na mensagem`: o `fetch` lança `TimeoutError` → a mensagem é
    `GET /orders: sem resposta (tempo esgotado)`, sem query.

- [ ] **Step 2: Run the tests to verify they fail**
  Run: `node --test test/amazon.test.mjs`
  Expected: FAIL (módulo não existe)

- [ ] **Step 3: Implement `coletores/amazon.mjs`** no molde de `coletores/raia.mjs`:
  - `get(caminho, rotulo, limite)` com 3 tentativas;
  - espera do 429 = `Retry-After` em segundos × 1000 quando houver, senão `1000 × (tentativa + 1)`;
  - token obtido sob demanda e guardado. Se um GET devolver 403, renova o token **uma vez** e repete;
  - rótulo dos erros: `/orders` (lote e individual) e `token LWA`.

- [ ] **Step 4: Run the tests to verify they pass**
  Run: `node --test test/amazon.test.mjs`
  Expected: PASS

- [ ] **Step 5: Commit**
  ```bash
  git add coletores/amazon.mjs test/amazon.test.mjs
  git commit -m "feat(amazon): cliente SP-API só leitura (LWA, lote paginado, pedido)"
  ```

### Task 3: Config `rastreio.amazon`

**Files:**
- Modify: `coletores/config.mjs` (validação ao lado de `rastreio.raia`, linhas ~124-153)
- Test: `test/config.test.mjs`

**Interfaces:**
- Produces: `cfg.rastreio.amazon = { marketplaceId: string }` quando a config traz `rastreio.amazon`. Sem ela, a
  chave não existe.

- [ ] **Step 1: Write the failing tests**:
  - `rastreio.amazon {} vira marketplaceId padrão` → `{marketplaceId:'A2Q3Y263D00KWC'}`;
  - `rastreio.amazon com marketplaceId próprio` → mantém o valor;
  - `rastreio.amazon inválido` (`'x'`, `{marketplaceId: 3}`, `{marketplaceId:'a b'}`) → lança e a mensagem contém
    `rastreio.amazon:`;
  - `sem rastreio.amazon não cria a chave`.

- [ ] **Step 2: Run** `node --test test/config.test.mjs` — Expected: FAIL nos 4 casos novos.
- [ ] **Step 3: Implement**: `marketplaceId` opcional, validado por `/^[A-Z0-9]+$/`. Mensagem:
      `rastreio.amazon: { marketplaceId: código do marketplace (opcional, padrão A2Q3Y263D00KWC) }`.
- [ ] **Step 4: Run** `node --test test/config.test.mjs` — Expected: PASS
- [ ] **Step 5: Commit**
  ```bash
  git add coletores/config.mjs test/config.test.mjs
  git commit -m "feat(config): rastreio.amazon"
  ```

### Task 4: Coletor `coletar-amazon.mjs`

**Files:**
- Create: `coletores/coletar-amazon.mjs`
- Test: `test/coletar-amazon.test.mjs` (no molde de `test/coletar-raia.test.mjs`: `criarD1Falso`, `amazonFalsa`,
  `montar`)

**Interfaces:**
- Consumes:
  - `linhaDaAmazon` (Task 1);
  - `criarAmazon` (Task 2);
  - `cfg.rastreio.amazon` (Task 3);
  - `upsertSql`, `sqlValor`, `criarD1Rest`, `aplicarComRetentativa` de `d1.mjs`;
  - `registrarColeta`, `limparErro` de `coletar-pedidos.mjs`;
  - `pastaTemporaria` de `coletar-travados.mjs`.
- Produces:
  - `rodarAmazon({agoraMs, segredos=[], orcamentoMs=60000}, {d1, amazon, cfg, aplicar, relogio=Date.now, log=console.log})`,
    que devolve `{lote, conferidos, gravados, semLigacao, ms, incompleto}` ou null (desligada);
  - `lerArgs(argv)`;
  - CLI `node coletores/coletar-amazon.mjs --config <arquivo>`, que lê `AMAZON_CLIENT_ID`, `AMAZON_CLIENT_SECRET`
    e `AMAZON_REFRESH_TOKEN`, mais `CF_*` como a Raia.

**Regras da rodada:**
1. **Janela:** `desde` = `ultimo_ok` da coleta `amazon` em `coletas` − 2 h. Sem `ultimo_ok`, ou com um mais antigo
   que agora − 3 dias: `desde` = agora − 3 dias.
2. **Despacho:** `SELECT pedido_id, marketplace, faturado, prazo FROM despacho_historico WHERE pedido_id LIKE 'MZN-%'`.
   `orderId` = a captura de `/^MZN-(.+)_DBA$/`; outros formatos são ignorados.
3. **Anteriores:** linhas `fonte='amazon'` com `previsao_original, finalizado, coletado_em, entregue_em, historico,
   estado, ultimo_evento_em, situacao, consultado`.
4. **Conferência:** só pedidos que não vieram no lote, até 20 no total, nesta ordem:
   1. anterior `aguardando` + dia local do `prazo` (ou do `faturado`, se o prazo for null) ≤ hoje + `consultado`
      há mais de 1 h, com o prazo mais antigo primeiro;
   2. no despacho sem linha `amazon`, com o faturado mais antigo primeiro;
   3. anterior `transito`/`saiu` com `consultado` há mais de 24 h, com o mais antigo primeiro.

   Erro num pedido: grava `Aviso: <pedido_id> pulado (...)` no log e segue. Orçamento esgotado: para a conferência.
5. Cada pedido (do lote ou da conferência) com ligação vira linha. Sem ligação, conta em `semLigacao`.
6. **Gravação:** um `aplicar` com o upsert, mais
   `DELETE ... fonte='amazon' AND finalizado < agora-30d` e `DELETE ... fonte='amazon' AND finalizado IS NULL AND nf_emissao < agora-60d`.
7. **Registro:** lote completo → `registrarColeta(d1, {fonte:'amazon', ok:1, registros: gravados})`. Lote
   incompleto → grava as linhas e registra `ok:0` com o erro
   `lote incompleto (orçamento esgotado); o resto na próxima`. Assim o `ultimo_ok` não avança e a próxima rodada
   pega de novo. Falha geral → `ok:0` com o erro limpo, depois lança.
8. **Log:** `Amazon: N no lote, N conferidos, N gravados, N sem ligação, X s`, mais ` (lote incompleto…)` quando
   for o caso.

- [ ] **Step 1: Write the failing tests** (`AGORA = 2026-12-10T15:00:00Z`; os pedidos vêm da fixture da Task 1; o
      despacho falso tem `prazo` e `faturado`):
  - `lerArgs exige --config`.
  - `desligada sem rastreio.amazon` → retorna null, log `Amazon desligada (sem rastreio.amazon na config).`, nenhuma
    chamada.
  - `grava os pedidos do lote ligados ao despacho`:
    - lote com os pedidos 1, 2 e 6; despacho com `MZN-701-0000000-0000001_DBA` e `MZN-701-0000000-0000002_DBA`;
    - resultado: 2 linhas com `fonte='amazon'`, `semLigacao: 1`;
    - log começa com `Amazon: 3 no lote`.
  - `janela usa ultimo_ok - 2h`: com `coletas` `amazon` `ultimo_ok='2026-12-10T14:30:00.000Z'`, `buscar` é chamado
    com `'2026-12-10T12:30:00.000Z'`. Sem `ultimo_ok`, com `'2026-12-07T15:00:00.000Z'`. Com `ultimo_ok` de 10 dias
    atrás, também com `'2026-12-07T15:00:00.000Z'`.
  - `confere o aguardando com prazo hoje que o lote não trouxe`:
    - anterior `aguardando` do pedido 1, consultado há 2 h, prazo `2026-12-11T02:59:59.000Z` (hoje, local);
    - lote vazio → `pedido('701-0000000-0000001')` é chamado;
    - a linha passa a `transito` quando o falso devolve PICKED_UP.
  - `não confere o aguardando consultado há menos de 1 h nem o de prazo amanhã`.
  - `confere no máximo 20, na ordem de prioridade`:
    - 25 aguardando vencidos → 20 chamadas a `pedido`, com os prazos mais antigos primeiro;
    - com 15 vencidos + 10 novos → os 15 vencidos e depois 5 novos.
  - `reconsulta trânsito parado há 24 h`: anterior `transito` consultado há 25 h → conferido; consultado há 23 h →
    não conferido.
  - `lote incompleto grava o parcial e não avança a janela`:
    - `buscar` lança `{esgotado:true, parcial:[pedido 1]}`;
    - a linha do pedido 1 é gravada;
    - `coletas.amazon` fica com `ok=0`, erro contendo `lote incompleto` e o `ultimo_ok` anterior mantido;
    - log contém `lote incompleto`.
  - `falha não vaza segredo`: `buscar` lança um erro com `segredo-xyz` na mensagem e `segredos:['segredo-xyz']` →
    `coletas.erro` não contém `segredo-xyz`, e a rodada lança.
  - `limpa linhas da amazon antigas e não toca nas de outra fonte`: linha `amazon` finalizada há 31 dias some; linha
    `raia` finalizada há 31 dias continua.
  - `mantém coletado_em entre rodadas`: 1ª rodada com o pedido 2 → `coletado_em` = `lastUpdatedTime`; 2ª rodada com
    o mesmo pedido em OUT_FOR_DELIVERY → `coletado_em` igual ao da 1ª e histórico com 2 itens.

- [ ] **Step 2: Run** `node --test test/coletar-amazon.test.mjs` — Expected: FAIL (módulo não existe)
- [ ] **Step 3: Implement `coletores/coletar-amazon.mjs`** seguindo as regras acima e a estrutura de
      `coletar-raia.mjs` (try/catch com `registrarColeta` de falha, CLI `principal()` com o `aplicar` por arquivo
      temporário).
- [ ] **Step 4: Run** `node --test test/coletar-amazon.test.mjs` — Expected: PASS
- [ ] **Step 5: Run the whole suite** `npm test` — Expected: todos passam (eram 525 antes desta branch).
- [ ] **Step 6: Commit**
  ```bash
  git add coletores/coletar-amazon.mjs test/coletar-amazon.test.mjs
  git commit -m "feat(amazon): coletor do rastreio DBA (lote + conferência individual)"
  ```

### Task 5: README, versão 0.16.0 e conferência real

**Files:**
- Modify: `README.md` (nova seção "Rastreio da Amazon (DBA)" depois de "Rastreio da Raia")
- Modify: `package.json`, `package-lock.json`, `public/js/versao.js` → `0.16.0`

- [ ] **Step 1: README.** A seção diz:
  - o comando e os 3 secrets (`AMAZON_CLIENT_ID`, `AMAZON_CLIENT_SECRET`, `AMAZON_REFRESH_TOKEN`);
  - só GET, sem dado pessoal (a função "Inventário e rastreamento de pedidos" nem dá acesso);
  - a ligação `MZN-<orderId>_DBA`;
  - o lote por `lastUpdatedAfter` (`ultimo_ok` − 2 h, no máximo 3 dias) e a conferência de até 20;
  - "Coletado" = primeiro estado posterior à coleta, com a hora estimada (`lastUpdatedTime` ou a hora da rodada);
  - a config `"rastreio": { "semIntelipost": ["MZN", ...], "amazon": {} }`;
  - rodar depois da Raia; a coleta `amazon` aparece em `coletas`.
- [ ] **Step 2: Versão.** `npm version 0.16.0 --no-git-tag-version` e `VERSAO = '0.16.0'` em `public/js/versao.js`.
- [ ] **Step 3: Run** `npm test` — Expected: todos passam, inclusive `versao.test.mjs`.
- [ ] **Step 4: Conferência real (só leitura, sem gravar no D1).** Rodar a versão local de `rodarAmazon` com um
      `aplicar` que só conta as linhas e um `d1` de leitura apontado para o D1 remoto (como no
      `scratchpad/raia-local.mjs`), com as credenciais de `Documentos\Amazon\sp-api.txt`. Expected: `N no lote` > 0,
      `gravados` > 0, nenhum erro, nenhuma credencial no console. Anotar os números no ledger.
- [ ] **Step 5: Commit**
  ```bash
  git add README.md package.json package-lock.json public/js/versao.js
  git commit -m "docs(amazon): README do rastreio DBA; v0.16.0"
  ```

## Fora deste plano (operação, cada passo com OK do usuário)
1. PR, merge, tag `v0.16.0`, `PAINEL_VERSAO` e deploy (sem migração).
2. Secrets `AMAZON_*` no `bisturi-automacoes`.
3. PR da instância: `"amazon": {}` e o passo "Coletar rastreio da Amazon" no `painel-despacho.yml`, depois da Raia,
   com o mesmo `if`, `timeout-minutes: 3` e o env `CF_*` + `AMAZON_*`.
4. Rodada manual e conferência no painel.
