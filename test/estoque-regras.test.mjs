import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atualizarRegistro, linhaTop, situacaoPedido, diasSemEstoque, validarPedido } from '../coletores/estoque-regras.mjs';

test('atualizarRegistro: mantém desde, entra com o dia, sai quem voltou', () => {
  const anterior = new Map([['1', { desde: '2026-11-01', desde_minimo: 1 }], ['2', { desde: '2026-12-01', desde_minimo: 0 }]]);
  const { registro, entraram, sairam } = atualizarRegistro(anterior, new Set(['1', '3']), '2026-12-08', false);
  assert.deepEqual(registro.get('1'), { desde: '2026-11-01', desde_minimo: 1 });
  assert.deepEqual(registro.get('3'), { desde: '2026-12-08', desde_minimo: 0 });
  assert.equal(registro.has('2'), false);
  assert.deepEqual(entraram, ['3']);
  assert.deepEqual(sairam, ['2']);
});

test('atualizarRegistro: primeira coleta marca desde_minimo', () => {
  const { registro } = atualizarRegistro(new Map(), new Set(['9']), '2026-12-08', true);
  assert.deepEqual(registro.get('9'), { desde: '2026-12-08', desde_minimo: 1 });
});

const produto = (over = {}) => ({
  productId: '10', productName: 'Luva <M>', brand: 'Marca A', link: 'https://loja/luva/p',
  categories: ['/Descartáveis/Luvas/'],
  items: [
    { referenceId: [{ Value: 'A1' }], ean: '789', sellers: [{ commertialOffer: { Price: 0 } }] },
    { referenceId: [{ Value: 'A2' }], ean: '', sellers: [{ commertialOffer: { Price: 39.9 } }] },
  ],
  ...over,
});

test('linhaTop junta refs, pega o preço em centavos e a categoria', () => {
  assert.deepEqual(linhaTop(produto(), 1), {
    posicao: 1, produto_id: '10', nome: 'Luva <M>', marca: 'Marca A', ref: 'A1, A2', ean: '789',
    categoria: 'Descartáveis > Luvas', preco: 3990, url: 'https://loja/luva/p',
  });
});

test('linhaTop sem preço dá null', () => {
  const p = produto({ items: [{ referenceId: [], ean: '', sellers: [{ commertialOffer: { Price: 0 } }] }] });
  assert.equal(linhaTop(p, 2).preco, null);
  assert.equal(linhaTop(p, 2).ref, '');
});

test('situacaoPedido', () => {
  assert.deepEqual(situacaoPedido('2026-12-05', '2026-12-08'), { situacao: 'atrasado', dias: 3 });
  assert.deepEqual(situacaoPedido('2026-12-10', '2026-12-08'), { situacao: 'chega', dias: 2 });
  assert.deepEqual(situacaoPedido('2026-12-08', '2026-12-08'), { situacao: 'chega', dias: 0 });
  assert.deepEqual(situacaoPedido('2026-12-20', '2026-12-08'), { situacao: 'no_prazo', dias: 12 });
});

test('diasSemEstoque', () => {
  assert.deepEqual(diasSemEstoque('2026-10-26', 1, '2026-12-08'), { dias: 43, texto: '43+ dias' });
  assert.deepEqual(diasSemEstoque('2026-11-26', 0, '2026-12-08'), { dias: 12, texto: '12 dias' });
  assert.deepEqual(diasSemEstoque('2026-12-07', 0, '2026-12-08'), { dias: 1, texto: '1 dia' });
  assert.deepEqual(diasSemEstoque('2026-12-08', 0, '2026-12-08'), { dias: 0, texto: 'hoje' });
});

test('validarPedido aceita e recusa', () => {
  const hoje = '2026-12-08';
  assert.deepEqual(validarPedido({ previsao: '2026-12-20' }, hoje), { previsao: '2026-12-20', obs: '' });
  assert.deepEqual(validarPedido({ previsao: '2026-12-01', obs: '  Pedido 4512  ' }, hoje), { previsao: '2026-12-01', obs: 'Pedido 4512' });
  assert.deepEqual(validarPedido({ previsao: '2027-12-08' }, hoje), { previsao: '2027-12-08', obs: '' });
  for (const previsao of ['2026-13-01', '2026-02-30', '', undefined, '2026-11-30', '2027-12-09']) {
    assert.throws(() => validarPedido({ previsao }, hoje), /previs/i, String(previsao));
  }
  assert.throws(() => validarPedido({ previsao: '2026-12-20', obs: 'x'.repeat(201) }, hoje), /observa/i);
  assert.throws(() => validarPedido({ previsao: '2026-12-20', obs: 5 }, hoje), /observa/i);
});
