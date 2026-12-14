# Devolução depois de faturar — plano

> Executar com superpowers:executing-plans (nativo). Os passos usam checkbox.

**Objetivo:** o pedido com devolução total vira "Devolvido" e sai dos alertas; o parcial ganha a etiqueta
"devolução parcial".

**Spec:** docs/superpowers/specs/2026-12-14-devolucao-design.md

**Pilha:** Node 22 (`node --test`), D1 (`test/d1-falso.mjs`), Pages Functions, JS puro na tela.

## Restrições globais
- OMS só com GET. Nenhum dado pessoal gravado.
- Uma falha na conferência das devoluções não pode derrubar o despacho.
- Versão 0.19.0 em `package.json`, `package-lock.json` e `public/js/versao.js`.

## Foco da revisão
1. Pedido sem nenhuma nota de saída mas com nota de entrada deve ser "total", não dividir por zero.
2. Nota com `invoiceValue` ausente conta como 0.
3. O detalhe da OMS falha: o pedido não é marcado e volta na rodada seguinte.
4. Devolução total de um pedido Bisturi Express: não pode aparecer como "Sem baixa" nem "Atrasado".
5. Devolvido não entra em nenhuma contagem (Marketplaces nem Rastreio).

### Task 1: regra, migração e conferência no coletor de despacho
**Arquivos:**
- `migrations/0014_devolucoes.sql`
- `coletores/devolucoes.mjs`
- `coletores/coletar-despacho.mjs`
- `test/devolucoes.test.mjs`
- `test/migracoes.test.mjs`
- `test/coletar-despacho.test.mjs`

**Produz:**
- `devolucaoDoPedido(p) -> null | { tipo: 'total'|'parcial', valor_saida, valor_entrada }`
- `conferirDevolucoes({ agoraMs, max = 150, intervaloH = 3 }, { vtex, d1, log }) -> { sql: string[], conferidos, total, parcial, falhas }`
- `JANELA_HISTORICO_DIAS = 7`

**Passos:**
- [ ] Testes da regra:
  - total (entrada = saída);
  - parcial (1335 de 3584);
  - nenhuma (sem Input);
  - só Input → total;
  - `invoiceValue` ausente → 0.
- [ ] Testes da conferência:
  - candidatos certos: aguardando, pendente, fora e BE sem `coletado_em` entram; finalizado e transito Intelipost ficam fora; histórico de 7 dias sem rastreio entra;
  - total já marcado e conferido há menos de 3 h ficam fora;
  - limite `max`, com nunca conferidos primeiro;
  - `detectado` mantido entre rodadas;
  - falha da OMS → não grava o pedido.
- [ ] Em `rodarDespacho`, depois do `aplicar` principal: conferir e aplicar num bloco `try` próprio. Log:
  `Devoluções: N conferidos, X totais, Y parciais`; se falhar, `Aviso: devoluções puladas (motivo)`.
- [ ] Rodar `npm test` e fazer o commit.

### Task 2: API
**Arquivos:**
- `functions/_lib/consultas.js`
- `coletores/despacho-regras.mjs`
- `functions/api/pedidos/despacho.js`
- testes `api-despacho`, `api-rastreio` e `despacho-regras`

**Passos:**
- [ ] `coletaDoFaturado`: `p.devolucao === 'total'` → `{ situacao: 'devolvido', visivel }` (visível normal, nunca forçado), antes de qualquer outra regra.
- [ ] `despachoFaturadosRecentes` com `d.tipo AS devolucao`. `despacho.js` manda `devolucao` só quando é 'parcial'. 'devolvido' não conta em nada.
- [ ] `rastreioResumo`:
  - total → `situacao: 'devolvido'`, `rotulo: 'Devolvido'`, `atrasado: false`, `be: null`, fora de todas as contagens;
  - fica na lista só com `detectado` há até 7 dias, no fim da ordem;
  - parcial → campo `devolucao: 'parcial'`.
- [ ] `rastreioBusca`: o mesmo, mas sem o corte de 7 dias.
- [ ] Rodar `npm test` e fazer o commit.

### Task 3: tela, README e versão
- [ ] Marketplaces:
  - `ROTULO_SITUACAO.devolvido = 'Devolvido'`, pílula neutra, no conjunto `FATURADO`;
  - `p.devolucao === 'parcial'` → pílula de aviso "devolução parcial".
- [ ] Rastreio:
  - pílula neutra "Devolvido";
  - "devolução parcial" ao lado;
  - opção de filtro `['devolvido', 'Devolvidos']`.
- [ ] README: seção "Devolução depois de faturar".
- [ ] Versão 0.19.0.
- [ ] Rodar `npm test` e fazer o commit.

### Task 4: operação (cada passo com OK)
- Push e PR, merge, tag v0.19.0, `PAINEL_VERSAO` e deploy.
- Conferir a migração 0014.
- Rodada manual: os 6 totais devem virar "Devolvido".
