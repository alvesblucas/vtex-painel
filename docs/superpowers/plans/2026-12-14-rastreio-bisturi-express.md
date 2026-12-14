# Rastreio da Bisturi Express (entrega própria) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** os pedidos faturados com entrega Bisturi Express (todos os canais) ganham linha na tabela `rastreio`
(`fonte = 'bisturi_express'`) e aparecem como Em entrega / Sem baixa / Atrasado / Entregue nas abas Rastreio e
Marketplaces. O "atrasado" conta só as noites em que o lote da integração do Winthor rodou. A API própria
(`api.bisturi.com.br`) entra como complemento, com limite rígido: ela traz "Aguardando saída", "Saiu para entrega"
(com a hora do despacho) e o entregue no mesmo dia.

**Architecture:** no molde de Raia/Amazon/Magalu. Há três partes:
- regras puras em `bisturi-express-regras.mjs`;
- um coletor próprio, `coletar-bisturi-express.mjs`, no job do despacho. Ele abre na OMS só os faturados novos e relê as linhas abertas uma vez por noite, depois das 20:30. Também guarda por pedido as noites com lote sem baixa (`noites_sem_baixa`) e por noite se houve lote (tabela `be_noites`);
- a rota e a tela, que só leem a coluna `noites_sem_baixa` e calculam a situação com `situacaoBE` (sem feriado e sem `atrasado()` genérico).

Migração 0013.

**Tech Stack:** Node ≥ 22.5 ESM, `node --test`, D1 (`criarD1Falso` nos testes), OMS da VTEX via `criarVtex` (só GET),
Cloudflare Pages Functions.

**Spec:** `docs/superpowers/specs/2026-12-14-rastreio-bisturi-express-design.md`, aprovado pelo usuário em 14/12, com o
**Adendo da API própria** (escolha A).

## Global Constraints
- **Só GET.**
  - A VTEX é a base.
  - A API própria só em `GET {base}/api/v1/order/tracking/{código}`, uma por vez, com no máximo `porRodada` (padrão 30)
    consultas por rodada e `intervaloMs` (padrão 2000) entre elas.
  - Timeout de 10 s. Na 1ª falha da rodada (timeout, rede ou 5xx), para a API até a próxima rodada. Sem retentativa.
  - Cada pedido é consultado no máximo a cada 60 min.
- Da resposta da API só se leem `orderWeb` e `status[]` (`status`, `date`, `hour`, `minute`). `customerName`,
  `customerId` e `amount` nunca saem da função que interpreta a resposta.
- Do pedido da OMS só se leem: `orderId`, `status`, `affiliateId`, `salesChannel`, `marketplaceOrderId`,
  `creationDate`, `shippingData.logisticsInfo[].{selectedDeliveryChannel, selectedSla, shippingEstimateDate}`,
  `packageAttachment.packages[].{courier, trackingNumber, trackingUrl, invoiceNumber, issuanceDate, courierStatus}`.
  Nada de `clientProfileData`, `address`, `customerName`, documentos ou telefones, nem em log.
- É BE quando há pelo menos um `logisticsInfo` com `selectedDeliveryChannel === 'delivery'` e **todos** os de entrega
  têm `selectedSla` com `/bisturi express/i`. As linhas de retirada no mesmo pedido não impedem. Retirada pura nunca é BE,
  mesmo com `courier` "BISTURI EXPRESS SG".
- Baixa = todo pacote com `courierStatus.finished === true` ou `courierStatus.deliveredDate` preenchido.
  `entregue_em` = `courierStatus.data[0].createDate` (o maior entre os pacotes). Se faltar, vale `deliveredDate`.
- Fuso `cfg.fusoHoras` (padrão −3). Releitura noturna depois das **20:30** locais (`HORA_RELEITURA = '20:30'`).
- Situação BE: `noites_sem_baixa` 0 → Em entrega · 1 → Sem baixa · ≥ 2 → Atrasado. "Sem baixa" e "Atrasado" só valem
  quando o dia de referência está nos **últimos 15 dias** (hoje e os 14 anteriores, `JANELA_ALERTA_DIAS = 15`). Fora
  disso, a situação é Em entrega.
- Rótulos (cópia exata): `em_entrega` "Em entrega", `aguardando_saida` "Aguardando saída", `saiu` "Saiu para entrega", `sem_baixa` "Sem baixa", `atrasado` "Atrasado", `entregue`
  "Entregue", `cancelado` "Cancelado". Evento da baixa: "Baixa no Winthor". Aviso da gaveta: "A hora da entrega não vem
  do Winthor. Baixa vista em dd/mm."
- A migração é **permitida** (seção "Regra das situações" do spec, que prevalece sobre o "sem migração" do item 4).
- `registrarColeta` com `fonte: 'bisturi_express'`; a chave da agenda tem de ser igual à fonte:
  `agenda.bisturi_express` (o spec escreve `bisturiExpress`; vale a fonte por causa do aviso de coleta atrasada).
- Limpeza igual à da Raia/Magalu: finalizadas há mais de 30 dias e abertas com NF há mais de 60 dias, só `fonte =
  'bisturi_express'`.
- Commits com o autor `alvesblucas`, **sem `Co-Authored-By` e sem nenhuma menção a IA** (regra do usuário). Versão
  **0.18.0**.

## Review Focus
1. **O lote da integração não rodou numa noite**, ou a releitura noturna falhou ou não aconteceu: nenhum pedido avança
   `noites_sem_baixa`. Isso evita vermelho falso na TV (Task 2).
2. **Releitura cortada pelo teto ou pelo orçamento:** grava os dados relidos, mas não incrementa ninguém e não registra a
   noite. A rodada seguinte refaz a noite sem contar duas vezes (Task 2).
3. **BE NIT com previsão igual à hora da compra e faturado no dia seguinte:** o dia de referência é o do
   faturamento, então o pedido não nasce "Sem baixa" (Task 1).
4. **Linha BE com `situacao = 'transito'` na aba Marketplaces:** não pode virar "Coletado" pelo `RAS_COLETADO`. Na aba
   Rastreio, a função genérica `atrasado()` (previsão < agora) não pode marcá-la como atrasada (Tasks 3 e 4).
5. **API de Alcântara fora do ar, lenta ou respondendo outro pedido** (`orderWeb` diferente): a rodada não trava
   (para na 1ª falha), a VTEX segue gravando, e nenhuma linha muda por resposta de outro pedido (Task 2B).

---

### Task 1: Migração 0013 e regras puras da Bisturi Express

**Files:**
- Create: `migrations/0013_rastreio_bisturi_express.sql`
- Create: `coletores/bisturi-express-regras.mjs`
- Create: `test/fixtures/be-pedidos.json` (pedidos OMS sintéticos, só os campos da Global Constraints)
- Modify: `test/migracoes.test.mjs`
- Test: `test/bisturi-express-regras.test.mjs`

**Interfaces:**
- Consumes: `linhaCompleta`, `COLUNAS` de `coletores/rastreio-regras.mjs`; `emissaoNF` de `travados-regras.mjs`.
- Produces:
  - `HORA_RELEITURA = '20:30'`, `JANELA_ALERTA_DIAS = 15`, `ROTULOS_BE: Record<situacaoBE, string>`;
  - `ehBisturiExpress(pedido) -> boolean`;
  - `baixaDoPedido(pedido) -> iso | null`;
  - `nomeTransportadora(courier) -> string`: "BISTURI EXPRESS NIT" vira "Bisturi Express NIT", e vazio vira "Bisturi
    Express";
  - `noiteDaReleitura(agoraMs, fuso) -> 'YYYY-MM-DD'`: o dia local de hoje se a hora local for ≥ 20:30, senão o de
    ontem;
  - `diaDeReferencia({previsao, nf_emissao}, fuso) -> 'YYYY-MM-DD' | null`: o maior entre os dois dias locais;
  - `houveLote(baixasIso: string[], dia, fuso) -> boolean`: alguma baixa cai no dia local `dia`;
  - `avancarNoites({noites_sem_baixa, previsao, nf_emissao}, dia, lote, fuso) -> number`: soma 1 quando há `lote` e
    `diaDeReferencia ≤ dia`;
  - `situacaoBE({situacao, estado, noites_sem_baixa, previsao, nf_emissao}, agoraMs, fuso) -> 'em_entrega' |
    'aguardando_saida' | 'saiu' | 'sem_baixa' | 'atrasado' | 'entregue' | 'cancelado'`.
    - Na janela de alerta, "Sem baixa" e "Atrasado" mandam.
    - Fora deles: `estado 'aguardando_saida'` vira `aguardando_saida`, `situacao 'saiu'` vira `saiu`, e o resto
      `em_entrega`;
  - `baixaDoUltimoLote(entregueIso, agoraMs, fuso) -> boolean`: o dia local da baixa é `noiteDaReleitura(agoraMs)`;
  - `linhaBE(pedido, base, anterior, agoraIso) -> linha`, com:
    - `base = {canal}`;
    - `anterior = {previsao_original, noites_sem_baixa, finalizado} | null`;
    - a linha tem as colunas de `linhaCompleta`, mais `noites_sem_baixa`, `na_agencia_em: null` e `fonte:
      'bisturi_express'`.

**Migração (texto exato):**
```sql
-- Bisturi Express (painel v0.18.0): noites em que o lote da integração do Winthor rodou sem trazer a baixa do pedido.
ALTER TABLE rastreio ADD COLUMN noites_sem_baixa INTEGER;
-- Pedidos faturados abertos na OMS que não são Bisturi Express (para não reabrir a cada rodada).
CREATE TABLE be_vistos (pedido_id TEXT PRIMARY KEY, criado TEXT NOT NULL);
-- Noites já relidas: lote = 1 se a integração lançou alguma baixa naquela noite.
CREATE TABLE be_noites (dia TEXT PRIMARY KEY, lote INTEGER NOT NULL, relido TEXT NOT NULL);
```

**Fixture** (`{ "pedidos": [...] }`, `status` `invoiced` salvo dito):
- `p1` BE NIT entregue:
  - entrega "Bisturi Express NIT", `shippingEstimateDate` `2026-12-10T19:00:00Z`;
  - pacote `courier` "BISTURI EXPRESS NIT", `trackingUrl` `http://rastreamento.bisturi.com.br/#/tracking/69343894`,
    `invoiceNumber` "403300", `issuanceDate` `2026-12-09T13:00:00Z`;
  - `courierStatus {finished:true, deliveredDate:'2026-12-10T19:00:00Z', data:[{createDate:'2026-12-10T23:03:00Z'}]}`.
- `p2` BE SG aberto: estimativa `2026-12-11T02:59:59Z`, NF `2026-12-09T15:00:00Z`, sem `courierStatus`.
- `p3` só retirada: `pickup-in-point`, SLA "Retirada na loja", courier "BISTURI EXPRESS SG".
- `p4` transportadora: entrega "Total Express".
- `p5` misto: entrega "Bisturi Express RJ" + um `logisticsInfo` de retirada.
- `p6` BE cancelado: `status` `canceled`.
- `p7` BE NIT 0bd: estimativa `2026-12-08T15:00:00Z` (a compra), NF `2026-12-09T12:00:00Z`.
- `p8` BE com duas linhas de entrega: "Bisturi Express Plus" com `2026-12-12T19:00:00Z` e "Bisturi Express NIT" com
  `2026-12-11T19:00:00Z`.

- [ ] **Step 1: Testes que falham** (`test/bisturi-express-regras.test.mjs`, fuso −3)
  - `ehBisturiExpress`: `p1`, `p2`, `p5`, `p6`, `p7`, `p8` → `true`; `p3`, `p4` → `false`; pedido sem `logisticsInfo` → `false`.
  - `baixaDoPedido(p1) === '2026-12-10T23:03:00Z'`; `p2` → `null`. Com dois pacotes e só um com baixa → `null`. Sem
    `data`, mas com `deliveredDate` → o `deliveredDate`.
  - `nomeTransportadora('BISTURI EXPRESS NIT') === 'Bisturi Express NIT'`; `''` → `'Bisturi Express'`.
  - `noiteDaReleitura`:
    - `2026-12-10T23:29:00Z` → `'2026-12-09'`;
    - `2026-12-10T23:30:00Z` → `'2026-12-10'`;
    - `2026-12-11T11:00:00Z` → `'2026-12-10'`.
  - `diaDeReferencia`: `p2` → `'2026-12-10'`; `p7` → `'2026-12-09'` (o dia do faturamento ganha).
  - `houveLote`:
    - `['2026-12-10T23:03:00Z']` com `'2026-12-10'` → `true`;
    - `['2026-12-10T02:00:00Z']` com `'2026-12-10'` → `false` (no fuso local é 09/12);
    - `[]` → `false`.
  - `avancarNoites` (referência 10/12):
    - `0` com dia `'2026-12-10'` e lote → `1`;
    - mesmo caso sem lote → `0`;
    - dia `'2026-12-09'` com lote → `0`.
  - `situacaoBE` (agora `2026-12-12T12:00:00Z`, referência 10/12):
    - `noites_sem_baixa` 0 → `em_entrega`, 1 → `sem_baixa`, 3 → `atrasado`, `null` → `em_entrega`;
    - noites 0 com `estado 'aguardando_saida'` → `aguardando_saida`; com `situacao 'saiu'` → `saiu`;
      `situacao 'saiu'` com noites 2 → `atrasado`;
    - `situacao 'entregue'` → `entregue`, `'cancelado'` → `cancelado`;
    - referência `2026-11-20` com noites 3 e agora 14/12 → `em_entrega` (fora dos 15 dias);
    - referência `2026-11-30` com agora 14/12 → `atrasado` (14 dias atrás ainda conta).
  - `baixaDoUltimoLote('2026-12-10T23:03:00Z', ...)`:
    - agora `2026-12-11T11:00:00Z` → `true`;
    - agora `2026-12-11T23:40:00Z` → `false` (a noite passou a ser 11/12).
  - `linhaBE(p1, {canal:'Venâncio'}, null, agora)`, com:
    - `transportadora` "Bisturi Express NIT", `metodo` "Bisturi Express NIT", `nf` "403300", `nf_emissao`
      `2026-12-09T13:00:00.000Z`;
    - `link` `https://rastreamento.bisturi.com.br/#/tracking/69343894`;
    - `estado` `entregue`, `estado_rotulo` "Entregue", `situacao` `entregue`, `entregue_em` `2026-12-10T23:03:00Z`;
    - `historico` = JSON de `[{em:'2026-12-10T23:03:00Z', estado:'entregue', mensagem:'Baixa no Winthor'}]`,
      `ultimo_evento` "Baixa no Winthor";
    - `finalizado` = agora, `fonte` `bisturi_express`, `noites_sem_baixa` 0, `coletado_em` `null`, `encontrado` 1;
    - nenhuma chave com `customer|address|document|name|phone`.
  - `linhaBE(p2, …)`: `estado` `em_entrega`, `situacao` `transito`, `previsao` `2026-12-11T02:59:59.000Z`,
    `historico` `'[]'`, `ultimo_evento` `null`, `finalizado` `null`.
  - `linhaBE(p8, …)`: `previsao` = `2026-12-12T19:00:00.000Z` (a maior).
  - `linhaBE(p2, …, {previsao_original:'2026-12-10T02:59:59.000Z', noites_sem_baixa:2})`: mantém os dois campos.
  - `linhaBE(p6, …)`: `estado`/`situacao` `cancelado`, `finalizado` = agora.
  - `test/migracoes.test.mjs`: depois de todas as migrações, `rastreio` tem `noites_sem_baixa` e existem `be_vistos` e
    `be_noites`.
- [ ] **Step 2:** `node --test test/bisturi-express-regras.test.mjs test/migracoes.test.mjs`. Esperado: FAIL, porque o
  módulo ainda não existe.
- [ ] **Step 3:** criar a migração e `bisturi-express-regras.mjs` com as assinaturas acima, nos seguintes pontos:
  - Dia local = `new Date(ms + fuso*3600e3).toISOString().slice(0,10)`.
  - A previsão é o maior `shippingEstimateDate` das linhas de entrega.
  - O `metodo` junta os `selectedSla` de entrega, distintos, com " + ".
  - O link troca o `^http://` por `https://` e só aceita `https://rastreamento.bisturi.com.br/`; outro host vira `null`.
- [ ] **Step 4:** os mesmos testes passam, e o `npm test` inteiro fica verde.
- [ ] **Step 5:** commit `feat(bisturi-express): migração 0013 e regras do rastreio da entrega própria`.

### Task 2: Config `rastreio.bisturiExpress` e coletor `coletar-bisturi-express.mjs`

**Files:**
- Modify: `coletores/config.mjs` (validação e cópia ao lado de `rastreio.magalu`)
- Modify: `coletores/coletar-rastreio.mjs` (exportar `listarFaturados(vtex, agoraMs, dias = LISTA_DIAS)`, sem mudar
  o comportamento)
- Create: `coletores/coletar-bisturi-express.mjs`
- Test: `test/config.test.mjs`, `test/coletar-bisturi-express.test.mjs` (no molde de `test/coletar-magalu.test.mjs`,
  com uma VTEX falsa que devolve a lista e os detalhes da fixture e registra as chamadas)

**Interfaces:**
- Consumes:
  - da Task 1: `ehBisturiExpress`, `baixaDoPedido`, `linhaBE`, `noiteDaReleitura`, `houveLote`, `avancarNoites`,
    `emissaoNF`;
  - `abrir` (`coletar-travados.mjs`), `canalDe` (`pedidos-regras.mjs`), `listarFaturados`, `registrarColeta`,
    `limparErro`, `upsertSql`, `sqlValor`, `criarD1Rest`, `aplicarComRetentativa`.
- Produces:
  - `rodarBisturiExpress({ agoraMs, segredos, orcamentoMs = 90_000, abrirMax, releituraMax }, { vtex, d1, cfg,
    aplicar, relogio, log })`:
    - devolve `{faturados, abertos, novos, relidos, baixas, noite, lote, incompleto, ms} | null`;
    - o padrão de `abrirMax` é `cfg.rastreio.bisturiExpress.abrirMax ?? 80`, e o de `releituraMax` é `… ?? 250`;
  - CLI `node coletores/coletar-bisturi-express.mjs --config <caminho>`, com env `VTEX_CONTA`, `VTEX_APP_KEY`,
    `VTEX_APP_TOKEN` e `CF_*`.
  - config: `rastreio.bisturiExpress = {}` válido; `abrirMax` e `releituraMax` opcionais, inteiros > 0. Qualquer outro
    valor dá o erro `rastreio.bisturiExpress: { abrirMax?, releituraMax? } (inteiros positivos)`.

**Rodada (ordem fixa):**
1. Sem `cfg.rastreio?.bisturiExpress`: log "Bisturi Express desligada (sem rastreio.bisturiExpress na config)." e
   retorna `null`.
2. **Novos.** Chama `listarFaturados(vtex, agoraMs, 12)`.
   - Fora ficam os `orderId` já em `rastreio` (qualquer fonte) ou em `be_vistos`.
   - Abre os mais novos primeiro, até `abrirMax`, com `abrir`.
   - Não é BE, ou a NF tem mais de 10 dias: vai para `be_vistos`.
   - É BE: vira `linhaBE(p, {canal: canalDe(p, cfg)}, null, agora)`.
3. **Releitura.**
   - `noite = noiteDaReleitura(agoraMs, fuso)`.
   - Se `be_noites` já tem `noite`, não relê.
   - Senão, relê com `abrir` as linhas `fonte = 'bisturi_express' AND finalizado IS NULL`, com as mais antigas
     (`nf_emissao`) primeiro, até `releituraMax` e dentro do orçamento.
   - Cada uma vira `linhaBE(p, {canal}, anterior, agora)`.
   - Pedido que falhou ao abrir mantém a linha anterior e conta como incompleto.
4. **Noite.** Só quando a releitura rodou **completa** (nada cortado, nenhuma falha):
   - `lote = houveLote(todas as baixas vistas nesta rodada, entre novos e relidos, noite)`;
   - toda linha que segue aberta recebe `noites_sem_baixa = avancarNoites(linha, noite, lote, fuso)`;
   - grava `be_noites (noite, lote, agora)`.
   - Releitura incompleta: grava as linhas relidas sem incrementar e **não** grava `be_noites`.
5. **Linha de outra fonte para o mesmo pedido:** só sobrescreve `fonte = 'intelipost'` com `encontrado = 0`. Qualquer
   outra é pulada e contada.
6. **Gravação.** Uma `aplicar` só, com:
   - upsert `rastreio` por `pedido_id`;
   - upsert `be_vistos`;
   - `INSERT OR REPLACE` em `be_noites`;
   - limpeza de `fonte = 'bisturi_express'` (finalizadas há mais de 30 dias, abertas com NF há mais de 60);
   - `DELETE FROM be_vistos WHERE criado < agora-25 dias`;
   - `DELETE FROM be_noites WHERE dia < agora-40 dias`.
7. **Registro e log.**
   - `registrarColeta(d1, {fonte:'bisturi_express', ok:1, registros: novos+relidos})`.
   - Log: `Bisturi Express: N faturados, N abertos, N novos BE, N relidos, N baixas, noite dd/mm com|sem lote|não
     relida, X s` (com " (incompleto: o resto na próxima)" se for o caso).
   - Em erro: `registrarColeta(ok:0, erro: limparErro(e))` e rejeita.

- [ ] **Step 1: Testes que falham**
  - config:
    - `{}` válido e copiado;
    - `{abrirMax: 0}`, `{abrirMax: 'x'}` → erro `rastreio.bisturiExpress: …`;
    - sem a chave → `cfg.rastreio.bisturiExpress` ausente.
  - Desligada → log exato e `null`, e nenhuma chamada à VTEX.
  - Agora `2026-12-10T12:00:00Z` (antes das 20:30), com a fixture na lista e sem linhas:
    - grava `p1`, `p2`, `p5`, `p6`, `p7`, `p8` com `fonte='bisturi_express'`;
    - `p3` e `p4` vão para `be_vistos`;
    - noite `'2026-12-09'` relida sem linhas abertas → `be_noites` tem `2026-12-09` com `lote 0`.
  - 2ª rodada no mesmo horário: **nenhum** GET de detalhe (tudo já em `rastreio`/`be_vistos`, e a noite já relida).
  - Agora `2026-12-10T23:45:00Z` (20:45 local), com `p2` aberto e `noites_sem_baixa 0` (referência 10/12), e um pedido
    relido que trouxe baixa `2026-12-10T23:03:00Z`:
    - `lote 1`, e `p2` passa a 1;
    - na mesma noite, uma 2ª rodada não relê nem incrementa (`p2` continua 1).
  - Noite sem nenhuma baixa (`lote 0`) → `p2` continua 0, e `be_noites` grava `lote 0`.
  - `releituraMax: 1` com duas abertas → `incompleto`, `be_noites` sem a noite e ninguém incrementado. Na rodada
    seguinte, com `releituraMax` normal, incrementa uma vez só.
  - Linha `fonte='intelipost', encontrado=0` do mesmo pedido BE → é sobrescrita. Com `fonte='raia'` → não é, e conta.
  - Pedido BE com NF de 11 dias atrás → vai para `be_vistos`, sem linha.
  - O SQL aplicado não contém `customer`, `address` nem `api.bisturi`. Nenhuma chamada da VTEX falsa a outro caminho
    além de `/api/oms/pvt/orders`.
  - Falha da VTEX na lista → `coletas` `bisturi_express` com `ok 0`, e a rodada rejeita.
  - Limpeza: um `DELETE` com `fonte = 'bisturi_express'` não apaga a linha `fonte='magalu'` antiga.
- [ ] **Step 2:** os testes falham (FAIL).
- [ ] **Step 3:** implementar no molde de `coletar-magalu.mjs` (orçamento por `relogio`, CLI com `aplicar` por arquivo
  temporário, `segredos` = `VTEX_APP_KEY`, `VTEX_APP_TOKEN` e `CF_API_TOKEN`).
- [ ] **Step 4:** os testes passam, e o `npm test` fica verde.
- [ ] **Step 5:** commit `feat(bisturi-express): coletor da entrega própria pela OMS`.

### Task 2B: API própria (Alcântara) como complemento

**Files:**
- Create: `coletores/bisturi-api.mjs` (cliente + interpretação da resposta)
- Modify: `coletores/config.mjs` (`rastreio.bisturiExpress.api`), `coletores/coletar-bisturi-express.mjs` (passo 3B)
- Test: `test/bisturi-api.test.mjs`, `test/config.test.mjs`, `test/coletar-bisturi-express.test.mjs`

**Interfaces:**
- Produces:
  - `criarBisturiApi({ base, fetch, esperar, intervaloMs = 2000 }) -> { consultar(codigo): Promise<resposta|null> }`:
    - 404 → `null`;
    - timeout (10 s), rede ou 5xx → lança erro com `indisponivel = true`;
    - espera `intervaloMs` **antes** de cada consulta, menos a 1ª.
  - `eventosDaApi(resposta, fuso) -> {orderWeb, eventos: [{em, estado, mensagem}], despachado_em, entregue_dia, semRegra: string[]}`:
    - devolve só esses campos;
    - `em`: com `hour`/`minute` = dia local de `date` + hora local; sem eles, o próprio `date`;
    - `entregue_dia` = `'YYYY-MM-DD'` local de `ENTREGUE`.
  - `aplicarApi(linha, eventosApi, agoraIso, fuso) -> linha`, com:
    - `DESPACHADO` → `coletado_em` = `despachado_em`, `situacao 'saiu'`, `estado 'saiu'`, `estado_rotulo` "Saiu
      para entrega";
    - só `FATURADO`/`REALIZADO` → `estado 'aguardando_saida'`, rótulo "Aguardando saída", `situacao` mantida;
    - `ENTREGUE` → `situacao 'entregue'`, `entregue_em` = meio-dia local do dia, `finalizado` = agora;
    - `historico` = união dos eventos da API e da baixa VTEX, sem repetir, do mais novo para o mais velho, até 20;
    - linha já entregue pela VTEX não volta atrás.
  - Config: `api` opcional, `{ base: 'https://…', porRodada?: inteiro>0, intervaloMs?: inteiro≥0 }`.
  - Coletor:
    - `deps.bisturiApi` (null quando `api` ausente);
    - a linha ganha a coluna `consultado` para o controle de 60 min (já existe);
    - o resumo ganha `api: {consultas, ok, ignoradas, parou: boolean}`;
    - o log ganha `, API: N consultas (N ok)` e `, API parou: <motivo curto>` quando falhar.

- [ ] **Step 1: Testes que falham**
  - `eventosDaApi` da resposta real (fixture `test/fixtures/be-api-69343776.json`, com `customerName` e
    `customerId` trocados por "X"):
    - `orderWeb` `1683201043633-01`;
    - `despachado_em` `2026-12-14T11:46:26.000Z`;
    - `FATURADO` em `2026-12-14T10:59:00.000Z` (07:59 local);
    - `entregue_dia` `2026-12-14`;
    - `JSON.stringify` do retorno não contém "customer" nem "amount".
  - Status `EXTRAVIADO` → vai a `semRegra` e ao histórico com o texto original.
  - `aplicarApi`:
    - linha em entrega + `DESPACHADO` → `saiu` com `coletado_em`;
    - `+ENTREGUE` → `entregue_em` `2026-12-14T15:00:00.000Z` e `finalizado`;
    - linha já entregue pela VTEX continua com o `entregue_em` da VTEX.
  - Cliente:
    - 3 consultas → `esperar` chamado 2× com 2000;
    - 404 → `null`;
    - 503 → `indisponivel`;
    - timeout → `indisponivel`;
    - a URL é `{base}/api/v1/order/tracking/69343776`.
  - Coletor:
    - com 3 abertas e `porRodada: 2` → só 2 consultas, os sem despacho primeiro;
    - consultado há 30 min → não consulta de novo;
    - 1ª consulta `indisponivel` → nenhuma outra consulta, a rodada termina `ok` e grava o que veio da VTEX, e o log
      tem "API parou";
    - `orderWeb` diferente do `pedido_id` → linha intacta e `ignoradas` 1;
    - sem `api` na config → nenhuma chamada à API;
    - código tirado do `link` (`…/#/tracking/69343776`); link ausente → não consulta;
    - ENTREGUE pela API antes do lote → finalizada, e não entra no incremento de noites.
- [ ] **Step 2:** os testes falham (FAIL).
- [ ] **Step 3:** implementar.
  - No coletor, o passo 3B vem depois da releitura e antes do passo 4 (noites).
  - Só linhas abertas com dia de referência nos últimos 15 dias.
  - Ordem: `estado != 'saiu'` primeiro, depois `consultado` mais antigo.
- [ ] **Step 4:** os testes passam, e o `npm test` fica verde.
- [ ] **Step 5:** commit `feat(bisturi-express): despacho e entregue pela API própria, com limite`.

### Task 3: Aba Rastreio (rota, resumo, lista, filtro e gaveta)

**Files:**
- Modify: `functions/_lib/consultas.js`:
  - `CAMPOS_LISTA_RASTREIO` ganha `fonte` e `noites_sem_baixa`;
  - `rastreioResumo` e `rastreioBusca` ganham o parâmetro `fuso` e a regra BE.
- Modify: `functions/api/pedidos/rastreio.js` (passa `situacaoBE`, `ROTULOS_BE`, `baixaDoUltimoLote` e o `fuso`)
- Modify: `public/js/views/pedidos.js`
- Test: `test/api-rastreio.test.mjs`, `test/views-pedidos.test.mjs`

**Interfaces:**
- Consumes: da Task 1, `situacaoBE`, `ROTULOS_BE` e `baixaDoUltimoLote`.
- Produces: cada pedido da resposta (resumo e busca) ganha `fonte` e `be`. `be` = `situacaoBE(...)` para BE, e `null`
  para as outras fontes. Para BE:
  - `rotulo` = `ROTULOS_BE[be]`;
  - `atrasado` = (`be === 'atrasado'`);
  - `entregue_com_atraso` = `false`.

- [ ] **Step 1: Testes que falham**
  - `api-rastreio`, com o D1 falso e agora `2026-12-12T12:00:00Z`. Linhas BE:
    - em entrega (noites 0);
    - sem baixa (noites 1);
    - atrasada (noites 2);
    - entregue com `entregue_em` `2026-12-11T23:03:00Z`;
    - entregue com `entregue_em` `2026-12-10T23:03:00Z`;
    - e uma Intelipost `transito` com previsão vencida.

    O esperado:
    - as três abertas contam em `contagem.transito`;
    - só a de noites 2 conta em `atrasado` e em `alerta`;
    - a Intelipost vencida continua atrasada, como hoje;
    - `entregues_hoje` conta a de 11/12 e não a de 10/12;
    - a BE com previsão vencida e noites 0 tem `atrasado false` e `rotulo` "Em entrega".
  - Busca `?q=` de um BE: `be`, `fonte`, `link` e `historico` com "Baixa no Winthor".
  - `views-pedidos`:
    - `linhaRastreio` de BE `sem_baixa` → pílula `st-aviso` "Sem baixa", sem a pílula extra "atrasado";
    - `atrasado` → `st-erro` "Atrasado";
    - `em_entrega` → neutra, com o texto "faturado dd/mm hh:mm" na coluna "Último evento".
  - `htmlResultadoRastreio` de BE entregue → contém "Baixa em 11/12" e o aviso exato "A hora da entrega não vem do
    Winthor. Baixa vista em 11/12.", e não contém "entregue no prazo".
  - `OPCOES_SITUACAO_RASTREIO` ganha `['sem_baixa', 'Sem baixa (Bisturi Express)']`.
  - Filtro de transportadora ganha a opção `be` = "Bisturi Express (todas)", que filtra por `fonte`.
  - O filtro `sem_baixa` usa `p.be === 'sem_baixa'`, e o `atrasado` continua por `p.atrasado`.
    Testar a função pura `filtrarRastreio(pedidos, situacao, transportadora)`, extraída do `repintar`.
- [ ] **Step 2:** os testes falham (FAIL).
- [ ] **Step 3:** implementar.
  - Na ordem da lista (`ORDEM_RASTREIO`), BE segue a `situacao` da coluna.
  - O `pilulasRastreio` usa `PILULA_BE = {em_entrega:'fora', aguardando_saida:'fora', saiu:'ok', sem_baixa:'aviso',
    atrasado:'erro', entregue:'ok', cancelado:'fora'}`. A coluna "Último evento" de `saiu` mostra "saiu às hh:mm"
    (`coletado_em`), e a gaveta mostra "Saiu para entrega em dd/mm hh:mm". quando `r.be` existir.
- [ ] **Step 4:** os testes passam, e o `npm test` fica verde.
- [ ] **Step 5:** commit `feat(bisturi-express): entrega própria na aba Rastreio`.

### Task 4: Aba Marketplaces (situações BE no faturado)

**Files:**
- Modify: `coletores/despacho-regras.mjs` (`coletaDoFaturado`)
- Modify: `functions/_lib/consultas.js` (`despachoFaturadosRecentes` passa a trazer `r.noites_sem_baixa`,
  `r.previsao` e `r.nf_emissao`)
- Modify: `functions/api/pedidos/despacho.js` (`ALERTAS` termina com `'be_atrasado', 'be_sem_baixa'`, e `contagem`
  ganha `be_atrasado` e `be_sem_baixa`)
- Modify: `public/js/views/pedidos.js` (`ROTULO_SITUACAO`, `PILULA`, `FATURADO`, `contarSituacoes`)
- Test: `test/despacho-regras.test.mjs`, `test/api-despacho.test.mjs`, `test/views-pedidos.test.mjs`

**Interfaces:**
- Consumes: `situacaoBE` (Task 1).
- Produces: `coletaDoFaturado(p, agoraMs, fusoHoras, opcoes)`.
  - Com `p.fonte === 'bisturi_express'`, decide **antes** do teste de `coletado`:
    - `be_em_entrega` e `be_entregue` seguem `faturadoVisivel`;
    - `be_sem_baixa` e `be_atrasado` ficam com `visivel: true`;
    - `cancelado` segue o comportamento antigo.
  - `be_aguardando_saida` "Aguardando saída" (aviso) e `be_saiu` "Saiu para entrega" (ok), com a mesma
    visibilidade de `be_em_entrega`.
  - Rótulos: `be_em_entrega` "Em entrega", `be_sem_baixa` "Sem baixa", `be_atrasado` "Entrega atrasada" (para não
    confundir com o "Atrasado" do faturamento), `be_entregue` "Entregue".
  - Pílulas: neutra, aviso, erro e ok, nessa ordem.
  - As quatro ficam em `FATURADO` (linha esmaecida) e **não** em `AGUARDA_COLETA`.
  - O número da sub-aba Marketplaces não muda (as BE ficam na aba Rastreio).

- [ ] **Step 1: Testes que falham**, com fuso −3, agora `2026-12-12T12:00:00Z` e linha
  `{fonte:'bisturi_express', ras_situacao:'transito', previsao:'2026-12-11T02:59:59Z', nf_emissao:'2026-12-09T15:00:00Z', faturado:'2026-12-09T15:00:00Z', prazo: …}`:
  - noites 0 → `be_em_entrega` (e **não** `coletado`);
  - noites 1 → `be_sem_baixa` com `visivel: true`, mesmo com o prazo de 09/12 já fora da visibilidade;
  - noites 2 → `be_atrasado`;
  - `ras_situacao 'entregue'` → `be_entregue`;
  - `ras_situacao 'cancelado'` → o comportamento antigo;
  - linhas `intelipost`/`magalu` → os testes existentes intactos.
  - `api-despacho`: a BE atrasada vem depois dos alertas da Magalu e antes dos faturados comuns, e não entra em
    `contagem.faturado`.
  - `views-pedidos`:
    - `ROTULO_SITUACAO` com os 4 rótulos exatos;
    - `contarSituacoes` não conta BE em `faturado`;
    - `linhaPedido` de `be_sem_baixa` → `st-aviso` "Sem baixa", com a linha esmaecida.
- [ ] **Step 2:** os testes falham (FAIL).
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** os testes passam, e o `npm test` fica verde.
  - Conferência visual local: `npm run dev` com o D1 local e uma linha BE de cada situação. Tirar print das abas Rastreio
    e Marketplaces.
- [ ] **Step 5:** commit `feat(bisturi-express): situação da entrega própria na aba Marketplaces`.

### Task 5: README, v0.18.0 e conferência real (só leitura)

**Files:**
- Modify: `README.md`, com a seção "Rastreio da Bisturi Express (entrega própria)" depois da "Rastreio da Magalu". Ela
  explica:
  - de onde vem o dado (OMS: NF, courier e link no faturamento);
  - a baixa no Winthor, ao fechar o carregamento, e o lote das ~20h, de segunda a sábado, que às vezes pula;
  - por que não há hora de entrega;
  - a regra de noites com lote, a janela de 15 dias e as tabelas `be_vistos` e `be_noites`;
  - a API de Alcântara como complemento (o que traz, os limites, que para na 1ª falha, que nunca grava dado pessoal);
  - o cron das 20:45.
- Modify: `package.json`, `package-lock.json` e `public/js/versao.js` → `0.18.0`
- Modify: `docs/superpowers/specs/2026-12-14-rastreio-bisturi-express-design.md`, com o status "aprovado (14/12)"

- [ ] **Step 1:** script descartável no scratchpad, só GET na OMS real, com `vtex local token` ou com as chaves do
  job **sem imprimir**.
  - Rodar `rodarBisturiExpress` com o D1 falso e agora = hoje.
  - Conferir: ~40 BE novos por dia útil nos últimos 10 dias; nenhum pedido só de retirada; e que `1682701043006-01`
    é BE em aberto.
  - Calcular, com `houveLote` sobre as baixas vistas, quais noites dos últimos 10 dias tiveram lote. Aplicar
    `avancarNoites` noite a noite nas linhas abertas e conferir que `1682701043006-01` dá `atrasado`.
  - Imprimir só `orderId`, canal, datas e situação.
- [ ] **Step 2:** `npm test` verde. Commit `docs(bisturi-express): README da entrega própria; v0.18.0`.

### Task 6: Operação (cada passo com OK explícito do usuário)
1. Push e PR `feat/rastreio-bisturi-express` no `vtex-painel`, seguidos de:
   - revisão final e merge;
   - tag `v0.18.0` e `PAINEL_VERSAO=v0.18.0` no `bisturi-automacoes`;
   - deploy (`painel-deploy.yml`) e conferência da migração 0013 no D1 remoto.
2. PR da instância (`bisturi-automacoes`, clone novo no scratchpad):
   - `painel/config.json`: `rastreio.bisturiExpress { api: { base: "https://api.bisturi.com.br" } }` e `agenda.bisturi_express {horasMax: 26}`;
   - `painel-despacho.yml`: passo "Coletar rastreio da Bisturi Express" depois do da Magalu, com o mesmo `if`,
     `timeout-minutes: 3` e env com `VTEX_*` + `CF_*`;
   - cron extra `45 23 * * *`, que roda **só** esse passo (condição por `github.event.schedule`, como o da Magalu);
   - README.
3. Rodada manual. Conferir o log `Bisturi Express: …` e, no painel, os BE de hoje como "Em entrega".
4. Depois das 20:45, conferir a 1ª noite: `be_noites` com `lote 1` e os primeiros "Sem baixa".
5. Primeira semana: conferir com a expedição de 3 a 5 pedidos "Atrasado" (o carregamento estava mesmo aberto?).
   Ajustes vão em PR pequeno.
