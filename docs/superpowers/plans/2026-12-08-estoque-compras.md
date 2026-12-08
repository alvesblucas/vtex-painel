# Estoque para o Compras + sub-abas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Aba Estoque com Comprar / Pedido feito / Voltaram ao estoque (marcar pedido feito com previsão), coletada 2×/dia útil, e sub-abas também na aba Pedidos (Site / Marketplaces / Histórico).

**Architecture:** Regras puras em `coletores/estoque-regras.mjs`; coletor `coletores/coletar-estoque.mjs` (busca pública da loja, sem credencial VTEX) grava em 4 tabelas novas (migração 0008) + `estoque_dia`; API em `functions/api/estoque*`; componente de sub-abas em `public/js/views/comum.js` com rota `#aba/sub`; view nova `public/js/views/estoque.js`; número do menu genérico por aba.

**Tech Stack:** Node 22 ESM, Cloudflare Pages Functions + D1, node:test com `test/d1-falso.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-08-estoque-compras-design.md`

## Global Constraints

- Busca pública: host vem do campo novo `estoque.host` do config (validado em `coletores/config.mjs`: `https://` obrigatório); a instância põe `https://www.bisturi.com.br` — **nada da Bisturi no código do produto** (repo público MIT).
- Sem estoque = `fq=isAvailablePerSalesChannel_1:0`; top = `&O=OrderByTopSaleDESC`, 200 itens; página 50; `_from` máx. 2500; por departamento (`/api/catalog_system/pub/category/tree/1`); 3 tentativas (5 s × tentativa), 4xx não repete.
- Trava: leu < 90% do total sem estoque → falha sem gravar (`coletas` fonte `estoque` ok=0).
- Datas de dia em horário local (`FUSO_HORAS`, padrão −3). Preço em centavos inteiros.
- Previsão obrigatória `AAAA-MM-DD` entre hoje −7 e hoje +365; obs opcional ≤ 200 caracteres.
- `quem` = e-mail do usuário do painel (permitido); nenhum outro dado pessoal no D1 ou no log.
- Escrita do coletor numa só aplicação (`aplicar(sql)`), gravando no registro só diferenças.
- Situação do pedido: previsão < hoje → `atrasado` (N dias); ≤ 3 dias → `chega`; senão `no_prazo`.
- Dias sem estoque: vermelho ≥ 30, amarelo ≥ 7; "N+ dias" quando `desde_minimo = 1`.
- Voltaram: mantidos 14 dias; número da sub-aba e cartão = últimos 7 dias.
- Versão 0.12.0 (package.json, package-lock.json ×2, public/js/versao.js).
- Commits como alvesblucas, sem linha de co-autor. PT-BR em toda a interface.

## Review Focus

- Busca pública devolve página vazia no meio de um departamento (resposta parcial) → registro não perde `desde` de quem continua sem estoque (trava dos 90%).
- Produto com pedido feito some da varredura porque foi desativado → pedido continua, linha "fora do site"; não vira "voltou".
- Duas coletas no mesmo dia → `estoque_dia.novos` não dobra; `desde` não muda.
- POST de pedido sem a aba estoque, sem Origin, com data inválida ou obs > 200 → 403/400 e nada gravado.
- Hash antigo `#pedidos` e `#estoque` (sem sub) → abre a primeira sub-aba; sub inválida → primeira sub-aba, sem erro.

---

### Task 1: Regras puras + migração 0008

**Files:**
- Create: `coletores/estoque-regras.mjs`, `migrations/0008_estoque_compras.sql`
- Modify: `test/migracoes.test.mjs` (TABELAS)
- Test: `test/estoque-regras.test.mjs`

**Interfaces — Produces:**
- `atualizarRegistro(anterior: Map<id,{desde,desde_minimo}>, ids: Set<id>, dia: string, primeira: boolean) → { registro: Map, entraram: id[], sairam: id[] }` — quem continua mantém; entrou ganha `dia` com `desde_minimo = primeira ? 1 : 0`.
- `linhaTop(produto, posicao) → { posicao, produto_id, nome, marca, ref, ean, categoria, preco, url }` (ref/ean juntando itens com ", "; categoria `a > b`; preco centavos ou null).
- `situacaoPedido(previsao, hoje) → { situacao: 'atrasado'|'chega'|'no_prazo', dias }`.
- `diasSemEstoque(desde, desde_minimo, hoje) → { dias, texto }` (`"12 dias"`, `"40+ dias"`, `"hoje"` para 0).
- `validarPedido({ previsao, obs }, hoje) → { previsao, obs }` ou lança `Error` com mensagem PT-BR.
- Tabelas: `estoque_zerados(produto_id PK, desde, desde_minimo INTEGER)`, `estoque_top(posicao PK, produto_id, nome, marca, ref, ean, categoria, preco INTEGER, url)`, `estoque_voltaram(produto_id PK, voltou, nome, marca, ref, url, tinha_pedido INTEGER, previsao)`, `compras_pedidos(produto_id PK, previsao, obs, quem, quando, nome, marca, ref, url, fora_do_site INTEGER DEFAULT 0)`.

- [ ] **Step 1: testes** — `atualizarRegistro` (mantém desde; entra com dia; sai; primeira marca desde_minimo=1); `linhaTop` com 2 SKUs (ref "A1, A2"), preço 39.9 → 3990, sem preço → null; `situacaoPedido('2026-12-05','2026-12-08')` → atrasado 3; `('2026-12-10', ...)` → chega 2; `('2026-12-20', ...)` → no_prazo; `diasSemEstoque('2026-10-26',1,'2026-12-08')` → texto `"43+ dias"`; `validarPedido` aceita obs vazia, recusa `'2026-13-01'`, hoje−8, hoje+366, obs de 201 caracteres; migracoes com as 4 tabelas.
- [ ] **Step 2:** `node --test test/estoque-regras.test.mjs test/migracoes.test.mjs` → FAIL (módulo/tabelas ausentes).
- [ ] **Step 3:** implementar as funções e a migração.
- [ ] **Step 4:** mesmos testes → PASS.
- [ ] **Step 5:** commit `feat(estoque): regras e tabelas do estoque para compras`.

### Task 2: Coletor `coletar-estoque.mjs` + importação

**Files:**
- Create: `coletores/coletar-estoque.mjs`, `coletores/importar-estoque.mjs`
- Test: `test/coletar-estoque.test.mjs` (busca falsa em memória + `criarD1Falso`, aplicar executa o SQL no d1 falso como em `coletar-travados.test.mjs`)

**Interfaces:**
- Consumes: Task 1; `upsertSql`, `sqlValor`, `criarD1Rest`, `aplicarComRetentativa` (`d1.mjs`); `registrarColeta`, `limparErro` (`coletar-pedidos.mjs`).
- Produces: `rodarEstoque({ agoraMs, fusoHoras = -3 }, { buscar, d1, aplicar, log }) → { semEstoque, top, voltaram }` onde `buscar(caminhoEQuery) → { json, recursos }` (`recursos` = total do header `resources`). CLI `--config <caminho>`; `importarEstoque(painelJson, { d1, aplicar, hoje })`.

Algoritmo de `rodarEstoque`: lê `estoque_zerados`, `estoque_top`, `compras_pedidos` via `d1`; varre IDs sem estoque por departamento; trava 90%; `atualizarRegistro` (`primeira` = registro vazio); top 200 → `linhaTop`; voltaram = (top anterior ∪ pedidos) que saíram dos IDs — para os de `compras_pedidos`, consulta `fq=productId:<id>` e só é "voltou" se vier com oferta disponível (`AvailableQuantity > 0`); sem resultado → `fora_do_site = 1` no pedido; SQL único: DELETE/INSERT diferenças do registro, DELETE+INSERT do top, upsert voltaram, DELETE pedidos que voltaram, prune voltaram > 14 dias, upsert `estoque_dia` (`novos` = soma de `entraram` do dia: na 2ª rodada do dia usa `novos = novos + N`, nunca recontando quem já entrou); `registrarColeta` fonte `estoque`; log `Estoque: N sem estoque, N no top, N voltaram`.

`importarEstoque`: para cada item de `listas['top-sem-estoque'].itens` ainda em `estoque_zerados`, grava `desde` = data de `sem_estoque_desde` (sem " ou antes") e `desde_minimo` = 1 se tinha " ou antes"; só roda se nenhum pedido existir (idempotente).

- [ ] **Step 1: testes** — primeira rodada grava registro com desde_minimo=1, top com 200 linhas máx., coletas ok=1; segunda rodada mantém desde; produto que saiu do top anterior vira voltou; produto com pedido que saiu e a consulta por id vem disponível → voltou com `tinha_pedido=1` e pedido apagado; consulta vem vazia → pedido fica com `fora_do_site=1`; resposta parcial (< 90%) → lança, nada gravado, coletas ok=0; duas rodadas no mesmo dia → `novos` não dobra; log sem nada além de contagens; importação aplica desde e desde_minimo.
- [ ] **Step 2:** `node --test test/coletar-estoque.test.mjs` → FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** → PASS; `npm test` verde.
- [ ] **Step 5:** commit `feat(estoque): coletor dos mais vendidos sem estoque`.

### Task 3: API do Estoque

**Files:**
- Create: `functions/api/estoque.js`, `functions/api/estoque/contagem.js`, `functions/api/estoque/pedido.js`
- Modify: `functions/_lib/consultas.js` (`estoqueCompras(db, hoje)`)
- Test: `test/api-estoque.test.mjs` (padrão de `test/api-site.test.mjs`)

**Interfaces:**
- Consumes: Task 1 (`situacaoPedido`, `diasSemEstoque`, `validarPedido`); `exigirAba`, `comandoAuditoria`, `lerCorpo`, `somenteChaves`, `invalido`, `dadosAte`.
- Produces: `GET /api/estoque` → `{ comprar: [{...top, dias, texto_dias}], pedidos: [{..., situacao, dias_situacao, texto_dias}], voltaram: [...14d], cartoes: { falta_pedir, zerados_30, pedido_feito, atrasados, voltaram_7 }, contagem: { comprar, pedido_feito, voltaram }, atualizado }`; `GET /api/estoque/contagem` → `{ total }` (= falta_pedir); `POST /api/estoque/pedido` corpo `{ produto_id, previsao, obs, pedido: true|false }` → grava/apaga em `compras_pedidos` (retrato copiado de `estoque_top`; produto fora do top → 400) + auditoria `estoque.pedido`/`estoque.pedido-desfeito` num `db.batch`.

- [ ] **Step 1: testes** — sem a aba estoque → 403 nas três; comprar exclui produto com pedido; zerados_30 conta só top sem pedido com dias ≥ 30; pedido atrasado/chega/no_prazo; POST grava com quem/quando e auditoria; POST data inválida/obs 201/campo extra → 400 e nada gravado; desfazer apaga; contagem = falta pedir.
- [ ] **Step 2:** `node --test test/api-estoque.test.mjs` → FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** → PASS; `npm test` verde.
- [ ] **Step 5:** commit `feat(estoque): API das listas e do pedido feito`.

### Task 4: Sub-abas + número do menu por aba + Pedidos dividida

**Files:**
- Modify: `public/js/estado.js` (`lerHash` aceita `#aba/sub` → `{ aba, sub, filtros }`; `montarHash(aba, filtros, sub)`), `public/js/views/comum.js` (`subAbas(el, itens, atual, aoTrocar)` → `<nav class="sub-abas" role="tablist">` com `aria-selected`, número opcional e classe `alerta` quando > 0), `public/js/app.js` (ctx.sub, `ctx.irSub(sub)`; selo genérico `SELOS = { pedidos: '/api/pedidos/site/contagem', estoque: '/api/estoque/contagem' }`, um `data-selo="<aba>"` por item), `public/js/views/pedidos.js` (três painéis: `site`, `marketplaces` = cartões+lista, `historico` = histórico; período só aplicável no histórico), `public/css/app.css` (estilo A: linha embaixo, como no esboço)
- Test: `test/estado.test.mjs`, `test/views-comum.test.mjs`, `test/views-pedidos.test.mjs`

**Interfaces — Produces:** `SUBS = { pedidos: ['site','marketplaces','historico'], estoque: ['comprar','pedido-feito','voltaram'] }` em `estado.js`; `htmlSubAbas(itens: {id, rotulo, n?, alerta?}[], atual) → string`.

- [ ] **Step 1: testes** — `lerHash('#estoque/pedido-feito')` → sub `pedido-feito`; `'#pedidos'` → `site`; `'#pedidos/xyz'` → `site`; filtros preservados com `#pedidos/historico?p=7d`; `montarHash` ida e volta; `htmlSubAbas` marca `aria-selected="true"` só na atual, número com classe `alerta` quando > 0 e escapado; números da sub-aba de Pedidos: Site = não conferidos, Marketplaces = atrasado + hoje.
- [ ] **Step 2:** testes → FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** → PASS; `npm test` verde.
- [ ] **Step 5:** commit `feat(ui): sub-abas e Pedidos dividida em Site, Marketplaces e Histórico`.

### Task 5: View do Estoque + planilha + versão

**Files:**
- Create: `public/js/views/estoque.js`
- Modify: `public/js/app.js` (`IMPLEMENTADAS` + `estoque`), `public/css/app.css`, versão 0.12.0 nos 4 lugares, `README.md` (seção Estoque)
- Test: `test/views-estoque.test.mjs`

**Interfaces — Produces (exportadas para teste):** `linhaComprar(item)`, `formPedido(item, hoje)`, `linhaPedido(p)`, `linhaVoltou(v)`, `itensCartoesEstoque(c, temColeta)`, `filtrar(lista, { busca, marca, categoria })` (busca sem acento/maiúsculas em nome, ref, ean), `csvDe(colunas, linhas) → string` (`;`, BOM `﻿`, aspas duplicadas, CRLF).

- [ ] **Step 1: testes** — `filtrar` acha "seringa" em "Seringa" e por EAN; `csvDe` começa com BOM e escapa `a;"b"` → `"a;""b"""`; `linhaComprar` escapa nome com `<`; cor dos dias (≥30 erro, ≥7 aviso); `formPedido` traz `type="date"` com `min`/`max` (hoje−7/hoje+365); `linhaPedido` mostra "Atrasado 3 dias" e "fora do site"; cartões com `—` sem coleta; versão 0.12.0 (`test/versao.test.mjs`).
- [ ] **Step 2:** testes → FAIL.
- [ ] **Step 3:** implementar (mesmo padrão de `bloco`/`aoFalhar`/Conferido da aba Pedidos; após salvar: repinta e `ctx.atualizarSelo()`).
- [ ] **Step 4:** → PASS; `npm test` verde; conferência visual local com `wrangler pages dev` + dados de exemplo (desktop e celular).
- [ ] **Step 5:** commit `feat(estoque): aba Estoque para o Compras (v0.12.0)`.

### Task 6: Instância (ops — cada passo com OK do usuário)

1. PR no vtex-painel → usuário mergeia → tag v0.12.0.
2. PR no bisturi-automacoes: `painel-estoque.yml` (workflow_dispatch + cron reserva, só secrets Cloudflare), `estoque.host` + `agenda.estoque` (seg–sex 07:00–18:00, `horasMax` 7) no config, vigia, README.
3. `PAINEL_VERSAO=v0.12.0` + deploy (migração 0008); mergear o PR; rodar o workflow; rodar `importar-estoque.mjs` com o `painel.json` de 01/12; conferir números contra a última lista de compras.
4. Tarefa do Windows "Bisturi - Estoque" 07:30 e 13:00 seg–sex (mesmo modelo da "Prazo de despacho").
5. Depois de o Compras validar: desligar a lista de compras da issue do Theme (fica a auditoria do catálogo).
