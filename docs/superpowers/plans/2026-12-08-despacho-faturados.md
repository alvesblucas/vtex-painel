# Despacho: faturados aguardando coleta, filtro e layout — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Na aba Pedidos, manter o pedido de marketplace faturado na lista ("Aguardando coleta") até o fim do dia do prazo, com filtro por marketplace e tabela legível.

**Architecture:** O servidor junta `despacho_aberto` (como hoje) com as linhas de `despacho_historico` ainda visíveis pela regra de data; a regra é função pura em `coletores/despacho-regras.mjs`. A tela filtra por marketplace no navegador e traduz status. Sem mudança no coletor, no banco, nas automações.

**Tech Stack:** Cloudflare Pages Functions + D1, JS puro no navegador, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-08-despacho-faturados-design.md`

## Global Constraints
- Versão 0.9.0 (package.json, package-lock.json, public/js/versao.js — um teste exige iguais).
- Textos: "Aguardando coleta", "Faturado com atraso", "Faturado"; cartão "Aguardando coleta" com sub "faturados, esperando o marketplace".
- Faturados nunca contam em atrasado/hoje/amanha e não entram em `despacho_aberto` (aviso inalterado).
- Commits só como `alvesblucas` (sem co-autor).
- `npm test` verde ao fim de cada task.

## Review Focus
- Pedido em `despacho_aberto` e também em `despacho_historico` (refaturado/estado intermediário) → aparece uma vez só, como aberto.
- Faturado sem prazo (`prazo` null) → visível só no dia do faturamento.
- Virada de dia em UTC ≠ dia local (faturado 22:30 BRT = 01:30 UTC do dia seguinte) → usa dia local (fuso).
- Filtro com marketplace que some após recarregar → volta para "Todos" sem quebrar.
- Status VTEX desconhecido → mostra o código cru.

---

### Task 1: Regra e API dos faturados visíveis

**Files:**
- Modify: `coletores/despacho-regras.mjs` (novas funções puras)
- Modify: `functions/_lib/consultas.js` (nova consulta `despachoFaturadosRecentes`)
- Modify: `functions/api/pedidos/despacho.js`
- Modify: `functions/_lib/mcp/ferramentas.js:148` (só a descrição)
- Test: `test/despacho-regras.test.mjs`, `test/api-despacho.test.mjs`

**Interfaces:**
- Produces: `faturadoVisivel(prazoIso: string|null, faturadoIso: string, agoraMs: number, fusoHoras: number) -> boolean` — true se dia local de hoje ≤ max(dia local do prazo, dia local do faturamento); prazo nulo/ inválido usa só o faturamento.
- Produces: `situacaoFaturado(prazoIso: string|null, faturadoIso: string) -> 'faturado'|'faturado_atrasado'` — atrasado se prazo válido e faturado > prazo.
- Produces: `despachoFaturadosRecentes(db, desdeDia: string) -> [{pedido_id, marketplace, compra, prazo, prazo_fonte, faturado}]` — `WHERE dia >= ?` (dia = dia local do faturamento), ORDER BY faturado ASC, pedido_id ASC.
- Produces (API `/api/pedidos/despacho`): cada pedido ganha `situacao`; faturados vêm com `status: 'invoiced'`, `chegou_atrasado: false`, `faturado` (ISO). `contagem` = `{ atrasado, hoje, amanha, sem_regra, chegou_atrasado, faturado }` (faturado conta `faturado` + `faturado_atrasado`).

- [ ] **Step 1: Testes da regra** em `test/despacho-regras.test.mjs`:

```js
test('faturadoVisivel: até o fim do dia do prazo (dia local)', () => {
  const agora = Date.parse('2026-12-08T15:00:00Z'); // 12:00 BRT
  assert.equal(faturadoVisivel('2026-12-09T02:59:59Z', '2026-12-08T13:00:00Z', agora, -3), true); // prazo 08/12 23:59
  assert.equal(faturadoVisivel('2026-12-08T02:59:59Z', '2026-12-07T20:00:00Z', agora, -3), false); // prazo 07/12
  assert.equal(faturadoVisivel('2026-12-10T17:00:00Z', '2026-12-07T20:00:00Z', agora, -3), true); // faturou antes, prazo 10/12
});
test('faturadoVisivel: faturado depois do prazo fica até o fim do dia do faturamento', () => {
  const agora = Date.parse('2026-12-08T15:00:00Z');
  assert.equal(faturadoVisivel('2026-12-07T17:00:00Z', '2026-12-08T12:00:00Z', agora, -3), true);
});
test('faturadoVisivel: sem prazo usa o dia do faturamento; virada UTC conta no dia local', () => {
  assert.equal(faturadoVisivel(null, '2026-12-08T01:30:00Z', Date.parse('2026-12-08T15:00:00Z'), -3), false); // 07/12 22:30 BRT
  assert.equal(faturadoVisivel(null, '2026-12-08T01:30:00Z', Date.parse('2026-12-08T02:00:00Z'), -3), true);
});
test('situacaoFaturado', () => {
  assert.equal(situacaoFaturado('2026-12-09T02:59:59Z', '2026-12-08T13:00:00Z'), 'faturado');
  assert.equal(situacaoFaturado('2026-12-08T17:00:00Z', '2026-12-08T18:00:00Z'), 'faturado_atrasado');
  assert.equal(situacaoFaturado(null, '2026-12-08T18:00:00Z'), 'faturado');
});
```

- [ ] **Step 2:** `node --test test/despacho-regras.test.mjs` → FAIL (funções não exportadas).
- [ ] **Step 3:** Implementar as duas funções em `coletores/despacho-regras.mjs` (reaproveitar `diaLocalDe`/`paraMs` do arquivo).
- [ ] **Step 4:** Mesmo comando → PASS.
- [ ] **Step 5: Testes da API** em `test/api-despacho.test.mjs` (helper `hist` ganha opção `prazo`):

```js
test('faturados visíveis entram no fim, sem duplicar aberto, e contam em faturado', async () => {
  const db = await banco();
  const agora = Date.now();
  const hoje = new Date(agora - 3 * HORA).toISOString().slice(0, 10);
  await aberto(db, 'a1', 'AAA', iso(agora + 2 * HORA));
  await hist(db, 'f1', 'AAA', hoje, 600, { prazo: iso(agora + 10 * HORA), faturado: iso(agora - HORA) });
  await hist(db, 'f2', 'BBB', hoje, -60, { prazo: iso(agora - 2 * HORA), faturado: iso(agora - HORA / 2) });
  await hist(db, 'a1', 'AAA', hoje, 10, { prazo: iso(agora + 2 * HORA), faturado: iso(agora - HORA) }); // duplicado
  await hist(db, 'velho', 'AAA', '2026-01-01', 10, { prazo: '2026-01-01T20:00:00.000Z', faturado: '2026-01-01T12:00:00.000Z' });
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  assert.deepEqual(corpo.pedidos.map((p) => p.pedido_id), ['a1', 'f1', 'f2']);
  assert.equal(corpo.pedidos[0].situacao !== 'faturado', true);
  assert.equal(corpo.pedidos[1].situacao, 'faturado');
  assert.equal(corpo.pedidos[2].situacao, 'faturado_atrasado');
  assert.equal(corpo.pedidos[1].status, 'invoiced');
  assert.equal(corpo.contagem.faturado, 2);
  assert.equal(corpo.contagem.atrasado, 0);
});
```
Atualizar o `esp` do teste existente para incluir `faturado: 0`. (O `hoje` do teste usa o dia BRT aproximado; se o teste rodar entre 21h e 00h BRT, garantir com `dia` = dia local calculado com fuso -3 — usar o mesmo cálculo da rota.)

- [ ] **Step 6:** `node --test test/api-despacho.test.mjs` → FAIL.
- [ ] **Step 7:** Implementar `despachoFaturadosRecentes` (consultas.js) e, na rota: buscar com `desdeDia` = dia local de (agora − 7 dias); filtrar `faturadoVisivel`; excluir ids já em aberto; mapear com `situacaoFaturado`; anexar após os abertos; somar na `contagem.faturado`.
- [ ] **Step 8:** Atualizar a descrição MCP `prazo_despacho`: situações `atrasado, hoje, amanha, no_prazo, sem_regra, faturado (aguardando coleta), faturado_atrasado`; frase "faturados aparecem até o fim do dia do prazo". Rodar `npm test` → PASS (ajustar `test/mcp-ferramentas.test.mjs` só se ele fixar o texto).
- [ ] **Step 9:** Commit `feat(despacho): faturados aguardando coleta na lista`.

### Task 2: Tela — rótulos, cartões, filtro e layout

**Files:**
- Modify: `public/js/views/pedidos.js`
- Modify: `public/css/app.css` (perto de `th {` linha ~390 e `td {` ~398)
- Test: `test/views-pedidos.test.mjs`

**Interfaces:**
- Consumes: resposta da API da Task 1 (`situacao` com `faturado`/`faturado_atrasado`, `contagem.faturado`, `faturado`).
- Produces: `ROTULO_SITUACAO` com `faturado: 'Aguardando coleta'`, `faturado_atrasado: 'Faturado com atraso'`; `ROTULO_STATUS` (export) e `rotuloStatus(codigo) -> string`; `filtrarPorMarketplace(pedidos, marketplace) -> pedidos` (`''` = todos); `contarSituacoes(pedidos) -> contagem` (mesmo formato da API, para recalcular cartões após filtrar); `itensCartoes` com "Aguardando coleta" (`k = 'faturado'`) no lugar de "Sem regra".

- [ ] **Step 1: Testes** em `test/views-pedidos.test.mjs`:

```js
test('rótulos de situação incluem faturados', () => {
  assert.equal(ROTULO_SITUACAO.faturado, 'Aguardando coleta');
  assert.equal(ROTULO_SITUACAO.faturado_atrasado, 'Faturado com atraso');
});
test('rotuloStatus traduz e mantém desconhecido', () => {
  assert.equal(rotuloStatus('handling'), 'Em manuseio');
  assert.equal(rotuloStatus('ready-for-handling'), 'Pronto p/ manuseio');
  assert.equal(rotuloStatus('payment-approved'), 'Pagamento aprovado');
  assert.equal(rotuloStatus('invoiced'), 'Faturado');
  assert.equal(rotuloStatus('xyz-novo'), 'xyz-novo');
});
test('filtrarPorMarketplace e contarSituacoes', () => {
  const ps = [
    { marketplace: 'Amazon', situacao: 'hoje', chegou_atrasado: true },
    { marketplace: 'Raia', situacao: 'faturado', chegou_atrasado: false },
    { marketplace: 'Raia', situacao: 'faturado_atrasado', chegou_atrasado: false },
  ];
  assert.equal(filtrarPorMarketplace(ps, '').length, 3);
  assert.equal(filtrarPorMarketplace(ps, 'Raia').length, 2);
  assert.deepEqual(contarSituacoes(ps), { atrasado: 0, hoje: 1, amanha: 0, sem_regra: 0, chegou_atrasado: 1, faturado: 2 });
});
test('cartões: Aguardando coleta no lugar de Sem regra', () => {
  const r = itensCartoes({ faturado: 3 }, true).map((i) => i.rotulo);
  assert.deepEqual(r, ['Atrasados', 'Vencem hoje', 'Vencem amanhã', 'Aguardando coleta', 'Chegada atrasada']);
});
```
Atualizar o teste existente `rótulos de situação e fonte` para o objeto novo.

Mapa de status (copy fixa): `order-created` Pedido criado · `order-accepted` Pedido aceito · `on-order-completed` Pedido concluído · `payment-pending` Pagamento pendente · `waiting-for-order-authorization` Aguardando autorização · `approve-payment` Aprovando pagamento · `payment-approved` Pagamento aprovado · `window-to-cancel` Janela de cancelamento · `ready-for-handling` Pronto p/ manuseio · `start-handling` Iniciando manuseio · `handling` Em manuseio · `waiting-for-seller-decision` Aguardando vendedor · `waiting-for-sellers-confirmation` Aguardando confirmação · `waiting-ffmt-authorization` Aguardando autorização de envio · `invoiced` Faturado.

- [ ] **Step 2:** `node --test test/views-pedidos.test.mjs` → FAIL.
- [ ] **Step 3: Implementar** em `pedidos.js`:
  - `PILULA`: `faturado: 'ok'` (classe `st-ok` existente), `faturado_atrasado: 'aviso'`.
  - Linha faturada: classe `tr.faturado` (esmaecida), tempo restante `—`, status via `rotuloStatus`.
  - Cabeçalho do bloco: `<label class="filtro-select"><span class="filtro-rotulo">Marketplace</span><select data-f="mkt"><option value="">Todos</option>…</select></label>` ao lado de "Atualizado às"; opções = marketplaces distintos da resposta (ordem alfabética). No `change`, repinta lista e cartões com `filtrarPorMarketplace` + `contarSituacoes` (sem nova chamada à API). Se o valor escolhido não existir mais após recarregar, volta para `''`.
  - `mensagemVazia` com filtro ativo: "Nenhum pedido deste marketplace."
- [ ] **Step 4: CSS:** `th { white-space: nowrap; }`; `th, td` padding horizontal 14px (de 10px) só dentro de `.tabela-despacho` (classe nova na `<table>` da lista, para não mexer nas outras tabelas); `.tabela-despacho td.num { white-space: nowrap; }`; `tr.faturado td { opacity: .6; }`.
- [ ] **Step 5:** `npm test` → PASS.
- [ ] **Step 6: Conferência visual:** `npx wrangler pages dev public --port 8796 --persist-to .wrangler/state` com a semente (`node scripts/semear-local.mjs` — incluir 2 faturados de hoje na semente) e print headless (puppeteer-core) da aba Pedidos em 1366 px e 390 px: colunas separadas, títulos em uma linha, filtro funcionando.
- [ ] **Step 7:** Commit `feat(despacho): filtro por marketplace, status em português e tabela legível`.

### Task 3: Versão 0.9.0 e README

**Files:** `package.json`, `package-lock.json`, `public/js/versao.js`, `README.md` (seção "Prazo de despacho")

- [ ] **Step 1:** Bump para 0.9.0 nos três arquivos.
- [ ] **Step 2:** README: frase "Pedidos faturados continuam na lista como 'Aguardando coleta' até o fim do dia do prazo (a VTEX não sabe quando o marketplace coletou); filtro por marketplace."
- [ ] **Step 3:** `npm test` → PASS (inclui o teste de versão).
- [ ] **Step 4:** Commit `chore: versão 0.9.0`.

Publicação (fora do plano de código, cada passo com OK do usuário): push + PR + CI + merge + tag v0.9.0 → `gh variable set PAINEL_VERSAO --body v0.9.0` no bisturi-automacoes → `gh workflow run painel-deploy.yml` (fora de 03:45/15:40 UTC).
