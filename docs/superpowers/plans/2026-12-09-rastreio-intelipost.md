# Rastreio da Intelipost no painel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sub-aba **Rastreio** na aba Pedidos com busca por nº do pedido/NF, cartões e lista "Aguardando coleta", alimentada por um coletor que consulta a Intelipost (só GET) a cada 30 min no job do despacho.

**Architecture:** Regras puras (`coletores/rastreio-regras.mjs`) + cliente HTTP só-GET (`coletores/intelipost.mjs`) + coletor (`coletores/coletar-rastreio.mjs`) que lê faturados da OMS, consulta a Intelipost com orçamento de 30 s e grava na tabela `rastreio` (migração 0009). Function `functions/api/pedidos/rastreio.js` lê do D1; a view `public/js/views/pedidos.js` ganha a sub-aba. Instância (`bisturi-automacoes`) ganha o secret e um passo no `painel-despacho.yml`.

**Tech Stack:** Node 22 ESM (`node --test`), Cloudflare Pages Functions + D1, GitHub Actions. Sem dependência nova.

**Spec:** `docs/superpowers/specs/2026-12-09-rastreio-intelipost-design.md` (ler inteiro antes de começar).

## Global Constraints
- **Nenhum dado pessoal gravado nem logado:** nada de `end_customer`, nome/documento do comprovante (`attachments[].additional_information`), telefone, endereço. Só os campos da tabela `rastreio` (Task 3).
- **Chave da Intelipost (`INTELIPOST_API_KEY`) é acesso total:** só GET no código; nunca em log, erro, banco, Cloudflare ou navegador; entra em `segredos` do `limparErro`.
- Base `https://api.intelipost.com.br/api/v1`, header `api-key`, `Accept: application/json`.
- Ligação: `GET /shipment_order/{orderId}`; se "desconhecido", `GET /shipment_order/invoice/{invoiceNumber}`; se de novo, não encontrado.
- Orçamento do passo: **30 s** de consultas por execução; paralelismo inicial **4**; teto inicial **300** consultas.
- Janela: faturados com NF nos últimos **15 dias**; não finalizado segue consultado até **45 dias** da NF; apagado aos **60 dias** (não finalizado) ou **30 dias depois de finalizar**.
- Não encontrado: nova tentativa no máximo a cada **2 h**, e só enquanto a NF tiver até **2 dias** (depois fica como "Não está na Intelipost" sem reconsultar, até sair da janela de 15 dias e ser apagado).
- Marketplaces sem Intelipost (config `rastreio.semIntelipost`, instância: `["MZN","RDM"]`) e entrega própria (`tipoFrete(p) === 'propria'`) não são consultados nem gravados.
- "Atrasados" e o número da sub-aba contam só **não entregues**; "entregue com atraso" é só rótulo.
- Não usar `delivered_late` da Intelipost.
- Fonte em `coletas`: `rastreio`. Versão do produto: **0.13.0** (`package.json` e `public/js/versao.js`).
- Commits só como `alvesblucas` (sem coautor). Textos de tela em PT-BR.

## Review Focus
1. Pedido com **mais de um volume** em estados diferentes → situação do menos avançado (teste na Task 1).
2. Resposta da Intelipost com `content` **lista** (por NF) com 2+ envios → escolher o de `order_number` igual ao orderId; se nenhum bater, o primeiro (teste na Task 1).
3. **429 repetido** no meio da rodada → para de consultar após 3 respostas 429, grava o que tem e a coleta termina ok (teste na Task 3).
4. Busca com texto curto/estranho (`"1"`, `"%"`, `"'"`) → sem SQL injection, `%`/`_` escapados no LIKE, texto com menos de 4 caracteres devolve vazio (teste na Task 4).
5. `estimated_delivery_date` nulo e original nulo → sem previsão, nunca "atrasado" (teste na Task 1).

---

### Task 1: Regras puras do rastreio

**Files:**
- Create: `coletores/rastreio-regras.mjs`
- Test: `test/rastreio-regras.test.mjs` (fixture: `test/fixtures/intelipost-pedido.json` — copiar a estrutura da resposta de exemplo do spec com **dados pessoais falsos**, incluindo `end_customer` e um attachment POD com `additional_information: { rg, nome }`)

**Interfaces:**
- Produces:
  - `SITUACOES`: `{ aguardando: 'Aguardando coleta', transito: 'Em trânsito', saiu: 'Saiu para entrega', problema: 'Problema na entrega', entregue: 'Entregue', cancelado: 'Cancelado', fora: 'Não está na Intelipost' }`
  - `situacaoDe(estado: string) -> keyof SITUACOES` (mapa do spec; desconhecido → `'transito'`)
  - `ORDEM` (para "menos avançado"): aguardando < transito < saiu < problema < entregue; cancelado à parte
  - `envioDoPedido(content: object|object[], orderId: string) -> object|null`
  - `linhaDoEnvio(envio: object, base: { pedido_id, numero_mkt, canal, nf, nf_emissao }, agoraIso: string) -> LinhaRastreio`
  - `atrasado(linha: LinhaRastreio, agoraMs: number) -> boolean`
  - `entregueComAtraso(linha) -> boolean`
  - `escolherConsultas(linhas: LinhaRastreio[], novos: string[], agoraMs: number, teto: number) -> string[]` (ids em ordem de prioridade)
  - `LinhaRastreio` = colunas da tabela `rastreio` (Task 3): `pedido_id, numero_mkt, canal, nf, nf_emissao, transportadora, metodo, estado, estado_rotulo, situacao, ultimo_evento, ultimo_evento_em, previsao, previsao_original, entregue_em, link, comprovante, historico (string JSON), encontrado (0|1), consultado, finalizado, atualizado`

- [ ] **Step 1: Write the failing tests**

```js
test('situacaoDe mapeia os macro estados', () => {
  assert.equal(situacaoDe('READY_FOR_SHIPPING'), 'aguardando');
  assert.equal(situacaoDe('WAITING_FOR_DROP_OFF'), 'aguardando');
  assert.equal(situacaoDe('SHIPPED'), 'transito');
  assert.equal(situacaoDe('TO_BE_DELIVERED'), 'saiu');
  assert.equal(situacaoDe('CLARIFY_DELIVERY_FAIL'), 'problema');
  assert.equal(situacaoDe('DELIVERED'), 'entregue');
  assert.equal(situacaoDe('CANCELLED'), 'cancelado');
  assert.equal(situacaoDe('XYZ'), 'transito');
});
test('linhaDoEnvio não leva dado pessoal', () => {
  const l = linhaDoEnvio(FIXTURE.content, BASE, AGORA_ISO);
  const tudo = JSON.stringify(l);
  for (const s of ['Fulana', 'Teste', '00011122233', '99 9999-9999', 'RUA FALSA']) assert.ok(!tudo.includes(s), s);
  assert.equal(l.transportadora, 'Azul Cargo');
  assert.equal(l.situacao, 'entregue');
  assert.match(l.link, /^https:\/\/status\.ondeestameupedido\.com\//);
  assert.match(l.comprovante, /^https:\/\/s3-storage\.intelipost\.com\.br\//);
  assert.deepEqual(Object.keys(JSON.parse(l.historico)[0]).sort(), ['em', 'estado', 'mensagem']);
  assert.ok(l.finalizado);
});
test('volume menos avançado manda na situação', () => { /* 2 volumes: DELIVERED e IN_TRANSIT → 'transito', finalizado null */ });
test('envioDoPedido escolhe pelo order_number na lista e cai no primeiro', () => { /* lista de 2; nenhum bate → primeiro; vazio → null */ });
test('atrasado: previsão atual, senão original; entregue nunca conta', () => {
  // previsao passou e não entregue → true; previsao null e previsao_original passou → true;
  // ambas null → false; entregue depois da original → atrasado false e entregueComAtraso true
});
test('escolherConsultas: novos primeiro, depois não finalizados mais antigos; respeita teto, 45 dias e não encontrado (2 h, 2 dias)', () => {});
```

- [ ] **Step 2: Run** `node --test test/rastreio-regras.test.mjs` → FAIL (módulo não existe)
- [ ] **Step 3: Implement** em `coletores/rastreio-regras.mjs`. `ultimo_evento` = `provider_message` do evento mais recente (ou `shipment_volume_micro_state.description`); `historico` = todos os eventos do(s) volume(s) ordenados do mais novo para o mais antigo, só `{em: event_date_iso, estado: shipment_order_volume_state_localized, mensagem}`; `comprovante` = `url` do primeiro attachment `type === 'POD'` (só a URL); `entregue_em` = `delivered_date_iso`; `previsao` = `estimated_delivery_date_iso`, `previsao_original` = `original_estimated_delivery_date_iso` do volume (ou do pedido); `finalizado` = `agoraIso` quando situação ∈ {entregue, cancelado} (o coletor preserva o valor antigo se já existia).
- [ ] **Step 4: Run** `node --test test/rastreio-regras.test.mjs` → PASS
- [ ] **Step 5: Commit** `feat(rastreio): regras puras do rastreio da Intelipost`

### Task 2: Cliente Intelipost só-GET

**Files:**
- Create: `coletores/intelipost.mjs`
- Test: `test/intelipost.test.mjs`

**Interfaces:**
- Produces: `criarIntelipost({ apiKey, fetch?, esperar? }) -> { consultar(orderId, nf) -> Promise<{ envio: object|null, via: 'pedido'|'nf'|null }>, stats: { consultas, erros429 }, esgotado: boolean }` — o objeto não expõe nenhum método além de `consultar`.

- [ ] **Step 1: Write the failing tests**
  - `apiKey` vazia/com espaço → throw `'INTELIPOST_API_KEY vazia ou inválida'`.
  - todas as chamadas do fetch falso têm `method` ausente ou `'GET'` e header `api-key`; o objeto devolvido tem só `consultar`, `stats`, `esgotado` (`assert.deepEqual(Object.keys(c).sort(), ['consultar','esgotado','stats'])`).
  - pedido achado → `{ via: 'pedido' }` sem chamar `/invoice/`.
  - `status: 'ERROR'` com key `shipmentOrder.find.by.order.number.unknown.order.number` → tenta `/shipment_order/invoice/{nf}`; lista vazia → `{ envio: null, via: null }`; `nf` vazio → não chama invoice.
  - 429 com `ratelimit-reset: 2` → espera 2000 ms (esperar falso) e repete; a 3ª resposta 429 da rodada → `esgotado = true` e `consultar` passa a lançar `Error('limite da Intelipost')` sem chamar o fetch.
  - erro 500 → lança `Error('GET /shipment_order/… -> 500')` e a mensagem nunca contém a chave.
- [ ] **Step 2: Run** `node --test test/intelipost.test.mjs` → FAIL
- [ ] **Step 3: Implement** (orderId e nf passam por `encodeURIComponent`).
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(rastreio): cliente da Intelipost só leitura`

### Task 3: Migração 0009 + coletor + config

**Files:**
- Create: `migrations/0009_rastreio.sql`, `coletores/coletar-rastreio.mjs`
- Modify: `coletores/config.mjs` (bloco opcional `rastreio: { semIntelipost?: string[] }`), `config.exemplo.json`
- Test: `test/coletar-rastreio.test.mjs`, `test/migracoes.test.mjs` (incluir `'rastreio'` em `TABELAS` + índices), `test/config.test.mjs`

**Interfaces:**
- Consumes: Task 1 (`linhaDoEnvio`, `escolherConsultas`, `envioDoPedido`), Task 2 (`criarIntelipost`), `tipoFrete` (`travados-regras.mjs`), `canalDe` (`pedidos-regras.mjs`), `registrarColeta`/`limparErro` (`coletar-pedidos.mjs`), `upsertSql`/`sqlValor`/`criarD1Rest`/`aplicarComRetentativa` (`d1.mjs`), `criarVtex`.
- Produces: `rodarRastreio({ agoraMs, segredos, orcamentoMs = 30000, teto = 300, paralelo = 4 }, { vtex, d1, intelipost, cfg, aplicar, relogio = Date.now, log }) -> Promise<{ acompanhados, consultados, naoEncontrados, erros429, ms }>`; tabela `rastreio` (colunas = `LinhaRastreio`, PK `pedido_id`, índices `rastreio_nf`, `rastreio_numero_mkt`, `rastreio_situacao`).

- [ ] **Step 1: Write the failing tests** (vtex falso no estilo de `test/coletar-travados.test.mjs`, intelipost falso com `consultar`)
  - lista `invoiced` **sem filtro de canal** por dia de criação nos últimos 20 dias; descarta NF com mais de 15 dias, entrega própria e afiliado em `cfg.rastreio.semIntelipost` (ex. `MZN-1-01` com `affiliateId: 'MZN'` não é consultado nem gravado).
  - abre o detalhe da OMS só de pedido que ainda não está em `rastreio` (`numero_mkt` = `marketplaceOrderId`, `nf` = `packageAttachment.packages[0].invoiceNumber`, `nf_emissao` = menor `issuanceDate`, `canal` = `canalDe`).
  - grava linha encontrada; não encontrado vira `encontrado: 0, situacao: 'fora'`; linha já finalizada mantém o `finalizado` antigo.
  - **orçamento:** com `relogio` falso avançando 10 s por consulta, para após 3 consultas (30 s) e grava as 3.
  - **429:** intelipost falso com `esgotado` após a 2ª → grava as consultadas e `registrarColeta` ok=1.
  - limpeza: apaga finalizado há >30 dias, não finalizado com NF >60 dias e não encontrado com NF >15 dias.
  - log final `Rastreio: N acompanhados, X consultados, Y não encontrados, Z 429, T s`; nenhum log/erro contém a chave nem nome/CPF do fixture.
  - erro geral (ex. OMS fora) → `registrarColeta` ok=0 com `limparErro` e relança.
  - `config.test`: `rastreio.semIntelipost` não-lista → erro `'rastreio.semIntelipost: deve ser lista de códigos de afiliado'`.
- [ ] **Step 2: Run** `node --test test/coletar-rastreio.test.mjs test/migracoes.test.mjs test/config.test.mjs` → FAIL
- [ ] **Step 3: Implement** migração, validação de config e o coletor (CLI igual a `coletar-travados.mjs`: `--config`, env `INTELIPOST_API_KEY` + VTEX + CF; `segredos` inclui a chave; arquivo temporário `painel-rastreio-*.sql`). Upsert de todas as linhas tocadas + DELETEs da limpeza numa aplicação só.
- [ ] **Step 4: Run** `npm test` → tudo PASS
- [ ] **Step 5: Commit** `feat(rastreio): coletor do rastreio e tabela rastreio (migração 0009)`

### Task 4: API do rastreio

**Files:**
- Create: `functions/api/pedidos/rastreio.js`
- Modify: `functions/_lib/consultas.js` (`rastreioResumo(db, agoraMs, fusoHoras)`, `rastreioBusca(db, texto)`)
- Test: `test/api-rastreio.test.mjs` (padrão de `test/api-site.test.mjs`)

**Interfaces:**
- Consumes: tabela `rastreio`, `atrasado`/`entregueComAtraso`/`SITUACOES` (Task 1), `dadosAte(db, 'rastreio')`, `exigirAba(context, 'pedidos')`.
- Produces: `GET /api/pedidos/rastreio` → `{ contagem: { aguardando, transito, saiu, atrasado, problema, entregues_hoje }, pedidos: [{ pedido_id, canal, transportadora, nf, situacao, rotulo, ultimo_evento, ultimo_evento_em, previsao, atrasado, entregue_com_atraso, nf_emissao, consultado }], atualizado }`; `GET /api/pedidos/rastreio?q=` → `{ resultados: [ ...mesmos campos + metodo, link, comprovante, entregue_em, historico: [...] ] }` (até 10).
- Lista: exclui `entregue` e `cancelado` exceto entregues hoje; `aguardando` ordenado por `nf_emissao` ASC, resto por `ultimo_evento_em` DESC. `contagem.atrasado` só não entregues.

- [ ] **Step 1: Write the failing tests**: perfil sem aba pedidos → 403; contagens com fixture de 7 linhas (uma de cada situação + uma entregue hoje com atraso: conta em `entregues_hoje`, não em `atrasado`); busca por orderId exato, por prefixo (`1682`… ≥4 caracteres), por `numero_mkt` contendo, por NF com e sem zeros à esquerda (`000403581` e `403581` acham a mesma linha — comparar sem zeros à esquerda); `q='%'`, `q="'"`, `q='12'` → `resultados: []`; resposta nunca tem campos fora da lista.
- [ ] **Step 2: Run** `node --test test/api-rastreio.test.mjs` → FAIL
- [ ] **Step 3: Implement** (SQL com `?` bind; LIKE com `ESCAPE '\'`).
- [ ] **Step 4: Run** `npm test` → PASS
- [ ] **Step 5: Commit** `feat(rastreio): API da sub-aba Rastreio`

### Task 5: Sub-aba Rastreio na tela + versão 0.13.0

**Files:**
- Modify: `public/js/views/pedidos.js` (sub-aba `rastreio` entre Marketplaces e Histórico, `PAINEIS.rastreio`, `itensSubPedidos(contSite, contMkt, contRastreio)`, busca, cartões, lista, resultado, botão copiar), `public/js/app.js` (texto da aba Pedidos menciona rastreio), linha "Azul Cargo: N…" do Site ganha link "ver no Rastreio" (`#pedidos/rastreio` no padrão das sub-abas), `public/css/*` se precisar, `package.json` + `public/js/versao.js` → `0.13.0`, `README.md` (seção do produto: coletor `coletar-rastreio.mjs`, env `INTELIPOST_API_KEY`).
- Test: `test/views-pedidos.test.mjs`, `test/versao.test.mjs` (já compara as duas versões)

**Interfaces:**
- Consumes: Task 4 (JSON da API).
- Produces: funções puras testáveis exportadas: `itensCartoesRastreio(contagem, temColeta)`, `htmlResultadoRastreio(r, fuso)`, `CABECALHO_RASTREIO = ['Pedido', 'Canal', 'Transportadora', 'NF', 'Situação', 'Último evento', 'Previsão']`.

- [ ] **Step 1: Write the failing tests**: `itensSubPedidos` tem `{ id: 'rastreio', rotulo: 'Rastreio', n: atrasado+problema, alerta: n>0 }` na 3ª posição; `itensCartoesRastreio` rótulos `['Aguardando coleta','Em trânsito','Saiu para entrega','Atrasados','Problema na entrega','Entregues hoje']` e `'—'` sem coleta; `htmlResultadoRastreio` escapa texto (`<script>` no `ultimo_evento` sai escapado), mostra "no prazo"/"atrasado"/"entregue com atraso", botão `data-copiar` com o link, sem botão quando `link` nulo, e "Não está na Intelipost" quando `situacao === 'fora'`.
- [ ] **Step 2: Run** `node --test test/views-pedidos.test.mjs test/versao.test.mjs` → FAIL
- [ ] **Step 3: Implement** (copiar com `navigator.clipboard.writeText` e aviso "Link copiado"; filtro de transportadora como o `select` de marketplace; clicar num cartão filtra a lista; "Atualizado às" e, no resultado, "consultado às").
- [ ] **Step 4: Run** `npm test` → PASS; conferir no `npm run dev` com dados semeados (desktop e ~500 px) por headless Chrome.
- [ ] **Step 5: Commit** `feat(rastreio): sub-aba Rastreio na aba Pedidos (v0.13.0)`

### Task 6: Publicação e instância (cada passo com OK explícito do usuário)
- [ ] Push da branch, PR no `vtex-painel`, CI verde, merge pelo usuário, tag `v0.13.0`.
- [ ] Secret `INTELIPOST_API_KEY` em `bisturi-material-hospitalar/Bisturi-automacoes`: `unzip -p Desktop/Intelipost/Intelipost.zip | sed -n 's/^key: *//p' | tr -d '\r\n ' | gh secret set INTELIPOST_API_KEY -R … ` (sem imprimir; com OK).
- [ ] `gh variable set PAINEL_VERSAO --body v0.13.0` + deploy (`painel-deploy.yml`), conferir migração 0009 no D1 remoto (tabela `rastreio`).
- [ ] PR na instância (worktree no scratchpad): passo **"Coletar rastreio"** no fim do `painel-despacho.yml` (`if: ${{ !cancelled() && steps.despacho.conclusion != 'skipped' }}`, env só do passo: `VTEX_CONTA`, `VTEX_APP_KEY/TOKEN`, `CF_*`, `INTELIPOST_API_KEY`), `painel/config.json` com `rastreio.semIntelipost: ["MZN","RDM"]` e `agenda.rastreio` igual a `agenda.travados`, README (seção Prazo de despacho), merge pelo usuário.
- [ ] Rodar o `painel-despacho.yml` à mão e conferir no log: linha `Rastreio: …`, duração do passo ≤ ~35 s, 0 erros de chave, job ≤ 2 min; abrir a sub-aba e buscar `PVL-1682190785653-01` (Azul) e a NF `403581`.
- [ ] Atualizar memória (`project_painel_intelipost`, `reference_automacoes`), apagar worktree/branches.
