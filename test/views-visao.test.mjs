import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATALHOS, PRONTAS } from '../public/js/views/visao.js';

test('Ir para: Estoque e Pedidos já estão prontas, com descrição', () => {
  for (const a of ['vendas', 'clientes', 'estoque', 'pedidos']) {
    assert.ok(PRONTAS.has(a), a);
    assert.ok(ATALHOS[a][1], `${a} sem descrição`);
  }
  for (const a of ['avaliacoes', 'precos', 'saude']) assert.equal(PRONTAS.has(a), false, a);
});
