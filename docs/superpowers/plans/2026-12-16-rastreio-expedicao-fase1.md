# Rastreio na Expedição — Fase 1 (coleta) — Plano

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o despacho grava código e link de rastreio (pacote de saída da VTEX) no `despacho_historico`, inclusive quando chegam depois da nota.

**Architecture:** `notaETransportadora` (despacho-regras.mjs) ganha 2 campos; o histórico já faz spread dela; o "completar" passa a reler também quem está sem rastreio e não saiu. Migração 0016.

**Tech Stack:** Node, node:test, D1 (sqlite falso nos testes, migrações aplicadas pelo `criarD1Falso`).

**Spec:** `docs/superpowers/specs/2026-12-16-rastreio-expedicao-design.md`

## Global Constraints
- Colunas: `rastreio_codigo TEXT`, `rastreio_link TEXT` em `despacho_historico` (migração `0016_despacho_rastreio.sql`).
- Código: trackingNumbers distintos dos pacotes de saída (sem `type: 'Input'`), trim, '-' e vazio = ignorados, unidos por ", "; nenhum = null.
- Link: 1º trackingUrl que começa com `http://` ou `https://`; senão null.
- Completar: teto `COMPLETAR_NF_MAX` (100) e janela `COMPLETAR_NF_DIAS` (15) atuais, os que não saíram primeiro.
- Log: `Despacho: …` ganha `, N com rastreio` (N = faturados desta rodada + completados com código).
- Versão v0.22.0. Publicar: trocar PAINEL_VERSAO e rodar o deploy (aplica a migração) ANTES da próxima rodada do despacho.

## Review Focus
- Pedido sem NF e sem rastreio relido no completar: a UPDATE grava nf e rastreio juntos.
- Pedido com NF, sem rastreio, que já saiu (coletado_em ou situação transito/saiu/entregue/cancelado) → não relido.
- Pedido com NF e com rastreio → não relido (não gasta GET).
- trackingNumber repetido em 2 pacotes → aparece uma vez.
- trackingUrl com `javascript:` ou vazio → link null.

---

### Task 1: Migração e leitura do rastreio no pacote

**Files:** Create `migrations/0016_despacho_rastreio.sql`; Modify `coletores/despacho-regras.mjs`; Test `test/despacho-regras.test.mjs`

**Interfaces:** Produces `notaETransportadora(pedido) -> { nf, transportadora, rastreio_codigo, rastreio_link }`.

- [ ] Testes que falham: `'notaETransportadora: rastreio do pacote de saída (código distinto, link http)'` —
  pacotes `[{Output, invoiceNumber '1', trackingNumber '69343894', trackingUrl 'http://rastreamento.bisturi.com.br/#/tracking/69343894'}, {Output, trackingNumber '69343894'}, {Input, trackingNumber 'X9'}]` →
  `rastreio_codigo '69343894'`, `rastreio_link 'http://rastreamento.bisturi.com.br/#/tracking/69343894'`;
  `'notaETransportadora: sem rastreio ou "-" = null; link não http = null'` — trackingNumber '-' / '' e trackingUrl
  'javascript:alert(1)' → ambos null; dois códigos 'A','B' → 'A, B'. Ajustar os deepEqual existentes para incluir os 2 campos null.
- [ ] `npm test` falha; implementar; `npm test` passa.
- [ ] Commit `feat(despacho): lê código e link de rastreio do pacote de saída; migração 0016`.

### Task 2: Gravar e completar no coletor; log; versão; README

**Files:** Modify `coletores/coletar-despacho.mjs`, `README.md`, `package.json`, `package-lock.json`, `public/js/versao.js`; Test `test/coletar-despacho.test.mjs`

**Interfaces:** Consumes `notaETransportadora` da Task 1.

- [ ] Testes que falham:
  - `'faturado grava rastreio no histórico'`: pacote com trackingNumber '69343894' e trackingUrl → `h.rastreio_codigo`, `h.rastreio_link`; log contém `, 1 com rastreio`.
  - `'completa rastreio de quem tem nf, ainda não saiu e está sem código'`: histórico com nf e sem rastreio (1 sem linha de rastreio = não saiu; 1 com `rastreio.coletado_em` = saiu; 1 já com `rastreio_codigo`) → só o 1º é aberto (`vtex` chamadas) e ganha código.
- [ ] Implementar: SELECT do completar com `WHERE (h.nf IS NULL OR (h.rastreio_codigo IS NULL AND r.coletado_em IS NULL AND COALESCE(r.situacao,'') NOT IN ('transito','saiu','entregue','cancelado'))) AND h.dia >= ?`; UPDATE grava os 4 campos; contagem no log. README (seção Expedição/despacho) uma linha; versão 0.22.0.
- [ ] `npm test` passa. Commit `feat(despacho): grava rastreio no histórico e completa o que chegar depois da nota — v0.22.0`.
