import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmazon } from '../coletores/amazon.mjs';

const CRED = { clientId: 'amzn1.application-oa2-client.id123', clientSecret: 'segredo-do-cliente-456', refreshToken: 'Atzr|refresh-token-789' };
const resposta = (status, corpo, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => corpo, text: async () => JSON.stringify(corpo),
});
const TOKEN = () => resposta(200, { access_token: 'Atza|acesso-abc', expires_in: 3600 });

function fetchFalso(respostas) {
  const chamadas = [];
  const f = async (url, opcoes = {}) => {
    chamadas.push({ url: new URL(url), opcoes });
    const r = respostas.shift();
    if (!r) throw new Error('sem resposta');
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(new URL(url)) : r;
  };
  return { f, chamadas };
}
const nova = (respostas, extra = {}) => {
  const fx = fetchFalso(respostas);
  const esperas = [];
  return { amazon: criarAmazon({ ...CRED, fetch: fx.f, esperar: async (ms) => { esperas.push(ms); }, ...extra }), esperas, ...fx };
};

test('exige as 3 credenciais', () => {
  assert.throws(() => criarAmazon({ ...CRED, clientId: '' }), /AMAZON_CLIENT_ID vazia/);
  assert.throws(() => criarAmazon({ ...CRED, clientSecret: ' ' }), /AMAZON_CLIENT_SECRET vazia/);
  assert.throws(() => criarAmazon({ ...CRED, refreshToken: undefined }), /AMAZON_REFRESH_TOKEN vazia/);
});

test('pega o token uma vez e usa no header', async () => {
  const { amazon, chamadas } = nova([TOKEN(), resposta(200, { order: { orderId: '701-1' } }), resposta(200, { order: { orderId: '701-1' } })]);
  assert.equal((await amazon.pedido('701-1')).orderId, '701-1');
  await amazon.pedido('701-1');
  const lwa = chamadas.filter((c) => c.url.host === 'api.amazon.com');
  assert.equal(lwa.length, 1);
  assert.equal(lwa[0].opcoes.method, 'POST');
  const corpo = new URLSearchParams(String(lwa[0].opcoes.body));
  assert.equal(corpo.get('grant_type'), 'refresh_token');
  assert.equal(corpo.get('refresh_token'), CRED.refreshToken);
  assert.equal(corpo.get('client_id'), CRED.clientId);
  assert.equal(corpo.get('client_secret'), CRED.clientSecret);
  const gets = chamadas.filter((c) => c.url.host === 'sellingpartnerapi-na.amazon.com');
  assert.equal(gets.length, 2);
  for (const g of gets) {
    assert.equal(g.url.pathname, '/orders/2026-01-01/orders/701-1');
    assert.equal(g.url.searchParams.get('includedData'), 'FULFILLMENT,PACKAGES');
    assert.equal(g.opcoes.method, 'GET');
    assert.equal(g.opcoes.headers['x-amz-access-token'], 'Atza|acesso-abc');
  }
});

test('buscar pagina e só pede FULFILLMENT,PACKAGES', async () => {
  const { amazon, chamadas } = nova([TOKEN(), resposta(200, { orders: [{ orderId: 'a' }], pagination: { nextToken: 'T1' } }), resposta(200, { orders: [{ orderId: 'b' }] })]);
  const desde = '2026-12-10T12:30:00.000Z';
  assert.deepEqual((await amazon.buscar(desde)).map((o) => o.orderId), ['a', 'b']);
  const [p1, p2] = chamadas.filter((c) => c.url.pathname === '/orders/2026-01-01/orders');
  assert.equal(p1.url.searchParams.get('marketplaceIds'), 'A2Q3Y263D00KWC');
  assert.equal(p1.url.searchParams.get('lastUpdatedAfter'), desde);
  assert.equal(p1.url.searchParams.get('fulfilledBy'), 'MERCHANT');
  assert.equal(p1.url.searchParams.get('includedData'), 'FULFILLMENT,PACKAGES');
  assert.equal(p1.url.searchParams.get('maxResultsPerPage'), '100');
  assert.equal(p1.url.searchParams.get('paginationToken'), null);
  assert.equal(p2.url.searchParams.get('paginationToken'), 'T1');
  for (const c of chamadas) assert.doesNotMatch(c.url.href, /BUYER|RECIPIENT/);
});

test('429 repete e respeita Retry-After', async () => {
  const { amazon, esperas } = nova([TOKEN(), resposta(429, {}, { 'retry-after': '2' }), resposta(200, { order: { orderId: 'x' } })]);
  assert.equal((await amazon.pedido('x')).orderId, 'x');
  assert.deepEqual(esperas, [2000]);
  const { amazon: a2 } = nova([TOKEN(), resposta(429, {}), resposta(429, {}), resposta(429, {})]);
  await assert.rejects(a2.pedido('x'), /-> 429 \(tentativas esgotadas\)/);
});

test('orçamento esgotado no meio da paginação devolve o parcial', async () => {
  let t = 0;
  const { amazon } = nova([TOKEN(), () => { t = 100_000; return resposta(200, { orders: [{ orderId: 'a' }], pagination: { nextToken: 'T1' } }); }], { relogio: () => t });
  await assert.rejects(amazon.buscar('2026-12-10T00:00:00.000Z', { prazoMs: 60_000 }), (e) => {
    assert.equal(e.esgotado, true);
    assert.deepEqual(e.parcial.map((o) => o.orderId), ['a']);
    return true;
  });
});

test('pedido 404 devolve null', async () => {
  const { amazon } = nova([TOKEN(), resposta(404, { errors: [] })]);
  assert.equal(await amazon.pedido('nao-existe'), null);
});

test('403 renova o token uma vez', async () => {
  const { amazon, chamadas } = nova([TOKEN(), resposta(403, {}), TOKEN(), resposta(200, { order: { orderId: 'x' } })]);
  assert.equal((await amazon.pedido('x')).orderId, 'x');
  assert.equal(chamadas.filter((c) => c.url.host === 'api.amazon.com').length, 2);
});

test('erro do LWA não vaza segredo', async () => {
  const { amazon } = nova([resposta(400, { error: 'invalid_grant', error_description: `token ${CRED.refreshToken} ${CRED.clientSecret}` })]);
  await assert.rejects(amazon.pedido('x'), (e) => {
    assert.match(e.message, /token LWA -> 400/);
    assert.ok(!e.message.includes(CRED.refreshToken) && !e.message.includes(CRED.clientSecret));
    return true;
  });
});

test('timeout sem URL na mensagem', async () => {
  const erro = () => Object.assign(new Error('The operation was aborted due to timeout https://sellingpartnerapi-na.amazon.com/orders?x=1'), { name: 'TimeoutError' });
  const { amazon } = nova([TOKEN(), erro(), erro(), erro()]);
  await assert.rejects(amazon.buscar('2026-12-10T00:00:00.000Z'), (e) => {
    assert.equal(e.message, 'GET /orders: sem resposta (tempo esgotado)');
    return true;
  });
});

test('erro depois da 1ª página leva o parcial', async () => {
  const { amazon } = nova([TOKEN(), resposta(200, { orders: [{ orderId: 'a' }], pagination: { nextToken: 'T1' } }), resposta(500, {}), resposta(500, {}), resposta(500, {})]);
  await assert.rejects(amazon.buscar('2026-12-10T00:00:00.000Z'), (e) => {
    assert.match(e.message, /-> 500/);
    assert.deepEqual(e.parcial.map((o) => o.orderId), ['a']);
    return true;
  });
});
