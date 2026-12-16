# Etiqueta emitida na Expedição — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a coluna Etiqueta da Expedição mostra "Sem etiqueta" / "Etiqueta emitida" para Raia, Magalu e Amazon DBA.

**Architecture:** só tradução do `ras_estado` que já vem do rastreio (consulta `expedicaoFaturados` já traz `fonte` e
`ras_estado`). Regra pura em `coletores/expedicao-regras.mjs`; texto/classe em `public/js/views/expedicao.js`.

**Tech Stack:** Node (node:test), JS puro no front, Cloudflare Pages Functions.

**Spec:** `docs/superpowers/specs/2026-12-16-etiqueta-raia-magalu-design.md`

## Global Constraints
- Textos exatos: "Sem etiqueta", "Etiqueta emitida", "Etiqueta cancelada" (existente).
- "Sem etiqueta" só vira problema/alerta 1 h depois de `faturado` (`HORA_MS`), em todos os canais.
- Raia: '53' = sem etiqueta, '5' = emitida. Magalu: 'faturado' = sem etiqueta, 'etiqueta' = emitida.
- Sem migração, sem coletor novo. Versão v0.21.0 (package.json, package-lock.json, public/js/versao.js).

## Review Focus
- Raia/Magalu sem linha de rastreio (`fonte` null, `ras_estado` null) → etiqueta `null`, sem alerta.
- Raia com código desconhecido (ex.: '96' cancelado já sai antes; '6', '' ) → `null`.
- NF recente (< 1 h) com '53' ou 'faturado' → sem problema, sem alerta (pode mostrar vazio).
- Amazon sem `_DBA` (Total) com qualquer estado → `null` (comportamento atual mantido).
- Linha "A faturar" da Amazon continua com `{ libera, liberada }` (regra da véspera) — não muda.

---

### Task 1: Regra da etiqueta por canal

**Files:**
- Modify: `coletores/expedicao-regras.mjs`
- Test: `test/expedicao-regras.test.mjs`

**Interfaces:**
- Produces: `etiqueta` de `linhaDoFaturado` passa a ser um de: `null` | `{ problema: 'sem etiqueta' }` |
  `{ problema: 'cancelada' }` | `{ emitida: true }` | `{ libera, liberada }` (Amazon DBA sem estado conhecido).

- [ ] **Step 1: testes que falham** (usar `fat` / `faturado` do arquivo; `faturado` padrão = 3 h antes de AGORA)
  - `'Raia: 53 = Sem etiqueta (alerta); 5 sem coleta = Etiqueta emitida'`:
    `fat({ ras_estado: '53' }).etiqueta` deepEqual `{ problema: 'sem etiqueta' }` e `.alerta === true`;
    `fat({ ras_estado: '5' }).etiqueta` deepEqual `{ emitida: true }`; `fat({ ras_estado: '6x' }).etiqueta === null`;
    `fat({ fonte: null, ras_estado: null }).etiqueta === null`.
  - `'Magalu: faturado = Sem etiqueta; etiqueta = Etiqueta emitida'` com
    `{ pedido_id: 'MGZ-1', marketplace: 'Magalu', fonte: 'magalu', prazo: AMANHA_FIM }` e `magaluFresca: true`:
    'faturado' → `{ problema: 'sem etiqueta' }`; 'etiqueta' → `{ emitida: true }`.
  - `'sem etiqueta de Raia e Magalu só vira alerta 1 h depois da nota'`: `faturado: '2026-12-15T14:30:00Z'` com '53'
    → `etiqueta === null` e `alerta === false` (prazo AMANHA_FIM).
  - Ajustar o teste existente da Amazon: `fat({ ...a, ras_estado: 'PENDING_PICK_UP' }).etiqueta` deepEqual
    `{ emitida: true }` (antes `.liberada === false`); idem 'PENDING_DROP_OFF'.
- [ ] **Step 2:** `npm test` → os novos falham.
- [ ] **Step 3:** em `linhaDoFaturado`, trocar o cálculo de `problema`/`etiqueta` por
  `etiquetaDoFaturado(p, agoraMs) -> object|null` (local ao módulo, exportada para teste se útil): mapa por canal
  (`fonte` 'raia' / 'magalu' / Amazon `_DBA`) do `ras_estado` para `'sem' | 'emitida' | 'cancelada'`; 'sem' antes de
  1 h vira `null` (Amazon mantém o fallback atual `etiquetaDoPedido` quando cedo ou estado desconhecido). Amazon:
  `SEM_PACOTE`→sem, `LABEL_CANCELLED`→cancelada, `PENDING_*`→emitida. `alerta` segue `Boolean(etiqueta?.problema)`.
- [ ] **Step 4:** `npm test` → tudo passa.
- [ ] **Step 5:** commit `feat(expedicao): etiqueta emitida ou sem etiqueta para Raia, Magalu e Amazon`.

### Task 2: Texto na tela, versão e README

**Files:**
- Modify: `public/js/views/expedicao.js`, `README.md` (seção da Expedição), `package.json`, `package-lock.json`,
  `public/js/versao.js`
- Test: `test/views-expedicao.test.mjs`

**Interfaces:**
- Consumes: `{ emitida: true }` da Task 1.

- [ ] **Step 1: teste que falha** em `'textoEtiquetaExp: ...'`: `textoEtiquetaExp({ emitida: true }, AGORA, FUSO)
  === 'Etiqueta emitida'`; e no `htmlTabela` de uma linha com `etiqueta: { emitida: true }` a célula tem a classe
  `exp-et-ok`.
- [ ] **Step 2:** `npm test` → falha.
- [ ] **Step 3:** `textoEtiquetaExp` devolve 'Etiqueta emitida' para `emitida`; `classeEtiqueta` dá `exp-et-ok`
  para `emitida`. README: uma linha explicando a coluna por canal. Versão 0.21.0 nos 3 arquivos.
- [ ] **Step 4:** `npm test` → tudo passa; conferir na cópia local (wrangler pages dev) a Expedição com 1 linha
  de cada canal, se houver dados.
- [ ] **Step 5:** commit `feat(expedicao): texto Etiqueta emitida; README; v0.21.0`.
