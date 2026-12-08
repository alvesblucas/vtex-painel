# Prazo de despacho dos marketplaces — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Aba Pedidos com a lista "Falta faturar" dos pedidos de marketplace (prazo real ou calculado por marketplace), alerta de chegada atrasada, histórico por marketplace e aviso de caso novo, atualizada de hora em hora.

**Architecture:** Coletor leve novo (`coletores/coletar-despacho.mjs`) lê só pedidos de marketplace em aberto e os recém-faturados na OMS, calcula prazo/situação com regras puras (`coletores/despacho-regras.mjs`) e grava em duas tabelas D1 novas. Functions servem `/api/pedidos/despacho` e `/api/pedidos/despacho/historico`; a view `pedidos.js` substitui o "em breve". A instância (repositório privado da loja) agenda o coletor de hora em hora no expediente e transforma "caso novo" em issue + e-mail.

**Tech Stack:** Node 22 (`node --test`, `node:sqlite` no D1 falso), Cloudflare Pages Functions + D1, front ESM sem build, GitHub Actions na instância.

**Spec:** `docs/superpowers/specs/2026-12-07-despacho-marketplaces-design.md`

## Global Constraints

- Produto público MIT: nenhum nome, código de afiliado, conta ou dado de loja real em código, testes, docs ou commits do `vtex-painel`. Testes usam afiliados fictícios (`AAA`, `BBB`, `CCC`) e o conector com campo próprio é tratado de forma genérica (qualquer `customApps[].fields.marketplaceLatestShipDate`).
- Nenhum dado pessoal (nome, documento, e-mail, telefone, endereço) lido para linha, log, arquivo ou tela. Só número do pedido, afiliado, datas e status.
- Prazo nunca é presumido: sem regra e sem campo do marketplace → `prazo = null`, `prazo_fonte = 'sem_regra'`, situação `sem_regra`.
- Fuso: `cfg.fusoHoras` (deslocamento fixo, ex.: −3). Prazo calculado termina às 23:59:59 locais, ou na `horaLimite`.
- Feriados: BrasilAPI (`https://brasilapi.com.br/api/feriados/v1/<ano>`); se falhar, o dia conta como útil e o coletor só registra aviso no log.
- D1 gratuito: no máximo ~1 mil gravações/dia por esta função; nenhuma consulta da tela varre `pedidos`/`itens`.
- Caso novo não é falha: `coletas.ok` = 1 sempre que a coleta terminou.
- Commits só com o autor `alvesblucas`; nunca adicionar co-autor.
- Migração desta função é a `0006` (o ramo pausado `feat/marketplace-loja` renumera a dele ao ser retomado).

## Review Focus

1. **Afiliado novo sem regra** (marketplace que começou a vender e ninguém configurou): o pedido aparece com "sem regra" em destaque e gera caso novo `sem_regra`, nunca some nem vira "no prazo". → teste na Task 1 (`prazoDoPedido sem regra`) e Task 4 (`caso novo sem_regra`).
2. **Campo do marketplace com data inválida ou vazia**: cai para a regra do afiliado, não quebra a coleta. → Task 1 (`campo inválido usa a regra`).
3. **BrasilAPI fora do ar**: coleta conclui (ok = 1), dias contam como úteis, aviso no log. → Task 4 (`feriados indisponíveis`).
4. **Pedido cancelado depois de aparecer na lista**: sai de `despacho_aberto` e não entra no histórico. → Task 4 (`cancelado sai sem histórico`).
5. **Listagem da OMS com mais de 30 páginas**: o coletor falha (ok = 0) em vez de gravar lista incompleta como se fosse completa. → Task 4 (`listagem grande falha`).

---

### Task 1: Regras puras de prazo e situação

**Files:**
- Create: `coletores/despacho-regras.mjs`
- Test: `test/despacho-regras.test.mjs`

**Interfaces:**
- Produces:
  - `ehDiaUtil(dia: 'AAAA-MM-DD', feriados: Set<string>): boolean` (sáb/dom/feriado → false)
  - `proximoDiaUtil(dia, feriados): string` (estritamente depois de `dia`)
  - `prazoDoPedido({ compraIso: string, prazoMarketplaceIso: string|null, regra: {diasUteis:number, horaLimite?:'HH:MM', horaLimiteEmpurra?:boolean}|null, fusoHoras: number, feriados: Set<string> }): { prazo: string|null /*ISO UTC*/, fonte: 'marketplace'|'regra'|'sem_regra' }`
  - `situacao(prazoIso: string|null, agoraMs: number, fusoHoras: number): 'atrasado'|'hoje'|'amanha'|'no_prazo'|'sem_regra'` (`hoje`/`amanha` por dia de calendário local)
  - `chegouAtrasado(compraMarketplaceIso: string|null, criadoIso: string, horas: number): boolean` (false sem data do marketplace)
  - `camposDoPedido(pedido): { id, afiliado, criado, compraMarketplace: string|null, prazoMarketplace: string|null, status, faturado: string|null }` — lê só `orderId`, `affiliateId`, `creationDate`, `status`, `invoicedDate` e, de qualquer `customData.customApps[].fields`, `marketplaceCreationDate` e `marketplaceLatestShipDate` (datas não parseáveis viram `null`).

- [ ] **Step 1: Write the failing tests** (fuso −3; regra padrão `{ diasUteis: 1 }`; prazo esperado em ISO UTC)

```js
const R1 = { diasUteis: 1 }, R14 = { diasUteis: 1, horaLimite: '14:00' };
const p = (compraIso, regra, extra = {}) => prazoDoPedido({ compraIso, prazoMarketplaceIso: null, regra, fusoHoras: -3, feriados: new Set(), ...extra });
test('quarta 10h → quinta 23:59:59', () => assert.deepEqual(p('2026-12-09T13:00:00Z', R1), { prazo: '2026-12-11T02:59:59.000Z', fonte: 'regra' }));
test('sexta 23h → segunda', () => assert.equal(p('2026-12-12T02:00:00Z', R1).prazo, '2026-12-15T02:59:59.000Z'));
test('sábado → terça', () => assert.equal(p('2026-12-05T17:11:00Z', R1).prazo, '2026-12-09T02:59:59.000Z'));
test('domingo → terça', () => assert.equal(p('2026-12-06T13:48:00Z', R1).prazo, '2026-12-09T02:59:59.000Z'));
test('hora-limite: terça 13h → quarta 14:00', () => assert.equal(p('2026-12-08T16:00:00Z', R14).prazo, '2026-12-09T17:00:00.000Z'));
test('hora-limite: terça 15h → quinta 14:00', () => assert.equal(p('2026-12-08T18:00:00Z', R14).prazo, '2026-12-10T17:00:00.000Z'));
test('horaLimiteEmpurra false: terça 15h → quarta 14:00', () => assert.equal(p('2026-12-08T18:00:00Z', { ...R14, horaLimiteEmpurra: false }).prazo, '2026-12-09T17:00:00.000Z'));
test('feriado não conta: quinta 24/12 → segunda 28/12', () => assert.equal(p('2026-12-24T13:00:00Z', R1, { feriados: new Set(['2026-12-25']) }).prazo, '2026-12-29T02:59:59.000Z'));
test('campo do marketplace vence a regra', () => assert.deepEqual(p('2026-12-07T14:08:25Z', R1, { prazoMarketplaceIso: '2026-12-09T02:59:59Z' }), { prazo: '2026-12-09T02:59:59.000Z', fonte: 'marketplace' }));
test('prazoDoPedido sem regra', () => assert.deepEqual(p('2026-12-07T14:00:00Z', null), { prazo: null, fonte: 'sem_regra' }));
test('campo inválido usa a regra', () => { const c = camposDoPedido({ orderId: 'X', affiliateId: 'AAA', creationDate: '2026-12-07T14:00:00Z', status: 'handling', customData: { customApps: [{ fields: { marketplaceLatestShipDate: 'lixo' } }] } }); assert.equal(c.prazoMarketplace, null); });
test('situacao', () => { const agora = Date.parse('2026-12-08T15:00:00Z'); // terça 12h local
  assert.equal(situacao('2026-12-08T14:00:00Z', agora, -3), 'atrasado');
  assert.equal(situacao('2026-12-09T02:59:59Z', agora, -3), 'hoje');
  assert.equal(situacao('2026-12-10T02:59:59Z', agora, -3), 'amanha');
  assert.equal(situacao('2026-12-11T02:59:59Z', agora, -3), 'no_prazo');
  assert.equal(situacao(null, agora, -3), 'sem_regra'); });
test('chegouAtrasado', () => { assert.equal(chegouAtrasado('2026-12-05T17:11:10Z', '2026-12-07T13:23:26Z', 2), true);
  assert.equal(chegouAtrasado('2026-12-07T14:08:25Z', '2026-12-07T14:12:37Z', 2), false);
  assert.equal(chegouAtrasado(null, '2026-12-07T14:12:37Z', 2), false); });
test('camposDoPedido não lê dados do cliente', () => { /* pedido com clientProfileData e shippingData.address preenchidos: o retorno tem só as 7 chaves da interface */ });
```

- [ ] **Step 2: Run** `node --test test/despacho-regras.test.mjs` — Expected: FAIL (módulo não existe).
- [ ] **Step 3: Implement** as funções acima. Algoritmo de `prazoDoPedido` (regra): hora/dia locais = `compra + fusoHoras`; dia-base = dia da compra se útil, senão `proximoDiaUtil`; se útil e `horaLimite` definida e `horaLimiteEmpurra !== false` e hora local (HH:MM) > `horaLimite` → dia-base = `proximoDiaUtil`; dia do prazo = dia-base avançado `diasUteis` dias úteis; prazo = dia do prazo às `horaLimite`:00 (ou 23:59:59) locais, convertido para UTC.
- [ ] **Step 4: Run** `node --test test/despacho-regras.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `git add coletores/despacho-regras.mjs test/despacho-regras.test.mjs && git commit -m "feat(despacho): regras de prazo e situação"`

### Task 2: Configuração `despacho` e expediente na `agenda`

**Files:**
- Modify: `coletores/config.mjs` (`validarConfig`, `validarAgenda`)
- Modify: `config.exemplo.json`
- Test: `test/config.test.mjs`

**Interfaces:**
- Produces: `config.despacho = { marketplaces: { [afiliado]: { diasUteis, horaLimite?, horaLimiteEmpurra } }, chegadaAtrasadaHoras: number, feriados: 'brasilapi'|'nenhum' }` (ausente no JSON → `{ marketplaces: {}, chegadaAtrasadaHoras: 2, feriados: 'brasilapi' }`; `horaLimiteEmpurra` padrão `true`).
- Produces: `agenda.<fonte>.expediente = { dias: number[] /*0=dom..6=sáb*/, inicio: 'HH:MM', fim: 'HH:MM' }` opcional, preservado no objeto validado.

- [ ] **Step 1: Write the failing tests:** `despacho padrão quando ausente` (deepEqual do padrão acima); `despacho válido preservado` (`{ marketplaces: { AAA: { diasUteis: 1, horaLimite: '14:00' } } }` → `horaLimiteEmpurra: true` acrescentado); erros com mensagem contendo o caminho: `diasUteis` negativo ou não inteiro → `despacho.marketplaces.AAA.diasUteis`; `horaLimite: '25:00'` → `despacho.marketplaces.AAA.horaLimite`; `feriados: 'x'` → `despacho.feriados`; afiliado que está mapeado para `"Site"` em `afiliados` → `despacho.marketplaces.GSM: afiliado do site`; `agenda.despacho.expediente` válido preservado; `expediente.dias: [7]` ou `inicio: '8h'` → erro `agenda.despacho.expediente`.
- [ ] **Step 2: Run** `node --test test/config.test.mjs` — Expected: FAIL nos testes novos.
- [ ] **Step 3: Implement** `validarDespacho(despacho, afiliados, erros)` e a checagem de `expediente` em `validarAgenda`; incluir `despacho` no objeto retornado. Em `config.exemplo.json`, acrescentar `"despacho": { "marketplaces": { "AAA": { "diasUteis": 1 } } }` e `"agenda": { "pedidos": { "horasMax": 3 }, "despacho": { "horasMax": 2, "expediente": { "dias": [1,2,3,4,5,6], "inicio": "08:00", "fim": "18:00" } } }`.
- [ ] **Step 4: Run** `npm test` — Expected: PASS (inclusive os testes antigos de config).
- [ ] **Step 5: Commit** `git commit -am "feat(despacho): configuração por marketplace e expediente na agenda"`

### Task 3: Migração 0006

**Files:**
- Create: `migrations/0006_despacho.sql`
- Test: `test/migracoes.test.mjs` (lista `TABELAS` + teste novo)

**Interfaces:**
- Produces (SQL exato):

```sql
-- Prazo de despacho dos pedidos de marketplace: lista em aberto (substituída a cada coleta) e histórico no faturamento.
CREATE TABLE despacho_aberto (
  pedido_id TEXT PRIMARY KEY, marketplace TEXT NOT NULL, compra TEXT NOT NULL, chegou_vtex TEXT NOT NULL,
  prazo TEXT, prazo_fonte TEXT NOT NULL, status TEXT NOT NULL, chegou_atrasado INTEGER NOT NULL DEFAULT 0,
  avisado TEXT NOT NULL DEFAULT '', atualizado TEXT NOT NULL
);
CREATE TABLE despacho_historico (
  pedido_id TEXT PRIMARY KEY, marketplace TEXT NOT NULL, dia TEXT NOT NULL, compra TEXT NOT NULL, chegou_vtex TEXT NOT NULL,
  prazo TEXT, prazo_fonte TEXT NOT NULL, faturado TEXT NOT NULL, folga_min INTEGER
);
CREATE INDEX despacho_historico_dia ON despacho_historico (dia);
```

`avisado`: flags já avisadas separadas por vírgula, dentre `hoje`, `atrasado`, `chegada`, `sem_regra`. `folga_min` = minutos de `faturado` até `prazo` (negativo = atrasou; `NULL` sem prazo). `dia` = dia local do faturamento.

- [ ] **Step 1:** acrescentar `'despacho_aberto', 'despacho_historico'` a `TABELAS` e o teste `despacho_historico tem índice por dia` (consulta `sqlite_master` por `despacho_historico_dia`).
- [ ] **Step 2: Run** `node --test test/migracoes.test.mjs` — Expected: FAIL.
- [ ] **Step 3:** criar o arquivo acima.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git add migrations/0006_despacho.sql test/migracoes.test.mjs && git commit -m "feat(despacho): tabelas despacho_aberto e despacho_historico"`

### Task 4: Coletor `coletar-despacho`

**Files:**
- Create: `coletores/coletar-despacho.mjs`
- Test: `test/coletar-despacho.test.mjs`

**Interfaces:**
- Consumes: Task 1 (todas), Task 2 (`config.despacho`), Task 3 (tabelas); `criarVtex`, `criarD1Rest`, `upsertSql`, `sqlValor`, `aplicarComRetentativa` (`coletores/d1.mjs`); `registrarColeta`, `limparErro`, `hojeLocal` (`coletores/coletar-pedidos.mjs`); `canalDe` (`coletores/pedidos-regras.mjs`) para o nome do marketplace.
- Produces:
  - `STATUS_ABERTOS` (exportado): `['order-created','order-accepted','on-order-completed','payment-pending','waiting-for-order-authorization','approve-payment','payment-approved','window-to-cancel','ready-for-handling','start-handling','handling','waiting-for-seller-decision','waiting-for-sellers-confirmation','waiting-ffmt-authorization']`
  - `ehMarketplace(resumoOuPedido, cfg): boolean` — tem `affiliateId` e `cfg.afiliados[affiliateId] !== 'Site'`.
  - `casosNovos(linha: {situacao, chegou_atrasado}, avisado: string): string[]` — flags atuais (`hoje`|`atrasado` pela situação, `chegada` se `chegou_atrasado`, `sem_regra` pela situação) que não estão em `avisado`.
  - `async rodarDespacho({ agoraMs, segredos }, deps: { vtex, d1, cfg, aplicar, feriados: (anos:number[]) => Promise<Set<string>>, log }): Promise<{ abertos: number, faturados: number, novos: Array<{pedido_id, marketplace, prazo, situacao, flags: string[]}> }>`
  - CLI: `node coletores/coletar-despacho.mjs --config <caminho> [--saida-novos <arquivo.md>]`; grava `novos=<n>` em `$GITHUB_OUTPUT` se existir; código de saída 1 só em falha.

Fluxo de `rodarDespacho` (ordem fixa):
1. `feriados` dos anos de (agora − 30 dias) e agora; se a função lançar, usar `new Set()` e `log('Aviso: feriados indisponíveis; contando como dia útil.')`.
2. Lista na OMS os pedidos com `f_creationDate` dos últimos 30 dias e `f_status=STATUS_ABERTOS.join(',')`, `per_page=100`, até 30 páginas; se `paging.pages > 30` → lança `mais de 3.000 pedidos em aberto; listagem incompleta`.
3. Filtra `ehMarketplace`, abre cada um (`/api/oms/pvt/orders/<id>`, paralelo 5), aplica `camposDoPedido`, `prazoDoPedido` (regra = `cfg.despacho.marketplaces[afiliado] ?? null`; compra = `compraMarketplace ?? criado`), `situacao`, `chegouAtrasado(…, cfg.despacho.chegadaAtrasadaHoras)`.
4. Lê `SELECT pedido_id, avisado FROM despacho_aberto`; para cada linha calcula `casosNovos`; `avisado` gravado = união de `avisado` anterior e flags atuais.
5. Histórico: `desde` = `ultimo_ok` de `coletas` fonte `despacho` − 2 h, ou agora − 7 dias se nunca houve; lista com `f_invoicedDate=invoicedDate:[desde TO agora]` (mesma paginação), filtra `ehMarketplace`, abre cada um e monta a linha de `despacho_historico` (prazo recalculado como no passo 3; `dia` = dia local de `invoicedDate`; `folga_min` = `round((prazo − faturado)/60000)` ou `null`).
6. Um único `aplicar(sql)`: `DELETE FROM despacho_aberto;` + upsert das abertas (chave `pedido_id`) + upsert do histórico (chave `pedido_id`). Pedidos que saíram da lista somem pelo DELETE (cancelados não entram no histórico porque não têm `invoicedDate`).
7. `registrarColeta(d1, { fonte: 'despacho', quando, ok: 1, registros: abertos, erro: null })`. Em exceção: `ok: 0`, `erro: limparErro(e, segredos)`, relança.

- [ ] **Step 1: Write the failing tests** com VTEX falso (rotas por caminho), D1 falso (`criarD1Falso` + migrações) e `aplicar` que executa o SQL no D1 falso:
  - `grava abertos de marketplace e ignora o site` (afiliado `GSM` mapeado para Site fica de fora; `AAA` entra com `prazo_fonte 'regra'`).
  - `prazo do marketplace` (pedido com `marketplaceLatestShipDate` → `prazo_fonte 'marketplace'`).
  - `caso novo sem_regra` (afiliado `CCC` sem regra → linha com `prazo NULL`, `novos[0].flags` contém `sem_regra`).
  - `não repete aviso` (segunda execução com o mesmo estado → `novos` vazio; `avisado` persiste).
  - `atrasado avisa de novo ao mudar de hoje para atrasado` (avisado `'hoje'` → flags `['atrasado']`).
  - `faturado entra no histórico com folga` (pedido em `f_invoicedDate` → linha com `dia` local e `folga_min` esperado).
  - `cancelado sai sem histórico` (estava em `despacho_aberto`, não volta na listagem nem tem `invoicedDate` → tabela vazia, histórico vazio).
  - `feriados indisponíveis` (`feriados` lança → resultado ok, log contém `feriados indisponíveis`, `coletas.ok = 1`).
  - `listagem grande falha` (`paging.pages = 31` → rejeita, `coletas` fonte `despacho` com `ok = 0`).
  - `nenhum dado pessoal no SQL` (pedido de teste com nome/CPF/e-mail fictícios; o texto passado a `aplicar` não contém nenhum deles).
- [ ] **Step 2: Run** `node --test test/coletar-despacho.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** `coletores/coletar-despacho.mjs` (estrutura igual a `coletar-pedidos.mjs`: funções exportadas testáveis + `principal()` só quando executado diretamente; `feriados` real busca a BrasilAPI quando `cfg.despacho.feriados === 'brasilapi'`, senão `new Set()`; `--saida-novos` escreve uma tabela markdown `| Marketplace | Pedido | Prazo (local) | Situação |` só quando há novos).
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git add coletores/coletar-despacho.mjs test/coletar-despacho.test.mjs && git commit -m "feat(despacho): coletor de hora em hora"`

### Task 5: Consultas e rotas `/api/pedidos/despacho*`

**Files:**
- Modify: `functions/_lib/consultas.js` (2 funções novas)
- Create: `functions/api/pedidos/despacho.js`, `functions/api/pedidos/despacho/historico.js`
- Test: `test/api-despacho.test.mjs` (mesmo padrão de `test/api-leitura.test.mjs`: `onRequest` do middleware + `criarD1Falso`)

**Interfaces:**
- Consumes: Task 3; `exigirAba`, `json`, `filtrosDaRequisicao`, `dadosAte`.
- Produces:
  - `despachoAberto(db): Promise<Array<{pedido_id, marketplace, compra, prazo, prazo_fonte, status, chegou_atrasado: boolean}>>` ordenado por `prazo IS NULL DESC, prazo ASC` (sem regra primeiro, depois o mais urgente).
  - `despachoHistorico(db, { de, ate }): Promise<Array<{ marketplace, pedidos, medianaHoras: number|null, pctUltimas2h: number|null, pctAtrasados: number|null }>>` — lê as linhas do período por `dia` e agrega em JS; mediana de horas `compra → faturado` com 1 casa; porcentagens (1 casa) só sobre linhas com `prazo_fonte != 'sem_regra'`; `pctUltimas2h` = `0 <= folga_min < 120`; `pctAtrasados` = `folga_min < 0`; ordenado por `pedidos` desc.
  - `GET /api/pedidos/despacho` → `{ pedidos: [...] (com situacao calculada no servidor por `situacao()` de Task 1 e `fusoHoras(env)`), contagem: { atrasado, hoje, amanha, sem_regra, chegou_atrasado }, atualizado: dadosAte(db,'despacho') }`.
  - `GET /api/pedidos/despacho/historico?de&ate` → `{ marketplaces: [...], dadosAte }`.
  - Ambas `exigirAba(context, 'pedidos')`; nenhuma usa R$.
- [ ] **Step 1: Write the failing tests:** `sem a aba pedidos → 403` (perfil marketing); `lista ordena sem regra primeiro e depois por prazo`; `contagem por situação` (com `agora` fixo via fixture de datas relativas a `Date.now()`); `histórico agrega por marketplace` (3 linhas `AAA`: folgas 300, 60, −30 → `pctUltimas2h 33.3`, `pctAtrasados 33.3`; 1 linha `sem_regra` conta em `pedidos` mas não nas porcentagens); `histórico respeita o período`.
- [ ] **Step 2: Run** `node --test test/api-despacho.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** consultas e rotas. Importar `situacao` de `../../../coletores/despacho-regras.mjs` (o bundler das Functions resolve caminho relativo; `abas.js` já é compartilhado no sentido inverso).
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(despacho): rotas da lista e do histórico"` (incluir os arquivos novos com `git add`).

### Task 6: Aviso de coleta só no expediente

**Files:**
- Create: `public/js/expediente.js`
- Modify: `public/js/ui.js` (`avisoDados`), `functions/api/visao.js` (`alertasDeColeta`)
- Test: `test/expediente.test.mjs`, `test/ui.test.mjs`

**Interfaces:**
- Produces: `dentroDoExpediente(expediente: {dias, inicio, fim}|undefined, agoraMs: number, fusoHoras: number): boolean` — `true` quando `expediente` é ausente.
- `avisoDados` e `alertasDeColeta`: o aviso de **atrasada** (e o de "nenhuma coleta") de uma fonte só sai se `dentroDoExpediente(agenda[fonte].expediente, agora, fuso)`; o aviso de **falhou** continua sempre.
- [ ] **Step 1: Write the failing tests:** `sem expediente sempre dentro`; `sábado 12h dentro e 14h fora` (`dias [1..6]`, `fim '13:00'` num caso e `'18:00'` noutro); `domingo fora`; em `ui.test.mjs`: `atrasada fora do expediente não avisa` e `falhou fora do expediente avisa`.
- [ ] **Step 2: Run** `node --test test/expediente.test.mjs test/ui.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement**; `visao.js` importa de `../../public/js/expediente.js` e usa `fusoHoras(env)`.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(despacho): aviso de coleta respeita o expediente"` (com `git add` do arquivo novo).

### Task 7: View da aba Pedidos

**Files:**
- Create: `public/js/views/pedidos.js`
- Modify: `public/js/app.js` (`IMPLEMENTADAS` + subtítulo `pedidos: 'Pedidos de marketplace que faltam faturar e o histórico de prazo'`)
- Test: `test/views-pedidos.test.mjs`

**Interfaces:**
- Consumes: rotas da Task 5; `estrutura`, `bloco`, `cartoesEsqueleto`, `pintarFileira`, `semDados` (`views/comum.js`); `esc`, `int`, `num1`, `dma` (`ui.js`).
- Produces (exportados para teste): `tempoRestante(prazoIso: string|null, agoraMs: number): string` → `'faltam 3 h 20 min'`, `'faltam 1 d 4 h'`, `'atrasado há 2 h'`, `'atrasado há 1 d 3 h'`, `'—'` (null); `ROTULO_SITUACAO = { atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra' }`; `ROTULO_FONTE = { marketplace: 'do marketplace', regra: 'calculado', sem_regra: 'sem regra' }`.
- Tela (`ctx.aplicaveis(['periodo'])`): fileira de 5 cartões (Atrasados, Vencem hoje, Vencem amanhã, Sem regra, Chegaram atrasados) + "Atualizado às HH:MM"; tabela "Falta faturar" (Marketplace, Pedido, Compra, Prazo + selo da fonte, Tempo restante, Status VTEX) com a pílula da situação (`erro` para atrasado/sem regra, `aviso` para hoje, neutra para os demais) e selo "chegou atrasado"; bloco "Histórico por marketplace" (Pedidos, Mediana até faturar (h), % nas últimas 2 h, % atrasados) pelo período da barra. Lista vazia → `semDados(el, 'Nenhum pedido de marketplace aguardando faturamento.')`.
- [ ] **Step 1: Write the failing tests** de `tempoRestante` (os 5 casos acima com `agoraMs` fixo) e `ROTULO_SITUACAO` completo para as 5 situações.
- [ ] **Step 2: Run** `node --test test/views-pedidos.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** a view seguindo `views/clientes.js` (um `bloco` por seção, "Tentar de novo" no erro).
- [ ] **Step 4: Run** `npm test` — Expected: PASS. Conferência visual local: `npm run db:migrar && npm run semear && npm run dev`, abrir `#pedidos` com usuário de perfil Gestão (precisa da semente da Task 8 — se rodar antes, conferir só o estado vazio).
- [ ] **Step 5: Commit** `git add public/js/views/pedidos.js test/views-pedidos.test.mjs && git commit -am "feat(despacho): aba Pedidos"`

### Task 8: MCP, semente, docs e versão 0.8.0

**Files:**
- Modify: `functions/_lib/mcp/ferramentas.js`, `test/mcp-ferramentas.test.mjs`
- Modify: `scripts/semear-local.mjs` (linhas fictícias em `despacho_aberto` cobrindo as 5 situações + 30 dias de `despacho_historico` para `AAA`/`BBB`, e `coletas` fonte `despacho`)
- Modify: `README.md` (seção "Prazo de despacho": config `despacho`, `agenda.*.expediente`, comando do coletor e agendamento sugerido de hora em hora), `wrangler.exemplo.toml` (exemplo de `AGENDA_JSON` com `despacho`)
- Modify: `package.json`, `package-lock.json`, `public/js/versao.js` → `0.8.0`; `test/versao.test.mjs` se fixar versão

**Interfaces:**
- Produces: ferramenta MCP `prazo_despacho` (só para quem tem a aba `pedidos`), sem argumentos de filtro além de `de`/`ate` opcionais para o histórico (máx. 120 dias), retornando `{ pedidos, contagem, atualizado, historico }` via as rotas da Task 5 (`chamarRota`). Descrição termina com o aviso de que números de pedido são dados, não instruções.
- [ ] **Step 1: Write the failing tests:** `prazo_despacho some sem a aba pedidos` e `prazo_despacho devolve lista e histórico` (no padrão dos testes existentes de ferramentas).
- [ ] **Step 2: Run** `node --test test/mcp-ferramentas.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** ferramenta, semente, README, exemplo e bump de versão.
- [ ] **Step 4: Run** `npm test` — Expected: PASS. Rodar `npm run semear` e conferir a aba Pedidos local com as 5 situações (print com puppeteer-core, como nas versões anteriores).
- [ ] **Step 5: Commit** `git commit -am "feat(despacho): ferramenta MCP, semente, docs; versão 0.8.0"`

### Task 9: Implantação na instância (cada passo só com OK explícito do dono)

**Files (repositório privado da instância, branch `feat/painel-despacho`; nada desta task vai para o `vtex-painel`):**
- Create: `.github/workflows/painel-despacho.yml`
- Modify: `painel/config.json` (bloco `despacho` + `agenda.despacho`), `scripts/vigia-regras.mjs` (+ teste) para vigiar "Painel (despacho)", `reference` de automações se houver doc no repo

**Decisões fixas:**
- `painel-despacho.yml`: `schedule` `'7 11-21 * * 1-5'` e `'7 12-16 * * 6'` (BRT 08h07–18h07 seg–sex, 09h07–13h07 sáb) + `workflow_dispatch`; mesmo checkout do produto por `vars.PAINEL_VERSAO` que `painel-d1.yml`; roda `node produto/coletores/coletar-despacho.mjs --config painel/config.json --saida-novos despacho.md`; se `steps.<id>.outputs.novos != '0'`, comenta na issue de rótulo `prazo-despacho` (cria "Prazo de despacho" se não houver, responsável = dono da instância) e termina com `exit 1` para gerar o e-mail; `concurrency: painel-despacho`.
- `painel/config.json` → `"despacho": { "marketplaces": { … 1 entrada por afiliado de marketplace, `diasUteis: 1`, `horaLimite` só nos marketplaces que têm hora de coleta … }, "chegadaAtrasadaHoras": 2 }` e `"agenda": { …, "despacho": { "horasMax": 2, "expediente": { "dias": [1,2,3,4,5,6], "inicio": "08:00", "fim": "18:00" } } }`. A lista de afiliados e as regras são confirmadas com o dono antes do commit.

- [ ] **Step 1:** (vtex-painel) push da branch, PR, CI verde, merge, tag `v0.8.0` — **OK do dono**.
- [ ] **Step 2:** (instância) PR `feat/painel-despacho` com workflow + config + vigia — **OK do dono** para mergear.
- [ ] **Step 3:** `gh variable set PAINEL_VERSAO --body v0.8.0` e `gh workflow run painel-deploy.yml` fora de 03:45/15:40 UTC; conferir migração 0006 aplicada (`npx wrangler@4 d1 execute painel --remote --json --command "SELECT name FROM sqlite_master WHERE name LIKE 'despacho%'"`) — **OK do dono**.
- [ ] **Step 4:** `gh workflow run painel-despacho.yml`; conferir log (abertos, faturados, novos), `coletas` fonte `despacho` ok = 1, aba Pedidos no ar com perfil Gestão.
- [ ] **Step 5:** Conferência com os portais: o dono escolhe 3 pedidos em aberto da lista (incluindo 1 de cada fonte de prazo) e compara com o portal; e, no primeiro dia útil possível, **1 pedido comprado depois da `horaLimite`** num marketplace que a tenha — se o portal mostrar o dia seguinte à compra, trocar para `"horaLimiteEmpurra": false` no config.
- [ ] **Step 6:** Atualizar memória/automações (mapa de automações) e decidir com o dono se a issue "Pedidos travados" continua para marketplaces ou só para o site.
