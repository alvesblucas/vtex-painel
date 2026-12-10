# Rastreio da Raia — plano de execução

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** os pedidos RDM faturados ganham linha na tabela `rastreio` a partir da API do Portal RD. Com isso, a aba
Marketplaces mostra Coletado / Não coletado e a busca do Rastreio acha os pedidos RDM.

**Architecture:** coletor novo `coletar-raia.mjs`, com regras puras em `raia-regras.mjs` e cliente só-GET em
`raia.mjs`. Ele grava na mesma tabela `rastreio`, com `fonte = 'raia'` (migração 0011). O coletor da Intelipost
passa a ignorar as linhas da Raia. Telas e regras do despacho não mudam.

**Tech Stack:** Node ≥ 22.5 (ESM, `node:test`), Cloudflare D1 (REST + wrangler), GitHub Actions (instância
`bisturi-automacoes`).

**Spec:** `docs/superpowers/specs/2026-12-10-rastreio-raia-design.md`

## Global Constraints
- Só GET na API da Raia. Headers `x-user-email`, `x-api-key`, `x-store-key`. Env `RAIA_EMAIL`, `RAIA_API_KEY`,
  `RAIA_STORE_KEY`, opcional `RAIA_BASE` (padrão `https://portal.rdmarketplace.com.br/app/Api/V1`).
- Nunca gravar nem logar `shipping_address`, `customer`, `billing_address` ou nome/documento de recebedor. Mensagens
  passam por `semRecebedor`. Erros passam por `limparErro` com as 3 chaves.
- Datas da RD sem fuso (`aaaa-mm-dd hh:mm:ss`) = horário local `cfg.fusoHoras`. Gravar ISO UTC.
- `coletado_em`: COLETA REALIZADA, senão o 1º evento que não seja CRIADO NA TRANSPORTADORA nem DESPACHADO.
  `shipping.shipped_date` NÃO é usado.
- Situação pelos eventos. Status RD só decide `entregue` (6) e `cancelado`.
- Ligação: `despacho_historico.pedido_id LIKE 'RDM-<marketplace_number>-%'`, só com exatamente 1 resultado.
  `nf_emissao` = `despacho_historico.faturado`.
- Janela da lista: 20 dias. 50 por página. Timeout 10 s por GET. Orçamento 60 s. Até 3 tentativas em 429/5xx.
- Versão 0.15.0. Commits só como alvesblucas (sem coautor).

## Review Focus
1. Linha RDM já existente na `rastreio` vinda da Intelipost (fonte padrão) não pode virar duplicata nem quebrar o
   upsert. A Raia sobrescreve com `fonte = 'raia'`. Teste na Task 4.
2. Pedido com eventos repetidos e fora de ordem (a lista traz pares com a mesma data): `coletado_em` tem de ser o
   menor evento válido, e o histórico sem duplicatas. Teste na Task 2.
3. Lista com `marketplace_number` que bate com 0 ou com 2 pedidos no despacho (ex.: desmembrado `-01`/`-02`): não
   grava e conta "sem ligação". Teste na Task 4.
4. API com `result.error = true`, corpo não-JSON ou página faltando no meio: a rodada falha limpa (registra coleta
   ok=0, sem segredo na mensagem) e não grava pela metade. Teste na Task 3/4.
5. `previsao_original` não pode ser trocada quando a RD atualiza a previsão. A primeira vista fica. Teste na Task 4.

---

### Task 1: coluna `fonte` e coletor da Intelipost ciente dela

**Files:**
- Create: `migrations/0011_rastreio_fonte.sql`
- Modify: `coletores/rastreio-regras.mjs` (COLUNAS, linhaCompleta), `coletores/coletar-rastreio.mjs`
- Test: `test/rastreio-regras.test.mjs`, `test/coletar-rastreio.test.mjs`, `test/migracoes.test.mjs` (se ele
  lista as migrações)

**Interfaces:**
- Produces: `COLUNAS` termina em `'coletado_em', 'fonte'`; `linhaCompleta(parcial)` preenche `fonte` com
  `parcial.fonte ?? 'intelipost'`.

- [ ] **Step 1: testes que falham**
  - `linhaCompleta({pedido_id:'x'}).fonte === 'intelipost'` e `linhaCompleta({pedido_id:'x', fonte:'raia'}).fonte === 'raia'`.
  - `coletar-rastreio`: com uma linha `{pedido_id:'RDM-1-01', fonte:'raia', encontrado:1, consultado: <antigo>}` no D1
    falso, a rodada **não** chama `intelipost.consultar` para `RDM-1-01` e não regrava essa linha.
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3: implementar**
  - Migração: `ALTER TABLE rastreio ADD COLUMN fonte TEXT NOT NULL DEFAULT 'intelipost';`, com comentário de uma linha.
  - `coletar-rastreio.mjs`: o SELECT das linhas ganha `WHERE fonte = 'intelipost'`. Ler também
    `SELECT pedido_id FROM rastreio WHERE fonte != 'intelipost'` para um Set `deOutraFonte`, que entra no `continue`
    dos faturados novos (junto de `conhecidos`/`ignorados`) e tira essas linhas de `gravar` antes do upsert.
    Limpeza continua valendo para todas as fontes.
- [ ] **Step 4:** `npm test` → passa (469+ testes).
- [ ] **Step 5:** commit `feat(rastreio): coluna fonte; Intelipost ignora linhas de outra fonte`.

### Task 2: regras puras da Raia

**Files:**
- Create: `coletores/raia-regras.mjs`, `test/raia-regras.test.mjs`, `test/fixtures/raia-lista.json` (resposta
  inventada no formato real, **com** `shipping_address`/`customer` falsos para provar que não são gravados)

**Interfaces:**
- Consumes: `SITUACOES`, `semRecebedor`, `linhaCompleta` de `rastreio-regras.mjs`.
- Produces:
  - `localParaIso(texto: string, fusoHoras: number): string|null`, `'2026-12-09 07:59:26'`, `-3` →
    `'2026-12-09T10:59:26.000Z'`; vazio/inválido/`'-'` → null.
  - `eventosDe(order, fusoHoras): {em, estado, mensagem}[]`, de `order.shipping.status[]` (`date`, `label`),
    sem duplicatas (mesmo `em` e rótulo), do mais novo para o mais velho. `estado` = rótulo, `mensagem` =
    `semRecebedor(rótulo)`.
  - `coletadoDaRaia(eventos): string|null` (regra das Global Constraints).
  - `situacaoDaRaia(order, eventos, coletadoEm): chave de SITUACOES`. Ordem: cancelado (`CANCELADO_STATUS`) →
    entregue (status 6 ou rótulo `/^ENTREGUE|ENTREGA REALIZADA/i`) → problema (último evento casa
    `/PROBLEMA|AUSENTE|RECUS|EXTRAV|AVARIA|DEVOLU|NAO ENTREGUE|NÃO ENTREGUE/i`) → saiu (último evento
    `/SAIU PARA ENTREGA/i`) → transito (coletadoEm) → aguardando.
  - `CANCELADO_STATUS: Set<number>`, inicialmente vazio. A Task 4, Step 0 preenche com o código real.
  - `linhaDaRaia(order, base: {pedido_id, canal, faturado}, anterior: {previsao_original}|null, agoraIso, fusoHoras)`
    → objeto `linhaCompleta` com os campos do item 5 do spec, `fonte: 'raia'`, `numero_mkt: 'RDM-' + marketplace_number`,
    `link` só se começar com `https://`, `historico` = JSON dos eventos, `previsao_original` =
    `anterior?.previsao_original ?? previsao`.

- [ ] **Step 1: testes que falham** (`test/raia-regras.test.mjs`), com dados da fixture:
  - etiqueta só (CRIADO NA TRANSPORTADORA + DESPACHADO 14:41:25) → `coletadoDaRaia` null, situação `aguardando`, mesmo com status 5;
  - DESPACHADO 08/12 14:41:25 + EM TRANSFERENCIA 09/12 07:59:26 (duplicado) → `coletado_em` `'2026-12-09T10:59:26.000Z'`, situação `transito`, histórico com 3 eventos;
  - COLETA REALIZADA posterior a EM TRANSFERENCIA → `coletado_em` = data da COLETA REALIZADA;
  - último evento SAIU PARA ENTREGA → `saiu`; PROBLEMA OPERACIONAL → `problema`; status 6 → `entregue` com `entregue_em` = `delivered_date` convertido e `finalizado` = agora;
  - `JSON.stringify(linhaDaRaia(...))` não contém o nome nem o CPF falsos da fixture;
  - link `http://...` → `link` null;
  - `anterior.previsao_original = '2026-12-20'` com nova previsão 21/12 → mantém 20/12.
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3:** implementar as funções acima.
- [ ] **Step 4:** `npm test` → passa.
- [ ] **Step 5:** commit `feat(raia): regras puras do rastreio da Raia`.

### Task 3: cliente só-GET do Portal RD

**Files:**
- Create: `coletores/raia.mjs`, `test/raia.test.mjs`

**Interfaces:**
- Produces: `criarRaia({ email, apiKey, storeKey, base?, fetch?, esperar? })`, que lança erro se alguma credencial
  estiver vazia, e devolve:
  - `{ stats: {consultas, erros429}, listar(status: number, inicio: 'aaaa-mm-dd', fim: 'aaaa-mm-dd', { prazoMs }): Promise<order[]> }`.
  - `listar` pagina `/Orders/list?status&start_date&end_date&page&per_page=50` até `result.pages_count` e
    devolve `result.data[].order`. Lança erro com `result.error` true, corpo não-JSON ou HTTP de erro (mensagem
    `GET /Orders/list -> <status>`, sem query nem headers). Em 429/5xx espera 1 s × tentativa, até 3. Timeout de
    10 s por GET. Se passar de `prazoMs`, lança `'orçamento da Raia esgotado'`.

- [ ] **Step 1: testes que falham** (fetch falso):
  - envia os 3 headers e `per_page=50`; 3 páginas (`pages_count: 3`) → junta as 3;
  - 429, 429, 200 → ok com `stats.erros429 === 2`; 4 respostas 429 → lança;
  - `{result:{error:true}}` → lança; o texto do erro não contém a apiKey;
  - credencial vazia → lança `RAIA_* vazia`.
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3:** implementar no molde de `intelipost.mjs` (sem nenhuma operação que não seja GET).
- [ ] **Step 4:** `npm test` → passa.
- [ ] **Step 5:** commit `feat(raia): cliente só leitura da API do Portal RD`.

### Task 4: coletor `coletar-raia.mjs` e config

**Files:**
- Create: `coletores/coletar-raia.mjs`, `test/coletar-raia.test.mjs`
- Modify: `coletores/config.mjs` (+ `test/config.test.mjs`), `config.exemplo.json`

**Interfaces:**
- Consumes: Tasks 1–3; `registrarColeta`, `limparErro` (coletar-pedidos), `upsertSql`, `sqlValor`, `criarD1Rest`,
  `aplicarComRetentativa` (d1), `pastaTemporaria` (coletar-travados).
- Produces: `rodarRaia({ agoraMs, segredos, orcamentoMs = 60_000 }, { d1, raia, cfg, aplicar, relogio?, log? })`
  → `{ lidos, gravados, semLigacao, ms }`; CLI `node coletores/coletar-raia.mjs --config <caminho>`.
  Config: `rastreio.raia = { prefixo: 'RDM', status: [4, 5, 6] }` (opcional; sem ele o coletor loga
  "Raia desligada" e sai com 0).

- [ ] **Step 0 (só leitura, com as credenciais locais de `Desktop/raia rastreio/acesso.env.txt`, sem imprimir):**
  rodar `listar` sem filtro de status nos últimos 30 dias. Anotar no plano os códigos de status que aparecem
  (cancelado?) e se `start_date` filtra por criação. Preencher `CANCELADO_STATUS` e incluir o código no
  `status` padrão. Se não aparecer cancelado, deixar o Set vazio e registrar isso.
- [ ] **Step 1: testes que falham** (D1 falso com `despacho_historico` e `rastreio`, Raia falsa):
  - 3 pedidos da fixture, todos ligados → 3 linhas `fonte='raia'`, `numero_mkt` `RDM-…`, `nf_emissao` = `faturado`;
  - `marketplace_number` sem pedido no despacho e outro com `-01` e `-02` → não gravados, `semLigacao === 2`;
  - linha RDM já existente com fonte `intelipost` → passa a `fonte='raia'` (upsert por `pedido_id`);
  - `previsao_original` anterior mantida;
  - `listar` lança → `registrarColeta` com `ok: 0`, erro sem a apiKey, nada aplicado, rodada relança;
  - `cfg.rastreio.raia` ausente → não chama a Raia;
  - `config.mjs`: `rastreio.raia.prefixo` precisa ser texto não vazio, e `status` uma lista de inteiros; senão, erro.
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3: implementar**
  - Janela: `inicio` = dia local de `agoraMs − 20 dias`, `fim` = dia local de hoje. Chama `listar` para cada status
    da config, com o orçamento restante.
  - Ligação: um SELECT só, `SELECT pedido_id, marketplace, faturado FROM despacho_historico WHERE pedido_id LIKE
    '<prefixo>-%'`, indexado em memória por `pedido_id.replace(/-\d+$/, '')`. Anteriores:
    `SELECT pedido_id, previsao_original FROM rastreio WHERE fonte = 'raia'`.
  - Um `aplicar` com o upsert `rastreio` por `pedido_id`. `registrarColeta(d1, { fonte: 'raia', … })`.
    Log: `Raia: N lidos, N gravados, N sem ligação, X s`.
  - CLI no molde de `coletar-rastreio.mjs`, guarda `pathToFileURL`, segredos = VTEX/CF + as 3 da Raia.
- [ ] **Step 4:** `npm test` → passa.
- [ ] **Step 5:** commit `feat(raia): coletor do rastreio da Raia no painel`.

### Task 5: documentação, versão e conferência local

**Files:**
- Modify: `README.md` (seção do rastreio: Raia, env, config `rastreio.raia`), `package.json` (0.15.0),
  e o que `test/versao.test.mjs` exigir.

- [ ] **Step 1:** README + versão. `npm test` → passa.
- [ ] **Step 2: conferência local** (só leitura na Raia): `npm run db:migrar` + semear. Rodar o coletor contra o
  D1 local com as credenciais locais. Na tela (`npm run dev`), conferir a aba Marketplaces (Coletado da Raia) e a
  busca `RDM-…` no Rastreio, em desktop e em 500 px.
- [ ] **Step 3:** commit `docs: rastreio da Raia; v0.15.0`. Abrir PR (ramo `feat/rastreio-raia`) e fazer a revisão final.

### Task 6: operação (cada passo só com OK do usuário)
- [ ] Merge do PR, tag `v0.15.0`, variável `PAINEL_VERSAO=v0.15.0` e deploy (migração 0011 aplicada).
- [ ] Secrets `RAIA_EMAIL`, `RAIA_API_KEY`, `RAIA_STORE_KEY` no `bisturi-automacoes`, via `gh secret set` lendo do
  arquivo, sem imprimir.
- [ ] PR da instância: `config.json` ganha `rastreio.raia`, e `painel-despacho.yml` ganha o passo "Coletar rastreio
  da Raia" depois do da Intelipost (mesmo padrão de falha isolada dos outros passos, `timeout-minutes: 3`,
  env com as 3 chaves).
- [ ] Rodada manual: conferir o log (lidos/gravados/sem ligação) e buscar no painel 1 RDM coletado e 1 não coletado.
- [ ] Atualizar a memória e o `reference_automacoes`.
