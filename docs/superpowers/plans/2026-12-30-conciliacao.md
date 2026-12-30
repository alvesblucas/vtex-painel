# Aba Conciliação: plano

**Objetivo:** a aba da spec `docs/superpowers/specs/2026-12-30-conciliacao-design.md`, testada localmente com dezembro real.
**Execução:** nesta sessão, tarefa a tarefa, teste antes do código, um commit por tarefa. Publicar fica fora.

## Regras gerais
- Repositório público: nenhum dado da loja em código, teste ou documento.
- Sem dependência nova. Valores em centavos. Nenhum dado de cliente.
- D1 grátis: gravar só o que mudou; resumo somado no SQL; detalhe em páginas de 1.000.

## Atenção (casos que a spec não testa sozinha)
1. Pedido sem linha em `conciliacao` conta no total e aparece em "sem dados da nota".
2. Nota com dois números no mesmo pedido ("1, 2") é achada por qualquer um deles.
3. Texto começando com `=`, `+`, `-` ou `@` no Excel é texto, nunca fórmula.
4. Mês inválido ou futuro: 400, sem erro interno.
5. Falha ao gravar a conciliação não derruba a coleta de pedidos nem o rastreio da Raia.

## Tarefas
1. **Banco e permissão.** `migrations/0019_conciliacao.sql`; `'conciliacao'` em `ABAS`, rótulo, ícone e grupo; `transportadoras` na config.
2. **Regras** em `coletores/conciliacao-regras.mjs`:
   `linhaConciliacao(pedido, cfg, agoraIso)`, `grupoTransportadora(pedido, nome, canal, cfg)`, `mascarar(texto)`,
   `numeroDoPedido(id)`, `valoresDaRaia(order)`.
3. **Coleta.** `coletarDia` grava `conciliacao` em bloco próprio; `diasParaReler(d1, hoje)`; `coletar-raia` grava `conciliacao_canal`
   no máximo a cada 6 h; `coletores/carregar-conciliacao.mjs --config --de --ate`.
4. **API.** `functions/_lib/conciliacao.js` e `functions/api/conciliacao.js`, `/pedidos`, `/buscar`, `/marcar`.
5. **Excel.** `public/js/xlsx.js` (`criarXlsx(abas) -> Promise<Uint8Array>`) e `public/js/conciliacao-excel.js`.
6. **Tela.** `public/js/views/conciliacao.js`, estilos e estado na URL (`mes`, `base`, `item`).
7. **Prova.** Dezembro real num banco local: contra o Excel entregue, a VTEX e o portal da Raia; tela aberta no Chrome.
