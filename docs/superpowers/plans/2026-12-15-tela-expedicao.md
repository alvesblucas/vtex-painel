# Tela da Expedição — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sub-aba "Expedição" em Pedidos, com Modo TV, mostrando cada pedido de marketplace que ainda depende do estoque (a faturar → aguardando coleta → despachado hoje), com NF, transportadora, etiqueta e prazo de envio.

**Architecture:** O coletor de despacho passa a gravar NF e transportadora no `despacho_historico` (migração 0015). Um módulo puro `coletores/expedicao-regras.mjs` transforma as linhas que o painel já calcula (situação, coleta, etiqueta de `despacho-regras.mjs`) em linhas da tela (etapa, status, alerta, ordem). Um endpoint fino `/api/pedidos/expedicao` lê `despacho_aberto` + 15 dias do histórico com rastreio e devolve as linhas; a view `public/js/views/expedicao.js` filtra/pagina no navegador e cuida do Modo TV.

**Tech Stack:** Node ≥ 22.5 (`node --test`), Cloudflare Pages Functions + D1 (SQLite), JS puro no navegador (módulos ES), sem dependências novas.

**Spec:** `docs/superpowers/specs/2026-12-15-tela-expedicao-design.md`

## Global Constraints

- Regras de prazo, coleta, etiqueta, Magalu e Bisturi Express vêm de `coletores/despacho-regras.mjs` (`situacao`, `coletaDoFaturado`, `etiquetaDoPedido`) — nenhuma regra nova de prazo/coleta.
- Sem dado pessoal do cliente (nome, documento, endereço) em tabela, API ou tela.
- Produto open source: nada específico da Bisturi no código (nomes de marketplace vêm da config/dados).
- Permissão: aba `pedidos` (`exigirAba(context, 'pedidos')`).
- Janela do histórico na Expedição: **15 dias**; Marketplaces continua com 7 dias e com o filtro `visivel` (nada muda nela).
- Preenchimento de NF antigas: até **100** pedidos por rodada, últimos **7** dias, `nf IS NULL`, mais recentes primeiro.
- Modo TV: **15** linhas por página, troca a cada **15 s**; recarga dos dados a cada **5 min**.
- Sub-aba se chama **"Expedição"**, id `expedicao`.
- Versão nova: **0.20.0** (`package.json`, `package-lock.json`, `public/js/versao.js`).
- Textos em português do Brasil.

## Review Focus

1. Pedido faturado com prazo de ontem e ainda sem coleta → continua na tela em vermelho (não some como na aba Marketplaces). Teste na Task 2 (`faturado vencido não some`) e na Task 3 (API).
2. Pedido de prazo ontem coletado hoje (dia local, fuso −3; coleta às 00:30 local = 03:30Z) → conta em "Despachados hoje". Teste na Task 2 (`despachado hoje pelo dia local`).
3. Pedido com nota de devolução (package `type: 'Input'`) → a NF mostrada é só a de saída. Teste na Task 1 (`ignora nota de entrada`).
4. Busca por NF quando o pedido tem duas notas ("404968, 404970") → acha por qualquer uma. Teste na Task 4 (`busca por uma das NFs`).
5. Modo TV com lista menor que uma página ou vazia → "página 1 de 1", sem dividir por zero, sem trocar de página. Teste na Task 5 (`paginar lista vazia`).

---

### Task 1: NF e transportadora no histórico do despacho

**Files:**
- Create: `migrations/0015_despacho_nf.sql`
- Modify: `coletores/despacho-regras.mjs`, `coletores/coletar-despacho.mjs`
- Test: `test/despacho-regras.test.mjs`, `test/coletar-despacho.test.mjs`, `test/migracoes.test.mjs`

**Interfaces:**
- Produces: `notaETransportadora(pedido) -> { nf: string|null, transportadora: string|null }` em `despacho-regras.mjs`; colunas `despacho_historico.nf TEXT`, `despacho_historico.transportadora TEXT`.

- [ ] **Step 1: Testes que falham**

Em `test/despacho-regras.test.mjs`:

```js
test('notaETransportadora: nota de saída e courier do pacote', () => {
  const p = { packageAttachment: { packages: [{ type: 'Output', invoiceNumber: '404968', courier: 'ECTBR' }] } };
  assert.deepEqual(notaETransportadora(p), { nf: '404968', transportadora: 'ECTBR' });
});
test('notaETransportadora: ignora nota de entrada', () => {
  const p = { packageAttachment: { packages: [
    { type: 'Output', invoiceNumber: '404968', courier: 'X' }, { type: 'Input', invoiceNumber: '9001', courier: 'X' }] } };
  assert.equal(notaETransportadora(p).nf, '404968');
});
test('notaETransportadora: duas notas de saída separadas por vírgula, sem repetir', () => {
  const p = { packageAttachment: { packages: [
    { invoiceNumber: '404968', courier: 'X' }, { invoiceNumber: '404970', courier: 'X' }, { invoiceNumber: '404968' }] } };
  assert.equal(notaETransportadora(p).nf, '404968, 404970');
});
test('notaETransportadora: sem courier usa deliveryCompany; sem nada, nulos', () => {
  const p = { packageAttachment: { packages: [{ invoiceNumber: '1' }] },
    shippingData: { logisticsInfo: [{ deliveryCompany: 'Transp Y' }] } };
  assert.equal(notaETransportadora(p).transportadora, 'Transp Y');
  assert.deepEqual(notaETransportadora({}), { nf: null, transportadora: null });
});
```

Em `test/migracoes.test.mjs`: `test('0015: despacho_historico ganha nf e transportadora', …)` — após aplicar as migrações, `PRAGMA table_info(despacho_historico)` inclui `nf` e `transportadora`.

Em `test/coletar-despacho.test.mjs`:
- `test('faturado grava nf e transportadora no histórico', …)` — pedido faturado com `packageAttachment.packages: [{ invoiceNumber: '404968', courier: 'ECTBR' }]` → linha do histórico com `nf = '404968'`, `transportadora = 'ECTBR'`.
- `test('completa nf de até 100 faturados antigos sem nf', …)` — histórico com 102 linhas de 7 dias atrás para cá, `nf` nula; o vtex falso responde ao detalhe de cada uma; depois da rodada, exatamente 100 linhas ganham `nf` (as 100 de `faturado` mais recente), as 2 mais antigas seguem nulas, e linhas com `dia` mais antigo que 7 dias não são abertas.
- `test('erro ao abrir um antigo só pula esse pedido', …)` — vtex falso lança para um id; os demais são preenchidos; a rodada termina ok.

- [ ] **Step 2: Rodar e ver falhar** — `npm test` → FAIL (`notaETransportadora` não existe; coluna `nf` não existe).

- [ ] **Step 3: Implementar**
  - `migrations/0015_despacho_nf.sql`: dois `ALTER TABLE despacho_historico ADD COLUMN …` com comentário de uma linha.
  - `notaETransportadora` em `despacho-regras.mjs`: pacotes com `type !== 'Input'`; `nf` = `invoiceNumber` não vazios, únicos, na ordem, juntados por `', '`; `transportadora` = primeiro `courier` não vazio desses pacotes, senão primeiro `shippingData.logisticsInfo[].deliveryCompany` não vazio; ausente → `null`.
  - `coletar-despacho.mjs`: no `historico.push`, acrescentar `...notaETransportadora(p)`. Depois do histórico, consulta `SELECT pedido_id FROM despacho_historico WHERE nf IS NULL AND dia >= ? ORDER BY faturado DESC LIMIT 100` (dia local de 7 dias atrás), ignora ids já no histórico desta rodada, abre com `abrir(vtex, ids.map((orderId) => ({ orderId })), { usarResumo: false, stats, log })` e acrescenta às `partes` um `UPDATE despacho_historico SET nf = ?, transportadora = ? WHERE pedido_id = ?` por pedido aberto (valores com `sqlValor`, como no resto do coletor). Constante `COMPLETAR_NF_MAX = 100`. Log continua uma linha só, acrescentando `, N NF completadas` à linha "Despacho: …".

- [ ] **Step 4: Rodar** — `npm test` → PASS (todos).

- [ ] **Step 5: Commit** — `git commit -m "feat(despacho): grava NF e transportadora no histórico (migração 0015)"` com os arquivos acima.

---

### Task 2: Regras da Expedição (módulo puro)

**Files:**
- Create: `coletores/expedicao-regras.mjs`
- Test: `test/expedicao-regras.test.mjs`

**Interfaces:**
- Consumes: `situacao`, `coletaDoFaturado`, `etiquetaDoPedido` de `despacho-regras.mjs`; formato de linha de `despacho_aberto` e da consulta da Task 3.
- Produces:
  - `ETAPAS = ['a_faturar', 'aguardando', 'despachado']`
  - `linhaDoAberto(p, agoraMs, fuso) -> Linha`
  - `linhaDoFaturado(p, agoraMs, fuso, opcoes) -> Linha | null` (`opcoes` = `{ magaluFresca }`, repassado a `coletaDoFaturado`)
  - `ordenar(linhas) -> Linha[]` e `contarEtapas(linhas) -> { pendentes, a_faturar, aguardando, despachado, alertas }`
  - `Linha = { pedido_id, marketplace, nf, transportadora, etapa, status, alerta: boolean, tom: 'vermelho'|'amarelo'|'neutro', desde: { tipo: 'entrou'|'faturado'|'saiu', em: iso }, prazo: iso|null, magalu14h: boolean, etiqueta: { libera, liberada }|{ problema: 'sem etiqueta'|'cancelada' }|null, devolucao: 'parcial'|null }`

- [ ] **Step 1: Testes que falham** (`AGORA = Date.parse('2026-12-15T15:00:00Z')`, `FUSO = -3`)

```js
test('aberto vira A faturar com tom pelo prazo', () => {
  const l = linhaDoAberto({ pedido_id: 'A-1', marketplace: 'Raia', compra: '2026-12-14T13:00:00Z', prazo: '2026-12-16T02:59:59Z', prazo_fonte: 'regra', chegou_atrasado: false }, AGORA, FUSO);
  assert.equal(l.etapa, 'a_faturar'); assert.equal(l.status, 'A faturar'); assert.equal(l.tom, 'amarelo');
  assert.deepEqual(l.desde, { tipo: 'entrou', em: '2026-12-14T13:00:00Z' });
});
test('aberto vencido é vermelho e alerta; chegou atrasado também é alerta', …);
test('faturado vencido não some', () => {
  // prazo ontem, faturado ontem, sem coleta: coletaDoFaturado diria visivel=false
  const l = linhaDoFaturado({ pedido_id: 'F-1', marketplace: 'Raia', prazo: '2026-12-15T02:59:59Z', faturado: '2026-12-14T18:00:00Z', ras_situacao: 'aguardando', fonte: 'raia' }, AGORA, FUSO, {});
  assert.equal(l.etapa, 'aguardando'); assert.equal(l.tom, 'vermelho'); assert.equal(l.alerta, true);
});
test('despachado hoje pelo dia local', () => {
  const l = linhaDoFaturado({ pedido_id: 'F-2', marketplace: 'Raia', prazo: '2026-12-15T02:59:59Z', faturado: '2026-12-14T18:00:00Z', coletado_em: '2026-12-15T03:30:00Z', fonte: 'raia' }, AGORA, FUSO, {});
  assert.equal(l.etapa, 'despachado'); assert.equal(l.status, 'Despachado');
  assert.deepEqual(l.desde, { tipo: 'saiu', em: '2026-12-15T03:30:00Z' });
});
test('saiu ontem fica fora', () => { /* coletado_em '2026-12-15T02:30:00Z' (23:30 de 14/12 local) -> null */ });
test('Magalu: levar à agência; na agência hoje = despachado pelo na_agencia_em', …);
test('Amazon PENDING_DROP_OFF = Levar à postagem; SEM_PACOTE = etiqueta sem etiqueta + alerta; LABEL_CANCELLED = cancelada + alerta', …);
test('faturado sem prazo = Sem despacho, alerta, prazo null', …);
test('Bisturi Express: aguardando_saida fica; em_entrega sem coletado_em, sem_baixa, atrasado e entregue ficam fora', …);
test('devolução total fora; parcial mantém marca', …);
test('ordenar: vermelhos, amarelos, neutros por prazo; despachados por último, mais recente primeiro', …);
test('contarEtapas: pendentes = a_faturar + aguardando; alertas contados', …);
```

(Os `…` são testes do mesmo formato: uma linha de entrada, asserts em `etapa`, `status`, `alerta`, `tom`, `etiqueta` conforme a tabela "Etapa e status" do spec.)

- [ ] **Step 2: Rodar e ver falhar** — `node --test test/expedicao-regras.test.mjs` → FAIL (módulo não existe).

- [ ] **Step 3: Implementar `coletores/expedicao-regras.mjs`**
  - `linhaDoFaturado`: chama `coletaDoFaturado(p, agoraMs, fuso, opcoes)` **ignorando `visivel`**. Antes de mapear pela situação: se `coletado_em` (ou `na_agencia_em` da Magalu) cai no dia local de hoje → `despachado`; se cai em outro dia → `null`. Depois mapeia `situacao` pela tabela do spec; `devolvido`, `be_em_entrega` (sem `coletado_em`), `be_sem_baixa`, `be_atrasado`, `be_entregue`, `be_saiu` de outro dia → `null`. `ras_estado === 'PENDING_DROP_OFF'` (Amazon) → status "Levar à postagem".
  - `tom`: prazo vencido (ou Magalu depois das 14h locais do dia do prazo, já refletido em `nao_entregue_agencia`) → vermelho; prazo hoje → amarelo; senão neutro; despachado → neutro.
  - `alerta`: tom vermelho, "Sem despacho", etiqueta com `problema`, `nao_coletado`, `nao_entregue_agencia`, `magalu_sem_dado`, `chegou_atrasado`.
  - `etiqueta`: só `MZN-`; faturado com `ras_estado` `SEM_PACOTE`/`LABEL_CANCELLED` → `{ problema }`; senão `etiquetaDoPedido(p, agoraMs, fuso)`.
  - Ordem: chave `[peso do tom (vermelho 0, amarelo 1, neutro 2, despachado 3), prazo asc (nulo primeiro entre os vermelhos), pedido_id]`; despachados por `desde.em` desc.

- [ ] **Step 4: Rodar** — `npm test` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(expedicao): regras da tela (etapa, status, alerta, ordem)"`.

---

### Task 3: API `/api/pedidos/expedicao`

**Files:**
- Create: `functions/api/pedidos/expedicao.js`
- Modify: `functions/_lib/consultas.js`
- Test: `test/api-expedicao.test.mjs` (mesmo formato de `test/api-despacho.test.mjs`)

**Interfaces:**
- Consumes: Task 2 (`linhaDoAberto`, `linhaDoFaturado`, `ordenar`, `contarEtapas`); `despachoAberto(db)`, `dadosAte`, `fusoHoras`, `lerAgenda`, `magaluFresca`.
- Produces: `expedicaoFaturados(db, desdeDia)` em `consultas.js` (mesmas colunas de `despachoFaturadosRecentes` + `h.nf`, `h.transportadora`, `r.nf AS ras_nf`, `r.transportadora AS ras_transportadora`); resposta `GET /api/pedidos/expedicao` → `{ linhas: Linha[], contagem, atualizado }`, com `nf`/`transportadora` do histórico ou, se nulos, do rastreio.

- [ ] **Step 1: Testes que falham** em `test/api-expedicao.test.mjs`:
  - `marketing sem aba pedidos recebe 403` (usuário `mkt@exemplo.com`, como no teste do despacho).
  - `aberto e faturado aparecem, faturado vencido não some` — um aberto e um faturado de prazo ontem sem coleta → 2 linhas, etapas `a_faturar` e `aguardando`.
  - `janela de 15 dias` — faturado com `dia` de 14 dias atrás sem coleta aparece; de 16 dias não.
  - `nf do histórico, senão do rastreio` — histórico com `nf` nula e rastreio com `nf = '777'` → linha com `nf = '777'`.
  - `resposta sem campos internos` — nenhuma linha tem `ras_situacao`, `ras_estado`, `fonte`, `historico`.

- [ ] **Step 2: Rodar e ver falhar** — `node --test test/api-expedicao.test.mjs` → FAIL.

- [ ] **Step 3: Implementar** `onRequestGet(context)`: `exigirAba(context, 'pedidos')`; `desdeDia` = dia local de 15 dias atrás; IDs abertos excluem duplicatas do histórico (como em `despacho.js`); `magaluFresca` como em `despacho.js`; monta linhas, filtra `null`, `ordenar`, `contarEtapas`; `json({ linhas, contagem, atualizado: await dadosAte(db, 'despacho') })`.

- [ ] **Step 4: Rodar** — `npm test` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(expedicao): endpoint /api/pedidos/expedicao"`.

---

### Task 4: Sub-aba Expedição (tela normal)

**Files:**
- Create: `public/js/views/expedicao.js`
- Modify: `public/js/estado.js` (`SUBS.pedidos` ganha `'expedicao'` depois de `'marketplaces'`), `public/js/views/pedidos.js` (`itensSubPedidos` ganha `{ id: 'expedicao', rotulo: 'Expedição', n: pendentes com alerta }`, `PAINEIS.expedicao`, ramo no `render` que delega a `expedicao.js`), `public/app.css`
- Test: `test/views-expedicao.test.mjs`, `test/estado.test.mjs`, `test/views-pedidos.test.mjs`

**Interfaces:**
- Consumes: resposta da Task 3; `esc`, `quando` de `ui.js`; `bloco`, `pintarFileira` de `comum.js`.
- Produces (puras, exportadas de `expedicao.js`): `filtrar(linhas, { etapa, marketplace, busca, soAlerta }) -> Linha[]` (etapa `'pendentes'` = a_faturar + aguardando; busca casa prefixo/trecho do pedido ou de qualquer NF, sem diferenciar maiúsculas), `textoDesde(linha, agoraMs, fuso)` ("Entrou hoje 09:12" / "Entrou 14/12 09:12" / "Faturado hoje 10:05" / "Faturado 14/12" / "Saiu às 15:40"), `textoPrazo(linha, agoraMs, fuso)` ("Vencido 14/12" / "Hoje" / "Hoje até 14h" (Magalu) / "Amanhã" / "18/12" / "—"), `textoEtiqueta` (reusa o de `pedidos.js`; problema → "sem etiqueta"/"cancelada"), `apelidoTransportadora(nome)` (mapa `{ ECTBR: 'Correios' }`, demais como vieram, nulo → "—"), `htmlTabela(linhas, agoraMs, fuso) -> string`, `htmlQuadros(contagem, etapaAtual) -> string`, `montar(el, ctx)` (DOM).

- [ ] **Step 1: Testes que falham**
  - `estado.test.mjs`: `#pedidos/expedicao` → `{ aba: 'pedidos', sub: 'expedicao' }`.
  - `views-pedidos.test.mjs`: `itensSubPedidos` tem `expedicao` em 3º, rótulo "Expedição".
  - `views-expedicao.test.mjs`: `filtrar` por etapa/marketplace/alerta; `busca por uma das NFs` (linha `nf: '404968, 404970'`, busca `'404970'` acha); `textoDesde` e `textoPrazo` em cada caso acima com `AGORA`/`FUSO` fixos; `apelidoTransportadora('ECTBR') === 'Correios'`; `htmlTabela` tem 8 colunas na ordem Pedido, NF, Canal, Transp., Status, Etiqueta, Desde, Prazo de envio, escapa HTML (`pedido_id` com `<b>`), linha vermelha tem classe `exp-vermelho`, só a célula do prazo tem classe de tom; `htmlQuadros` tem 4 botões (Pendentes, A faturar, Aguardando coleta, Despachados hoje) com `aria-pressed` no atual.

- [ ] **Step 2: Rodar e ver falhar** — `npm test` → FAIL.

- [ ] **Step 3: Implementar.** Layout do modelo v3: cabeçalho "Expedição" + "atualizado às HH:MM"; quadros (botões); linha de chips de marketplace (botões, "Todos" + nomes presentes nos dados, ordenados pt-BR); campo de busca com `<label>`; chave "Só com alerta" (checkbox com label); tabela; marca "devolução parcial" como em Marketplaces; vazio → mesma lógica de `mensagemVazia`. Filtro e busca só no navegador sobre a resposta carregada. Recarga: `setInterval` de 5 min só enquanto a sub-aba está viva (`ctx.vivo()`), recarregando o endpoint e repintando com os filtros atuais. CSS com prefixo `exp-`, no tema atual do painel.

- [ ] **Step 4: Rodar** — `npm test` → PASS. Conferência local: `npx wrangler pages dev public --port 8796 --persist-to .wrangler/state` com banco semeado (`npm run semear`), abrir `#pedidos/expedicao`, ver quadros, filtros e tabela.

- [ ] **Step 5: Commit** — `git commit -m "feat(expedicao): sub-aba Expedição em Pedidos"`.

---

### Task 5: Modo TV

**Files:**
- Modify: `public/js/views/expedicao.js`, `public/app.css`
- Test: `test/views-expedicao.test.mjs`

**Interfaces:**
- Consumes: `filtrar`, `htmlTabela` (Task 4).
- Produces: `paginar(linhas, pagina, porPagina = 15) -> { itens, pagina, total }` (página fora do intervalo volta à 1; `total` mínimo 1); `POR_PAGINA = 15`, `TROCA_MS = 15000`, `RECARGA_MS = 300000`; `modoTvDaUrl(hash) -> boolean` (`tv=1` na query do hash).

- [ ] **Step 1: Testes que falham**
  - `paginar: 40 linhas, página 3 tem 10 e total 3`; `paginar: página 4 volta à 1`; `paginar lista vazia` → `{ itens: [], pagina: 1, total: 1 }`.
  - `modoTvDaUrl('#pedidos/expedicao?tv=1') === true`; sem `tv` → `false`.

- [ ] **Step 2: Rodar e ver falhar** — `node --test test/views-expedicao.test.mjs` → FAIL.

- [ ] **Step 3: Implementar.** Botão "Modo TV" na barra da sub-aba: acrescenta `tv=1` ao hash com `history.replaceState`, chama `document.documentElement.requestFullscreen()` (se falhar ou não existir, segue só com a classe), põe a classe `exp-tv` no `<body>` (esconde menu, barra de filtros, chips e busca; letra maior), mostra o filtro atual no título e "página X de Y". Troca de página a cada `TROCA_MS` com `paginar`; ao recarregar os dados, mantém a página se ainda existir. Sai com Esc (`fullscreenchange` sem elemento) ou botão "Sair do modo TV" (`<button>` com texto): remove `tv=1`, a classe e os timers. Abrir a URL com `tv=1` já entra no modo (sem tela cheia, que exige clique). Fora do Modo TV, a tabela também pagina com botões Anterior/Próxima (`<button>` com `aria-label`).

- [ ] **Step 4: Rodar** — `npm test` → PASS. Conferência local: entrar e sair do Modo TV, ver a troca de páginas, abrir a URL com `tv=1`.

- [ ] **Step 5: Commit** — `git commit -m "feat(expedicao): Modo TV com troca de páginas"`.

---

### Task 6: Versão 0.20.0, README e conferência com dados reais

**Files:**
- Modify: `package.json`, `package-lock.json`, `public/js/versao.js`, `README.md`

- [ ] **Step 1:** Versão 0.20.0 nos três arquivos; `test/versao.test.mjs` garante a igualdade.
- [ ] **Step 2:** README: seção "Expedição" (o que mostra, Modo TV com `#pedidos/expedicao?tv=1`, migração 0015 e preenchimento de NF de até 100 por rodada).
- [ ] **Step 3:** `npm test` → PASS (todos).
- [ ] **Step 4: Conferência real só leitura:** rodar a consulta da Task 3 contra o D1 remoto (`npx wrangler@4 d1 execute painel --remote --json --command "…"`, sem gravar) e o mapeamento da Task 2 num script do scratchpad; comparar contagens com o modelo v3 e com a aba Marketplaces (abertos iguais; aguardando ≥ Marketplaces). Anotar números no ledger.
- [ ] **Step 5: Commit** — `git commit -m "chore: v0.20.0 (Expedição)"`.

### Task 7: Publicação (cada passo com OK do usuário)

- [ ] Push do ramo `feat/tela-expedicao` + PR no `alvesblucas/vtex-painel` (sem menção à IA no texto), CI verde, merge.
- [ ] Tag `v0.20.0`; `gh variable set PAINEL_VERSAO --body v0.20.0` na instância; `painel-deploy.yml` fora de 03:45/15:40 UTC; conferir migração 0015 no D1 remoto (`PRAGMA table_info(despacho_historico)`).
- [ ] Esperar 2–3 rodadas do despacho e conferir: linhas com `nf` nula nos últimos 7 dias caindo a ~0; abrir `#pedidos/expedicao` e `?tv=1` no painel real.
- [ ] Sem mudança na instância (`bisturi-automacoes`).
