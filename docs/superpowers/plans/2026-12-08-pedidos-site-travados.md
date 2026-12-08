# Pedidos do site no painel (travados, sem rastreio, duplicados) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A aba Pedidos mostra os pedidos do site travados, sem rastreio e duplicados, com botão "Conferido" e um número no menu, coletados no mesmo job do despacho, sem e-mail.

**Architecture:** As regras de `bisturi-automacoes/scripts/pedidos-regras.mjs` são portadas sem mudança para `coletores/travados-regras.mjs`. Um coletor novo (`coletores/coletar-travados.mjs`, mesmo esqueleto do `coletar-despacho.mjs`) substitui a lista em `site_casos` a cada coleta. Pages Functions servem a lista, a contagem e o "Conferido" (`site_conferidos`, nunca apagada pela coleta). A view `pedidos.js` ganha a parte "Pedidos do site" e o `app.js`, o selo no menu.

**Tech Stack:** Node 22 ESM, `node:test`, Cloudflare Pages Functions + D1 (testes com `test/d1-falso.mjs`), GitHub Actions na instância `bisturi-automacoes`.

**Spec:** `docs/superpowers/specs/2026-12-08-pedidos-site-travados-design.md`

## Global Constraints
- Regras de 29/10 sem mudança: 1h útil em `payment-approved`/`ready-for-handling`/`waiting-for-sellers-confirmation`; 6h úteis em `handling`; 3h úteis após a NF (só transportadora); duplicado = mesmo cliente + mesmos itens < 24h; expediente seg–sex 8h–18h, sáb 9h–13h (Brasília), feriados BrasilAPI (se cair, dia útil).
- Janelas: em aberto criados nos últimos 30 dias; faturados últimos 10 dias; duplicados últimas 48h.
- Pedido do site = `salesChannelId` igual a `cfg.canalSite`.
- **Nenhum dado pessoal no D1 nem no log** (CPF, e-mail, nome): só número do pedido, etapa, horas, nome do frete.
- Sem e-mail, sem issue, sem `novos=` no GITHUB_OUTPUT para os casos do site.
- Chave do Conferido: travado/sem rastreio = `<pedido_id>:<etapa>`; duplicado = `dup:<ids em ordem de criação unidos por +>`.
- Versão do produto **0.11.0** (package.json, package-lock.json 2x, public/js/versao.js).
- Commits só com o autor configurado (alvesblucas), sem co-autor.

## Review Focus
- Detalhe de um pedido falha numa coleta → o caso que ele tinha na coleta anterior continua em `site_casos` (Task 2).
- Pedido que muda de etapa depois de conferido → chave nova, volta a contar (Task 3).
- POST do Conferido sem a aba `pedidos`, com chave fora do formato ou sem `Origin` → 403/400, nada gravado (Task 3).
- Grupo de 3 duplicados → um item com os 3 links, conta 1 no número; conferir o grupo esconde os 3 (Tasks 3 e 4).
- Contagem falha ou usuário sem a aba → menu sem selo e sem erro na tela (Task 4).

---

### Task 1: Regras portadas

**Files:**
- Create: `coletores/travados-regras.mjs`
- Test: `test/travados-regras.test.mjs`

(Atenção: `coletores/pedidos-regras.mjs` já existe e é outra coisa — vendas. Não mexer.)

**Interfaces:**
- Produces: `EXPEDIENTE`, `horasUteis(inicioMs, fimMs, feriados:Set) -> number`, `cliente(pedido) -> string|null`, `assinaturaItens(pedido) -> string`, `duplicados(pedidos) -> string[][]`, `LIMITES`, `ETAPAS` (exportado, rótulos em PT), `travado(pedido, agoraMs, feriados) -> {orderId, etapa, horas}|null`, `tipoFrete(pedido) -> 'propria'|'azul'|'transportadora'`, `temRastreio(pedido) -> bool`, `emissaoNF(pedido) -> number`, `semRastreio(pedido, agoraMs, feriados) -> {orderId, etapa:'invoiced', horas, frete}|null`, `chaveCaso({tipo, pedido_id, etapa, grupo}) -> string`.

- [ ] **Step 1:** Copiar os 14 testes de `git -C ../bisturi-automacoes show origin/main:scripts/pedidos-regras.test.mjs` para `test/travados-regras.test.mjs`, trocando o import para `../coletores/travados-regras.mjs` (estilo do repo: ponto e vírgula, aspas simples). Acrescentar:
```js
test('chaveCaso: etapa no travado, grupo no duplicado', () => {
  assert.equal(chaveCaso({ tipo: 'travado', pedido_id: '1-01', etapa: 'handling' }), '1-01:handling');
  assert.equal(chaveCaso({ tipo: 'sem_rastreio', pedido_id: '2-01', etapa: 'invoiced' }), '2-01:invoiced');
  assert.equal(chaveCaso({ tipo: 'duplicado', pedido_id: '3-01', grupo: '3-01+4-01' }), 'dup:3-01+4-01');
});
```
- [ ] **Step 2:** `node --test test/travados-regras.test.mjs` → FAIL (módulo não existe).
- [ ] **Step 3:** Criar `coletores/travados-regras.mjs` copiando `pedidos-regras.mjs` da instância **sem** `novosCasos` e `renderizar` (aviso por issue não existe mais), exportando `ETAPAS`, e acrescentando `chaveCaso`. Comentário de cabeçalho dizendo de onde veio e a data das regras (29/10/2026).
- [ ] **Step 4:** `npm test` → tudo verde.
- [ ] **Step 5:** Commit `feat(travados): regras dos pedidos do site portadas da automação`.

### Task 2: Migração 0007 e coletor

**Files:**
- Create: `migrations/0007_site_travados.sql`, `coletores/coletar-travados.mjs`
- Test: `test/coletar-travados.test.mjs`; ajustar `test/migracoes.test.mjs` se ele contar tabelas/arquivos.

**Interfaces:**
- Consumes: Task 1; de `coletar-despacho.mjs`: `criarFeriados(cfg)` (exportado; para o site usar sempre BrasilAPI — passar `{ ...cfg, despacho: { feriados: 'brasilapi' } }` ou extrair; decisão do implementador), `lerArgs` como modelo; `criarVtex`, `criarD1Rest`, `aplicarComRetentativa`, `upsertSql`, `registrarColeta`, `limparErro`.
- Produces: tabelas
  - `site_casos (pedido_id TEXT, tipo TEXT, etapa TEXT NOT NULL DEFAULT '', horas REAL, desde TEXT, frete TEXT, grupo TEXT, minutos INTEGER, atualizado TEXT NOT NULL, PRIMARY KEY (pedido_id, tipo))`
  - `site_resolvidos (pedido_id TEXT PRIMARY KEY, faturado TEXT NOT NULL)`
  - `site_resumo (chave TEXT PRIMARY KEY, valor INTEGER NOT NULL)` — `azul` = faturados Azul sem rastreio
  - `site_conferidos (chave TEXT PRIMARY KEY, quem TEXT NOT NULL, quando TEXT NOT NULL)`
- Produces: `rodarTravados({ agoraMs, segredos }, { vtex, d1, cfg, aplicar, feriados, log }) -> { casos: number, azul: number }`; CLI `node coletores/coletar-travados.mjs --config <caminho>`; coleta registrada com fonte `travados`.

Comportamento (portado de `scripts/pedidos-travados.mjs`, sem estado em arquivo):
1. Em aberto por etapa (`payment-approved`, `ready-for-handling`, `waiting-for-sellers-confirmation`, `handling`), criados nos últimos 30 dias, `salesChannelId = cfg.canalSite`, um dia por consulta, até 30 páginas → abrir detalhe (5 em paralelo) → `travado()`.
2. Faturados (últimos 10 dias): abrir só quem não está em `site_resolvidos`; `propria` ou com rastreio → entra em `site_resolvidos`; `azul` → conta; senão `semRastreio()`.
3. Duplicados (últimas 48h, não cancelados): abrir só candidatos com outro pedido do mesmo `clientName` em < 24h; `duplicados()` sobre os detalhados com `cliente()`; cada pedido do grupo vira linha `tipo='duplicado'` com o mesmo `grupo` e `minutos`.
4. Detalhe que falhou: pular, logar só o número; o `pedido_id` vai para uma lista `falharam`. Se falhas > metade das tentativas → erro (coleta `ok=0`).
5. Gravar numa aplicação só: `DELETE FROM site_casos WHERE pedido_id NOT IN (<falharam>)` (sem falhas: `DELETE FROM site_casos`), upsert dos casos, upsert dos resolvidos novos, `DELETE FROM site_resolvidos WHERE faturado < <agora-10d>`, upsert `site_resumo` `azul`, `DELETE FROM site_conferidos WHERE quando < <agora-30d>`.
6. `registrarColeta(d1, { fonte: 'travados', ... registros: casos })`; log final `Pedidos do site: N travados, N sem rastreio, N duplicados, N Azul`.

- [ ] **Step 1:** Testes em `test/coletar-travados.test.mjs`, com `vtexFalso` no modelo de `test/coletar-despacho.test.mjs` (pedidos com `clientProfileData` sensível e `SEGREDOS`), `AGORA` numa segunda 12:00 local:
  - `travado em pronto p/ manuseio há 2h úteis vira caso; em manuseio há 2h não`
  - `faturado por transportadora sem rastreio há 4h úteis vira sem_rastreio com o frete; Bisturi Express e retirada vão para site_resolvidos; Azul só soma em site_resumo.azul`
  - `faturado já em site_resolvidos não é aberto de novo` (conferir `vtex.chamadas`)
  - `dois pedidos do mesmo CPF com os mesmos itens em 3h viram 2 linhas duplicado com o mesmo grupo e minutos=180`
  - `pedido de outro canal não entra` (salesChannel '2')
  - `detalhe que falha mantém o caso da coleta anterior; os demais são substituídos`
  - `mais da metade dos detalhes falhando registra coleta ok=0 e lança`
  - `nada pessoal no banco nem no log`: `JSON.stringify(linhas de todas as tabelas site_*)` e o log não contêm nenhum item de `SEGREDOS`
  - `conferidos com mais de 30 dias são apagados; os novos ficam`
- [ ] **Step 2:** `node --test test/coletar-travados.test.mjs` → FAIL.
- [ ] **Step 3:** Escrever a migração e o coletor conforme acima.
- [ ] **Step 4:** `npm test` → verde (incluindo `migracoes.test.mjs`).
- [ ] **Step 5:** Commit `feat(travados): coletor dos pedidos do site e migração 0007`.

### Task 3: API (lista, contagem, Conferido)

**Files:**
- Modify: `functions/_lib/consultas.js` (consultas novas)
- Create: `functions/api/pedidos/site.js`, `functions/api/pedidos/site/contagem.js`, `functions/api/pedidos/site/conferido.js`
- Test: `test/api-site.test.mjs` (helpers `pedir`/`banco` no modelo de `test/api-despacho.test.mjs`; para POST, `Request` com `method: 'POST'`, header `Origin: http://localhost:8788` e corpo JSON)

**Interfaces:**
- Consumes: tabelas da Task 2; `chaveCaso`, `ETAPAS` da Task 1; `exigirAba`, `json`, `ErroHttp`, `lerCorpo`, `somenteChaves`, `comandoAuditoria` (já existem).
- Produces:
  - `GET /api/pedidos/site` → `{ casos: [{ tipo, pedido_id, etapa, rotulo, horas, desde, frete, chave, conferido: {quem, quando}|null }], duplicados: [{ grupo, pedidos: [id...], minutos, chave, conferido }], azul: number, contagem: { travado, sem_rastreio, duplicado }, atualizado, admin: string|null }`. `casos` só travado/sem_rastreio, ordenados por `horas` desc. `contagem` conta **só não conferidos** (duplicado por grupo). `admin` = `https://${env.VTEX_CONTA}.myvtex.com/admin/orders/` se `env.VTEX_CONTA` casar `/^[a-z0-9-]+$/i`, senão `null`. `atualizado` = `dadosAte(db, 'travados')`.
  - `GET /api/pedidos/site/contagem` → `{ total }` (soma da `contagem` acima; leve).
  - `POST /api/pedidos/site/conferido` corpo `{ chave: string, conferido: boolean }` → grava (`quem` = e-mail do usuário, `quando` = agora) ou apaga em `site_conferidos`; auditoria `acao: 'site.conferido'|'site.desconferido'`, `alvo: chave`; responde `{ chave, conferido: {quem, quando}|null }`. Chave válida = casa `/^(dup:[\w-]+(\+[\w-]+)+|[\w-]+:[a-z-]+)$/` e tem no máximo 200 caracteres; senão 400.

- [ ] **Step 1:** Testes:
  - `sem a aba pedidos: 403 nas três rotas`
  - `lista separa casos e duplicados agrupados; contagem ignora conferidos` (2 travados, 1 conferido; grupo de 3 duplicados → `duplicados.length === 1`, `pedidos.length === 3`, `contagem.duplicado === 1`)
  - `conferido do travado não vale se a etapa mudou` (conferido `1-01:ready-for-handling`, caso atual `1-01:handling` → conta)
  - `POST conferido grava, desfaz e audita` (depois `GET` mostra `conferido.quem === 'gestao@exemplo.com'`; `contagem/total` cai 1; `conferido:false` volta)
  - `POST com chave inválida: 400 e nada gravado`; `POST sem Origin: 403`
  - `admin vem de VTEX_CONTA; sem ela, null`
  - `azul vem de site_resumo; sem coleta, atualizado null`
- [ ] **Step 2:** `node --test test/api-site.test.mjs` → FAIL.
- [ ] **Step 3:** Implementar as três rotas e as consultas.
- [ ] **Step 4:** `npm test` → verde.
- [ ] **Step 5:** Commit `feat(travados): API dos pedidos do site e Conferido`.

### Task 4: Tela, selo no menu e versão 0.11.0

**Files:**
- Modify: `public/js/views/pedidos.js`, `public/js/app.js`, `public/css/app.css` (só o necessário: selo numérico no menu e linha conferida), `package.json`, `package-lock.json`, `public/js/versao.js`
- Test: `test/views-pedidos.test.mjs`, `test/versao.test.mjs` (se ele fixa a versão)

**Interfaces:**
- Consumes: rotas da Task 3; `ctx.api(caminho, filtros?, opcoes?)` existente (conferir em `public/js/api.js` como fazer POST; se não houver, acrescentar `apiPost(caminho, corpo)` com `Origin` implícito do navegador e `Content-Type: application/json`).
- Produces (exportados de `pedidos.js`, puros, testáveis): `linhaCasoSite(caso, admin, fuso) -> string` (tr), `itemDuplicado(dup, admin) -> string`, `itensCartoesSite(contagem, temColeta) -> itens` (Travados / Sem rastreio / Duplicados, padrão `itensCartoes`), `textoAzul(n) -> string` (`''` se 0; senão `Azul Cargo: N faturado(s) sem rastreio (problema conhecido da integração)`), `mensagemVaziaSite(atualizado) -> string` (`Coleta dos pedidos do site ainda não concluída.` / `Nenhum pedido do site travado, sem rastreio ou duplicado.`). De `app.js`: `textoSelo(total) -> string` (`''` se 0/inválido, `'99+'` acima de 99).

Tela (acima do "Falta faturar", seção `aria-labelledby="t-site"`, título **Pedidos do site**, "Atualizado às" no cabeçalho como no despacho):
- cartões `c3`/`c5` existente que caiba 3 (usar o mesmo componente `pintarFileira`);
- tabela `tabela-despacho` com colunas **Pedido** (link `admin+id`, `target="_blank" rel="noopener"`; sem `admin`, texto puro), **Caso** (`rotulo` + frete entre parênteses), **Parado há** (`1,5h úteis`), **Desde** (`quando(desde)`), e uma célula com o botão;
- bloco "Possíveis duplicados (confira antes de cancelar)" com `A ↗ e B ↗ — 3h00 de diferença` e botão;
- linha `textoAzul`;
- botão: `Conferido` (não conferido) / `Desfazer` + `Conferido por <nome antes do @> às HH:MM` (conferido); linha conferida com classe `conferido` (opacidade reduzida). Clique → POST → repinta a lista e chama `ctx.atualizarSelo?.()`.
- Subtítulo da aba (`SUBTITULOS.pedidos` em `app.js`): `Pedidos do site travados ou duplicados e o prazo dos marketplaces`.

Selo no menu (`app.js`): `<span class="selo-num" aria-label="N casos do site">N</span>` no link `data-aba="pedidos"`, só se `eu.abas` inclui `pedidos`; busca `/api/pedidos/site/contagem` ao montar o shell, a cada troca de aba e com `setInterval` de 5 min; erro → sem selo, sem aviso. `ctx.atualizarSelo` exposto para a view.

- [ ] **Step 1:** Testes (puros) em `test/views-pedidos.test.mjs`: `linhaCasoSite` com e sem `admin` (link só com admin), conferido mostra `Desfazer` e `Conferido por gestao às 14:10` e classe `conferido`; `itemDuplicado` com 3 pedidos tem 3 links e `3h00`; `textoAzul(0) === ''`, `textoAzul(4)`; `mensagemVaziaSite`; `itensCartoesSite` com `temColeta=false` mostra `—`; `textoSelo(0) === ''`, `textoSelo(3) === '3'`, `textoSelo(120) === '99+'` (mover `textoSelo` para um módulo testável, ex. `public/js/estado.js`, se `app.js` não for importável no teste).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementar tela, selo, CSS, subtítulo; versão 0.11.0.
- [ ] **Step 4:** `npm test` → verde. Conferir visual: `npx wrangler pages dev public --port 8796 --persist-to .wrangler/state` com a migração 0007 aplicada local e linhas de exemplo inseridas, ou o print por Chrome headless de um HTML com as funções puras (como feito na v0.10.0); colunas cabem em 1100 px e no celular.
- [ ] **Step 5:** Commit `feat(travados): parte Pedidos do site, Conferido e número no menu; versão 0.11.0`.

### Task 5: Entrada no ar (instância) — cada passo com OK do usuário

**Files (bisturi-automacoes, branch nova):** `.github/workflows/painel-despacho.yml`, `.github/workflows/painel-deploy.yml`, `painel/config.json`, `README.md`

- [ ] **Step 1:** Push + PR do produto; usuário mergeia; tag `v0.11.0`.
- [ ] **Step 2:** PR na instância: passo `Coletar pedidos do site` depois de `Coletar despacho` (mesmos `env`, `if: ${{ !cancelled() }}`, `run: node produto/coletores/coletar-travados.mjs --config painel/config.json`); `VTEX_CONTA = "tfchmj"` no `[vars]` do `painel-deploy.yml`; `agenda.travados: { horasMax: 2, expediente: <igual ao despacho> }` no config; README (seção Prazo de despacho cita a coleta do site; Pedidos travados marcada como substituída). Não mergear antes do passo 3.
- [ ] **Step 3:** `gh variable set PAINEL_VERSAO --body v0.11.0`, rodar `painel-deploy.yml`, conferir no D1 remoto as 4 tabelas `site_*`. Usuário mergeia o PR do passo 2 (dispara deploy de novo, ok).
- [ ] **Step 4:** Rodar `painel-despacho.yml` manual; conferir no log a linha `Pedidos do site:` e comparar os casos com a última execução de `pedidos-travados.yml` (`gh run view <id> --log | grep -A20 "travado"`). Usuário confere a tela.

### Task 6: Aposentar a automação antiga — só depois de 1 dia útil conferido, com OK do usuário

- [ ] `gh workflow disable pedidos-travados.yml`; PR na instância removendo `pedidos-travados.yml`, `scripts/pedidos-travados.mjs`, `scripts/pedidos-regras*.mjs`, a linha "Pedidos travados" do vigia (`scripts/vigia-regras.mjs`) e do README.
- [ ] `Unregister-ScheduledTask -TaskName 'Bisturi - Pedidos travados' -Confirm:$false` e apagar `disparar-pedidos-travados.*` de `%USERPROFILE%\automacoes-bisturi`.
- [ ] Fechar a issue #25 com comentário: "Substituída pela parte Pedidos do site na aba Pedidos do painel (v0.11.0)".
- [ ] Atualizar a memória de automações.
