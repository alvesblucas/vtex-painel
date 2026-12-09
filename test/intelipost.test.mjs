import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarIntelipost } from '../coletores/intelipost.mjs';

const CHAVE = 'chave-secreta-de-teste-123';
const DESCONHECIDO = { status: 'ERROR', messages: [{ type: 'ERROR', key: 'shipmentOrder.find.by.order.number.unknown.order.number', text: 'Número do pedido desconhecido' }], content: null };

function resposta(status, corpo, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => corpo };
}

// Fila de respostas por caminho; guarda cada chamada (url + opções).
function fetchFalso(respostas) {
  const chamadas = [];
  const f = async (url, opcoes = {}) => {
    chamadas.push({ url, opcoes });
    const caminho = new URL(url).pathname.replace('/api/v1', '');
    const fila = respostas[caminho];
    if (!fila?.length) throw new Error(`sem resposta para ${caminho}`);
    return fila.shift();
  };
  f.chamadas = chamadas;
  return f;
}

test('chave vazia ou com espaço é recusada', () => {
  assert.throws(() => criarIntelipost({ apiKey: '' }), /INTELIPOST_API_KEY vazia ou inválida/);
  assert.throws(() => criarIntelipost({ apiKey: 'a b' }), /INTELIPOST_API_KEY vazia ou inválida/);
});

test('só GET, com a chave no header, e nenhum método além de consultar', async () => {
  const f = fetchFalso({ '/shipment_order/P-01': [resposta(200, { status: 'OK', content: { order_number: 'P-01' } })] });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f });
  assert.deepEqual(Object.keys(c).sort(), ['consultar', 'esgotado', 'stats']);
  const r = await c.consultar('P-01', '123');
  assert.deepEqual(r, { envio: { order_number: 'P-01' }, via: 'pedido' });
  assert.equal(f.chamadas.length, 1);
  for (const { url, opcoes } of f.chamadas) {
    assert.ok(!opcoes.method || opcoes.method === 'GET');
    assert.equal(opcoes.headers['api-key'], CHAVE);
    assert.ok(url.startsWith('https://api.intelipost.com.br/api/v1/'));
  }
  assert.equal(c.stats.consultas, 1);
});

test('pedido desconhecido tenta pela NF', async () => {
  const f = fetchFalso({
    '/shipment_order/P-01': [resposta(200, DESCONHECIDO)],
    '/shipment_order/invoice/000403581': [resposta(200, { status: 'OK', content: [{ order_number: 'X' }, { order_number: 'P-01' }] })],
  });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f });
  assert.deepEqual(await c.consultar('P-01', '000403581'), { envio: { order_number: 'P-01' }, via: 'nf' });
});

test('não achado nem pela NF; sem NF não chama invoice', async () => {
  const f = fetchFalso({
    '/shipment_order/P-01': [resposta(200, DESCONHECIDO), resposta(404, DESCONHECIDO)],
    '/shipment_order/invoice/1': [resposta(200, { status: 'OK', content: [] })],
  });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f });
  assert.deepEqual(await c.consultar('P-01', '1'), { envio: null, via: null });
  assert.deepEqual(await c.consultar('P-01', ''), { envio: null, via: null });
  assert.equal(f.chamadas.length, 3);
});

test('429 espera o ratelimit-reset e repete; no 3º 429 da rodada fica esgotado', async () => {
  const esperas = [];
  const ok = resposta(200, { status: 'OK', content: { order_number: 'P-01' } });
  const f = fetchFalso({
    '/shipment_order/P-01': [resposta(429, {}, { 'ratelimit-reset': '2' }), ok],
    '/shipment_order/P-02': [resposta(429, {}), resposta(429, {})],
  });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f, esperar: async (ms) => { esperas.push(ms); } });
  assert.equal((await c.consultar('P-01', '')).via, 'pedido');
  assert.equal(esperas[0], 2000);
  await assert.rejects(c.consultar('P-02', ''), /limite da Intelipost/);
  assert.equal(c.esgotado, true);
  assert.equal(c.stats.erros429, 3);
  const antes = f.chamadas.length;
  await assert.rejects(c.consultar('P-03', ''), /limite da Intelipost/);
  assert.equal(f.chamadas.length, antes);
});

test('erro 500 não vaza a chave', async () => {
  const f = fetchFalso({ '/shipment_order/P-01': [resposta(500, {})] });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f });
  await assert.rejects(c.consultar('P-01', ''), (e) => {
    assert.match(e.message, /GET \/shipment_order\/P-01 -> 500/);
    assert.ok(!e.message.includes(CHAVE));
    return true;
  });
});

test('ids com caractere especial vão codificados', async () => {
  const f = fetchFalso({ '/shipment_order/A%2FB': [resposta(200, { status: 'OK', content: { order_number: 'A/B' } })] });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f });
  assert.equal((await c.consultar('A/B', '')).via, 'pedido');
});

test('NF que acha envio de outro pedido não serve; número do marketplace serve', async () => {
  const f = fetchFalso({
    '/shipment_order/P-01': [resposta(200, DESCONHECIDO), resposta(200, DESCONHECIDO)],
    '/shipment_order/invoice/77': [resposta(200, { status: 'OK', content: [{ order_number: 'OUTRO-01' }] }), resposta(200, { status: 'OK', content: [{ order_number: '251003823' }] })],
  });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f });
  assert.deepEqual(await c.consultar('P-01', '77', ['999']), { envio: null, via: null });
  assert.deepEqual(await c.consultar('P-01', '77', ['251003823']), { envio: { order_number: '251003823' }, via: 'nf' });
});

test('cada GET tem tempo limite; 429 pedindo espera longa esgota sem esperar', async () => {
  const esperas = [];
  const f = fetchFalso({ '/shipment_order/P-01': [resposta(429, {}, { 'ratelimit-reset': '60' })] });
  const c = criarIntelipost({ apiKey: CHAVE, fetch: f, esperar: async (ms) => { esperas.push(ms); } });
  await assert.rejects(c.consultar('P-01', ''), /limite da Intelipost/);
  assert.deepEqual(esperas, []);
  assert.equal(c.esgotado, true);
  assert.ok(f.chamadas[0].opcoes.signal instanceof AbortSignal);
});
