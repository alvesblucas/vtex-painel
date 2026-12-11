# Rastreio da Magalu (agência + coleta) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** os pedidos MGZ faturados ganham linha na tabela `rastreio` (`fonte = 'magalu'`, com `na_agencia_em`), e a
aba Marketplaces mostra as duas etapas: Bisturi → agência (aviso 13h, alerta 14h) e agência → Magalu (Coletado /
Não coletado).

**Architecture:** no molde da Raia/Amazon: regras puras (`magalu-regras.mjs`), cliente HTTP com token que gira
(`magalu.mjs`, refresh guardado no D1 em `credenciais`) e coletor (`coletar-magalu.mjs`) que lista as entregas, lê o
histórico das abertas e grava. A regra de situação dos faturados (`despacho-regras.mjs`) ganha um ramo para linhas
`fonte = 'magalu'`; a rota `/api/pedidos/despacho` e a tela passam a conhecer as situações novas. Migração 0012.

**Tech Stack:** Node ≥ 22.5 ESM, `node --test`, D1 (`criarD1Falso` nos testes), `fetch` nativo, Cloudflare Pages
Functions.

**Spec:** `docs/superpowers/specs/2026-12-11-rastreio-magalu-design.md`

## Global Constraints
- Na API Magalu só GET. Único POST: `https://id.magalu.com/oauth/token` (form-urlencoded, `grant_type=refresh_token`,
  `client_id`, `client_secret`, `refresh_token`) → `{access_token, expires_in: 7200, refresh_token, ...}`. **O
  refresh_token devolvido substitui o anterior, que deixa de valer.**
- Base `https://api.magalu.com`, header `Authorization: Bearer <access>`, `Accept: application/json`. Lista
  `GET /seller/v1/deliveries?_limit=50&_offset=N` → `{meta:{page:{limit,offset,count,max_limit}, links:{next,self}},
  results:[]}`; histórico `GET /seller/v1/deliveries/{id}/histories` → `{meta, results:[{description, created_at}]}`.
- Nunca ler/gravar `customer`, `shipping.recipient`, `shipping.drop_details`, endereços, documentos, nomes, itens.
- Credenciais (client id/secret, refresh, access) nunca em log, erro, URL de erro, retorno de rota ou SQL em texto
  (refresh vai ao D1 **por parâmetro** de `d1.consulta(sql, params)`). Erros passam por `limparErro(e, segredos)`.
- Tabela `credenciais` só é lida/escrita pelo coletor. Nenhum arquivo em `functions/` a referencia.
- Timeout 10 s por chamada; 3 tentativas para 429 (respeitando `Retry-After`), 5xx, timeout, erro de rede; orçamento
  60 s por rodada.
- `pedido_id` do painel = `MGZ-` + `order.code` (sufixo `-01`/`-02` aceito, como na Raia; conferido na Task 5).
- Horários: fuso da loja (`fusoHoras`, padrão −3). Aviso da agência = alvo − 60 min (`AVISO_AGENCIA_MIN = 60`).
- Rótulos (cópia exata): `levar_agencia` "Levar à agência"; `levar_agencia_hoje` "Levar à agência até 14h";
  `nao_entregue_agencia` "Não entregue na agência"; `na_agencia` "Na agência"; `magalu_sem_dado` "Sem dado da
  Magalu"; erro de acesso "Magalu desconectada: a responsável legal precisa autorizar de novo (ver README)".
- Commits com o autor `alvesblucas`, sem `Co-Authored-By` e sem nenhuma menção a IA. Versão 0.17.0.

## Review Focus
1. Renovou o token mas não conseguiu gravar o refresh novo no D1 → erro explícito ("pode ser preciso autorizar de
   novo"), nunca silêncio, e nenhuma chamada à API depois (Task 2).
2. Coletor parado (falhou, fim de semana, sem expediente) → MGZ nunca vira "Não coletado"/"Não entregue" com dado
   velho; vira "Sem dado da Magalu". Fora do expediente o dado da última rodada continua valendo (Task 4).
3. Pedido com duas entregas (`LU-…-1` e `LU-…-2`), uma na agência e outra não → o pedido não está "Na agência"
   (Task 1).
4. Evento com texto desconhecido → não quebra, vai ao histórico com o texto original e é contado no log (Tasks 1 e 3).
5. Faturado na sexta depois das 14h / pacote na agência na sexta 15h → alvo e janela caem na segunda (dia útil),
   não no sábado (Task 4).

---

### Task 1: Migração 0012 e regras puras da Magalu

**Files:**
- Create: `migrations/0012_rastreio_magalu.sql`
- Create: `coletores/magalu-regras.mjs`
- Create: `test/fixtures/magalu-entregas.json` (sintético, formato real de 11/12, sem PII)
- Modify: `test/migracoes.test.mjs` (a 0012 aplica e cria `rastreio.na_agencia_em` e `credenciais`)
- Test: `test/magalu-regras.test.mjs`

**Interfaces:**
- Consumes: `ORDEM`, `SITUACOES`, `linhaCompleta` de `coletores/rastreio-regras.mjs`.
- Produces:
  - `ROTULOS: Record<estado,string>` para `faturado`, `etiqueta`, `na_agencia`, `coletado`, `transito`, `saiu`,
    `entregue`, `problema`, `cancelado`;
  - `estadoDoEvento(description) -> estado | 'ignorado' | null` (null = sem regra; normaliza: sem acento, minúsculo, "contém");
  - `estadoDaEntrega(entrega, eventos) -> {estado, situacao, na_agencia_em, coletado_em, entregue_em, semRegra: string[]}`;
  - `nfDaChave(chave) -> string | null` (posições 26–34 da chave de 44 dígitos, sem zeros à esquerda);
  - `linhaDaMagalu(entregas, eventosPorId, base, anterior, agoraIso) -> linha` com
    `entregas` = todas as entregas do mesmo `order.code`, `base = {pedido_id, canal, faturado}`,
    `anterior = {previsao_original, finalizado, coletado_em, na_agencia_em, historico} | null`; a linha tem as
    colunas de `linhaCompleta` + `na_agencia_em`, `fonte: 'magalu'`.

**Migração (texto exato do comentário + DDL):**
```sql
-- Rastreio da Magalu (painel v0.17.0): quando a agência Magalu recebeu o pacote (a Bisturi leva até as 14h).
ALTER TABLE rastreio ADD COLUMN na_agencia_em TEXT;
-- Credencial que gira (refresh token da Magalu). SÓ o coletor lê e grava; nenhuma rota do painel pode ler esta tabela.
CREATE TABLE credenciais (nome TEXT PRIMARY KEY, valor TEXT NOT NULL, atualizado TEXT NOT NULL);
```

**Fixture:** `{ "entregas": [...], "historicos": { "<id>": [...] } }`, 5 entregas, `status`/datas como no teste
real (sem `customer`, `recipient`, `drop_details`, `items`):
1. `d1` `LU-1000000000000001-1`, `order.code` `1000000000000001`, `shipped`, `shipped_at` `2026-12-11T13:10:27Z`,
   `invoices[0].key` `33261232561144000456550500004043541681751710`, `tracking_url`
   `https://rastreio.magalog.com.br/?code_id=MLG000000000001`, `shipping.deadline.limit_date` `2026-12-17`,
   `shipping.provider.extras.shipping_type` `Agência Magalu`, `shipping.logistic_network.description` `Malha direta`;
   histórico = os 7 eventos reais de 11/12 (Pagamento Aprovado … "Seu produto já esta com a transportadora…",
   coleta `2026-12-11T17:11:49Z`, recebido em loja `2026-12-11T13:10:27Z`).
2. `d2` `LU-1000000000000002-1`, `invoiced`, histórico até "emissão da etiqueta".
3. `d3` `LU-1000000000000003-1`, `shipped`, histórico até "Pedido Recebido em Loja" (`2026-12-11T15:23:44Z`).
4. `d4a` `LU-1000000000000004-1` (como `d3`) e `d4b` `LU-1000000000000004-2` (como `d2`) — mesmo pedido.
5. `d5` `LU-1000000000000005-1`, `cancelled`, histórico "Pagamento Aprovado".
Mais 1 histórico avulso para `d1x` com evento `"Objeto em rota misteriosa"` (sem regra).

- [ ] **Step 1: Testes que falham** (`test/magalu-regras.test.mjs`)
  - `estadoDoEvento('Pedido Recebido em Loja') === 'na_agencia'`; `'Pedido na loja pronto para coleta do transportador'`
    → `'na_agencia'`; `'O seu produto já foi coletado na loja parceira!'` → `'coletado'`;
    `'Seu produto já esta com a transportadora responsável pela entrega : )'` → `'transito'`;
    `'Saiu para entrega'` → `'saiu'`; `'Pedido entregue'` → `'entregue'`; `'Produto extraviado'` → `'problema'`;
    `'Foi realizada a emissão da etiqueta…'` → `'etiqueta'`; `'Nota fiscal emitida'` → `'faturado'`;
    `'Pagamento Aprovado'` → `'ignorado'` (evento conhecido que não muda estado, não entra em `semRegra`);
    `'Objeto em rota misteriosa'` → `null` e aparece em `semRegra`.
  - `estadoDaEntrega(d1)` → `{estado:'transito', situacao:'transito', na_agencia_em:'2026-12-11T13:10:27Z',
    coletado_em:'2026-12-11T17:11:49Z'}`; `d3` → `estado:'na_agencia'`, `situacao:'aguardando'`,
    `na_agencia_em:'2026-12-11T15:23:44Z'`, `coletado_em:null`; `d2` → `estado:'etiqueta'`, `situacao:'aguardando'`;
    `d5` → `cancelado`; status `frozen` → `problema`; `delivered` com `delivered_at` → `entregue`, `entregue_em`.
  - Fallback: entrega `shipped` com `shipped_at` e sem evento de agência → `na_agencia_em = shipped_at`.
  - `nfDaChave('33261232561144000456550500004043541681751710') === '404354'`; chave inválida → `null`.
  - `linhaDaMagalu([d4a, d4b], …)` → `situacao:'aguardando'`, `na_agencia_em: null` (só vale quando todas chegaram),
    `numero_mkt:'LU-1000000000000004-1'` (o menor `code` em ordem alfabética).
  - `linhaDaMagalu([d1], …)`: `transportadora:'Magalu Entregas'`, `metodo:'Agência Magalu · Malha direta'`,
    `nf:'404354'`, `link` = `tracking_url`, `previsao` = fim do dia local de `2026-12-17` (`2026-12-18T02:59:59.000Z`
    com fuso −3), `fonte:'magalu'`, `historico` com no máximo 20 itens `{em, estado, mensagem}` do mais novo para o
    mais velho; nenhuma chave da linha contém `customer|recipient|address|document|name`.
  - `anterior.coletado_em` presente e agora `problema` → mantém `coletado_em`; `anterior.finalizado` mantido;
    `finalizado = agoraIso` só se entregue/cancelado.
  - `test/migracoes.test.mjs`: depois de todas as migrações, `PRAGMA table_info(rastreio)` tem `na_agencia_em` e
    `credenciais` existe com `nome, valor, atualizado`.
- [ ] **Step 2:** `node --test test/magalu-regras.test.mjs test/migracoes.test.mjs` → FAIL (módulo inexistente).
- [ ] **Step 3:** criar a migração e `magalu-regras.mjs` com as assinaturas acima. Regras de texto (normalizado):
  `recebido em loja` | `pronto para coleta do transportador` → na_agencia; `coletado na loja parceira` → coletado;
  `com a transportadora` → transito; `saiu para entrega` → saiu; `entregue` (sem "nao") → entregue; `devolv`,
  `extravi`, `avaria`, `recusad`, `ausente`, `nao foi possivel` → problema; `etiqueta` → etiqueta;
  `nota fiscal` → faturado; `pagamento` → ignorado. Estado da entrega = o mais avançado visto
  (`faturado < etiqueta < na_agencia < coletado < transito < saiu < entregue`), com `problema` mandando se vier
  depois do último avanço; `status` `cancelled`/`frozen`/`delivered` mandam sobre os eventos. `coletado` vira
  situação `transito`. Pedido com várias entregas: situação pela `ORDEM` (problema, depois a menos avançada);
  `na_agencia_em`/`coletado_em` = o maior entre as entregas, só se todas tiverem.
- [ ] **Step 4:** mesmos testes → PASS; `npm test` inteiro verde.
- [ ] **Step 5:** commit `feat(magalu): migração 0012 e regras do rastreio da Magalu`.

### Task 2: Cliente da Magalu com token que gira

**Files:**
- Create: `coletores/magalu.mjs`
- Test: `test/magalu.test.mjs`

**Interfaces:**
- Produces: `criarMagalu({ clientId, clientSecret, lerRefresh, gravarRefresh, base = 'https://api.magalu.com',
  fetch, esperar, relogio }) -> { entrar(): Promise<void>, entregas({desdeIso, prazoMs}): Promise<entrega[]>,
  historico(id): Promise<{description, created_at}[]> }`.
  - `lerRefresh(): Promise<string|null>`, `gravarRefresh(valor: string): Promise<void>` (injetados; o coletor liga
    no D1).
  - `entregas` para quando a página vier vazia, quando `meta.links.next` faltar, ou quando **todas** as entregas da
    página tiverem `purchased_at < desdeIso` (a ordem real é conferida na Task 5; se a API aceitar filtro de data,
    a Task 5 troca a parada pelo filtro). Orçamento esgotado → lança erro com `esgotado = true` e `parcial = [...]`.
  - Erros: `e.desconectada = true` quando a renovação devolve 400/401 `invalid_grant` ou não há refresh guardado.

- [ ] **Step 1: Testes que falham** (fetch falso registrando chamadas):
  - `entrar()` faz exatamente 1 POST ao token com o refresh lido, e chama `gravarRefresh` com o refresh **novo**
    **antes** de qualquer GET (ordem das chamadas registrada).
  - `gravarRefresh` falha → `entrar()` rejeita com mensagem contendo "pode ser preciso autorizar de novo" e nenhum
    GET acontece.
  - token `400 {"error":"invalid_grant"}` → rejeita com `desconectada === true` e a mensagem exata
    "Magalu desconectada: a responsável legal precisa autorizar de novo (ver README)"; `lerRefresh` → `null` idem.
  - nenhuma mensagem de erro contém o client secret, o refresh antigo/novo ou o access token (teste com valores
    marcados `SEGREDO-…` e corpo de erro do token ecoando-os).
  - GETs levam `Authorization: Bearer <access>`; nenhum GET para outro host; 429 com `Retry-After: 1` → espera e
    tenta de novo (3 no total); 500 duas vezes e 200 → ok; timeout → tenta de novo.
  - `entregas` segue `_offset` 0, 50, 100 e para pela regra de `purchased_at`; orçamento 0 depois da 1ª página →
    `esgotado` com `parcial` da 1ª página.
  - `historico('x')` chama `/seller/v1/deliveries/x/histories` e devolve `results`.
- [ ] **Step 2:** `node --test test/magalu.test.mjs` → FAIL.
- [ ] **Step 3:** implementar no molde de `coletores/amazon.mjs` (timeout por `AbortSignal.timeout(10_000)`,
  tentativas, mensagens limpas).
- [ ] **Step 4:** PASS; `npm test` verde.
- [ ] **Step 5:** commit `feat(magalu): cliente da API com renovação do token guardada no D1`.

### Task 3: Config `rastreio.magalu` e coletor `coletar-magalu.mjs`

**Files:**
- Modify: `coletores/config.mjs` (validação ao lado de `rastreio.raia`/`amazon`)
- Create: `coletores/coletar-magalu.mjs`
- Test: `test/config.test.mjs`, `test/coletar-magalu.test.mjs` (molde de `test/coletar-amazon.test.mjs`)

**Interfaces:**
- Consumes: Task 1 (`linhaDaMagalu`, `estadoDaEntrega`), Task 2 (`criarMagalu`), `registrarColeta`, `limparErro`
  (`coletar-pedidos.mjs`), `upsertSql`, `sqlValor`, `criarD1Rest` (`d1.mjs`).
- Produces: `rodarMagalu({ agoraMs, segredos, orcamentoMs = 60_000 }, { d1, magalu, cfg, aplicar, relogio, log })
  -> {entregas, ligadas, historicos, gravados, semLigacao, semRegra, ms, incompleto} | null`; CLI
  `node coletores/coletar-magalu.mjs --config <caminho>` com env `MAGALU_CLIENT_ID`, `MAGALU_CLIENT_SECRET`,
  `CF_ACCOUNT_ID`, `CF_D1_ID`, `CF_API_TOKEN`; `lerRefresh`/`gravarRefresh` = `SELECT valor FROM credenciais WHERE
  nome = 'magalu_refresh'` / `INSERT … ON CONFLICT(nome) DO UPDATE` **com params**.

- [ ] **Step 1: Testes que falham**
  - config: `rastreio.magalu = {prefixo:'MGZ'}` válido; `prefixo` ausente ou não-string → erro
    `rastreio.magalu: …`.
  - sem `cfg.rastreio.magalu` → log "Magalu desligada (sem rastreio.magalu na config)." e retorna `null`.
  - D1 falso com `despacho_historico` para `MGZ-1000000000000001`, `…003`, `…004` e `…005`, e `rastreio` com linha
    `fonte='intelipost', encontrado=0` para `MGZ-1000000000000003` → depois da rodada: linhas `fonte='magalu'` para
    001, 003 (sobrescreveu a Intelipost sem dado), 004, 005; `na_agencia_em` de 003 = `2026-12-11T15:23:44Z`;
    `coletado_em` de 001 = `2026-12-11T17:11:49Z`; 002 conta em `semLigacao`.
  - linha de outra fonte com `encontrado = 1` (ex.: `fonte='raia'`) não é sobrescrita e conta em `semLigacao`.
  - histórico **não** é pedido para linha anterior já finalizada; teto 60 respeitado; prioridade: prazo ≤ hoje sem
    `coletado_em`, depois novas, depois o resto.
  - evento sem regra → log `Magalu: eventos sem regra: "Objeto em rota misteriosa"` (só o texto).
  - `registrarColeta` com `fonte:'magalu', ok:1`; log
    `Magalu: N entregas, N ligadas, N históricos, N gravados, N sem ligação, X s`.
  - falha `desconectada` → `registrarColeta(ok:0, erro)` com a mensagem de desconectada e a rodada rejeita.
  - limpeza: `DELETE` só de `fonte = 'magalu'` (finalizadas > 30 dias, abertas > 60 dias).
  - SQL aplicado não contém o refresh nem `customer`/`recipient`.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** implementar no molde de `coletar-raia.mjs`/`coletar-amazon.mjs`; lista com `desdeIso` = agora −
  20 dias; agrupar por `order.code`; ligação `MGZ-<order.code>` (tirando `-\d{1,2}$` do `pedido_id` do despacho),
  exatamente 1; linha gravada = `linhaDaMagalu` + upsert por `pedido_id`.
- [ ] **Step 4:** PASS; `npm test` verde.
- [ ] **Step 5:** commit `feat(magalu): coletor do rastreio da Magalu`.

### Task 4: Regras do despacho, rota e tela

**Files:**
- Modify: `coletores/despacho-regras.mjs` (`coletaDoFaturado` + funções novas)
- Modify: `functions/_lib/consultas.js` (`despachoFaturadosRecentes` traz `r.fonte`, `r.na_agencia_em`)
- Modify: `functions/api/pedidos/despacho.js` (frescor da Magalu, ordem, contagem)
- Modify: `public/js/views/pedidos.js` (rótulos, pílulas, conjuntos, contagem, cartão, número da sub-aba, coluna Status)
- Test: `test/despacho-regras.test.mjs`, `test/api-despacho.test.mjs`, `test/views-pedidos.test.mjs`

**Interfaces:**
- Consumes: `ehDiaUtil`, `proximoDiaUtil` (mesmo arquivo), `dentroDoExpediente` (`public/js/expediente.js`),
  `lerAgenda`, `coletas` (`functions/_lib/consultas.js`).
- Produces:
  - `AVISO_AGENCIA_MIN = 60`, `HORA_AGENCIA = '14:00'`;
  - `alvoDaAgencia(prazoIso, faturadoIso, fusoHoras, feriados = new Set()) -> iso` (prazo; se faturado > prazo,
    próximo dia útil depois do faturamento às 14:00 local);
  - `fimDaJanelaRetirada(naAgenciaIso, fusoHoras, feriados = new Set()) -> iso` (até 14:00 de dia útil → fim desse
    dia local; senão fim do próximo dia útil);
  - `magaluFresca(ultimoOkIso, agoraMs, expediente, fusoHoras) -> boolean` (minutos **de expediente** entre
    `ultimoOk` e agora ≤ 120; sem expediente válido, 120 min corridos; amostrar de 5 em 5 min basta);
  - `coletaDoFaturado(p, agoraMs, fusoHoras, { magaluFresca = false } = {})` — `p` agora pode ter `fonte` e
    `na_agencia_em`; o ramo novo só vale com `p.fonte === 'magalu'`.
  - A Function não tem feriados: usa `new Set()` (feriado conta como dia útil, como em `rastreio.js`).

- [ ] **Step 1: Testes que falham** (`despacho-regras.test.mjs`, prazo `2026-12-11T17:00:00Z` = sex 11/12 14:00,
  fuso −3, `magaluFresca: true` salvo dito):
  - sem `na_agencia_em`: 12:59 → `levar_agencia`; 13:00 → `levar_agencia_hoje`; 13:59 → `levar_agencia_hoje`;
    14:00 → `nao_entregue_agencia`; seg 15/12 10:00 → `nao_entregue_agencia` (todos `visivel: true`).
  - faturado sex 11/12 15:00 (depois do prazo) → alvo seg 15/12 14:00: sex 16:00 → `levar_agencia`; seg 13:00 →
    `levar_agencia_hoje`; seg 14:00 → `nao_entregue_agencia`.
  - `na_agencia_em` sex 11/12 10:10 → sex 23:59 `na_agencia`; sáb 12/12 00:00 → `nao_coletado`.
  - `na_agencia_em` sex 11/12 15:00 → seg 15/12 23:59 `na_agencia`; ter 16/12 00:00 → `nao_coletado`.
  - `coletado_em` presente → `coletado` (visibilidade de hoje); `ras_situacao` `cancelado` → comportamento antigo.
  - `magaluFresca: false` → onde daria `levar_agencia_hoje`/`nao_entregue_agencia`/`nao_coletado`, dá
    `magalu_sem_dado` (`visivel: true`); `levar_agencia`/`na_agencia`/`coletado` continuam.
  - linha `fonte: 'intelipost'` → exatamente o comportamento de hoje (testes existentes intactos).
  - `magaluFresca`: expediente seg–sex 08:00–18:00; último ok sex 18:07, agora seg 08:30 → `true`; agora seg 10:30
    → `false`; último ok qui 10:00, agora sex 10:00 → `false`.
  - `api-despacho.test.mjs`: com D1 falso (coleta `magalu` ok recente) a rota devolve as situações novas, ordem
    `nao_entregue_agencia`, `nao_coletado`, `levar_agencia_hoje`, depois os outros; `contagem.nao_entregue_agencia`;
    a resposta não tem campo `fonte`/`na_agencia_em` cru além do necessário para a tela (`na_agencia_em` pode ir).
  - `views-pedidos.test.mjs`: `ROTULO_SITUACAO` com os 5 rótulos exatos; `contarSituacoes` conta as novas em
    `faturado` e `nao_entregue_agencia`; número da sub-aba soma `nao_entregue_agencia` + `levar_agencia_hoje`;
    cartão "Não entregue na agência" só com valor > 0; coluna Status de `na_agencia` = "Na agência dd/mm hh:mm".
  - grep-teste: nenhum arquivo em `functions/` contém `credenciais`.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** implementar. Pílulas: `levar_agencia` ok, `levar_agencia_hoje` aviso, `nao_entregue_agencia`
  erro, `na_agencia` ok, `magalu_sem_dado` neutra. `despacho.js` calcula `magaluFresca` uma vez por requisição com a
  coleta `magalu` (`ultimoOk`) e `lerAgenda(env).magalu?.expediente`.
- [ ] **Step 4:** PASS; `npm test` verde; conferência visual local (`npm run dev` com D1 local e 1 linha de cada
  situação) — print das linhas MGZ.
- [ ] **Step 5:** commit `feat(magalu): agência e coleta da Magalu na aba Marketplaces`.

### Task 5: README, versão 0.17.0 e conferência real (só leitura)

**Files:**
- Modify: `README.md` (seção "Rastreio da Magalu" depois de "Rastreio da Amazon": como funciona, situações,
  secrets, tabela `credenciais`, **não rodar o coletor à mão com o job ligado**, como autorizar de novo:
  `Documents/Bisturi/magalu-idm/autorizar.mjs`, Chrome anônimo, responsável legal escolhe a loja, carregar o refresh
  no D1 com SQL temporário por parâmetro)
- Modify: `package.json`, `package-lock.json`, `public/js/versao.js` → `0.17.0`

- [ ] **Step 1:** conferir no D1 remoto (só SELECT, config temporária no scratchpad como na Raia) o formato de
  `pedido_id` MGZ em `despacho_historico` e anotar no README; ajustar a ligação se não for `MGZ-<order.code>`.
- [ ] **Step 2:** script descartável no scratchpad usando `criarMagalu` com `lerRefresh`/`gravarRefresh` **no
  arquivo** `Documents/Bisturi/magalu-idm/tokens.json` (o refresh gira: sempre regravar o arquivo): 1 página de
  entregas + históricos de 3 entregas, imprimindo só `code`, `status`, datas e `description`. Conferir: ordem da
  lista por `purchased_at` (e se a API aceita filtro de data — testar `purchased_at.gte`/`_order_by` só com GET; se
  aceitar, usar na Task 2); e que `rodarMagalu` com D1 falso e essas respostas gera as linhas esperadas.
- [ ] **Step 3:** `npm test` verde; commit `docs(magalu): README do rastreio da Magalu; v0.17.0`.

### Task 6: Operação (cada passo com OK explícito do usuário)
1. Push, PR `feat/rastreio-magalu` no `vtex-painel`, revisão final, merge, tag `v0.17.0`, `PAINEL_VERSAO=v0.17.0`
   no `bisturi-automacoes`, deploy (`painel-deploy.yml`), conferir migração 0012 no D1 remoto.
2. Secrets `MAGALU_CLIENT_ID` e `MAGALU_CLIENT_SECRET` (de `client.txt`, por stdin, sem imprimir).
3. Carga do refresh: SQL temporário com o valor atual de `tokens.json` via `criarD1Rest(...).consulta(sql, [valor])`
   (nunca em texto/log); depois renomear `tokens.json` → `tokens-NAO-USAR.json`.
4. PR da instância (`bisturi-automacoes`): `rastreio.magalu {prefixo "MGZ"}`, `MGZ` em `rastreio.semIntelipost`,
   `agenda.magalu {horasMax 2, expediente igual ao do despacho}`, passo "Coletar rastreio da Magalu" no
   `painel-despacho.yml` depois do da Amazon (mesmo `if`, `timeout-minutes: 3`, env com os 2 secrets + CF_*), cron
   extra diário `7 12 * * *` que roda **só** o passo da Magalu (condição pelo `github.event.schedule`), README.
   O merge dispara o deploy que atualiza `AGENDA_JSON`.
5. Rodada manual; conferir o log `Magalu: …` e, no painel, MGZ dos dias 10–11/12 como "Coletado" e um recente em
   "Levar à agência"/"Na agência".
6. Primeira semana: olhar `eventos sem regra` nos logs e se alguma renovação falhou; ajustar em PR pequeno.
