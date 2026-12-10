import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarRaia } from '../coletores/raia.mjs';

const CRED = { email: 'loja@exemplo.com', apiKey: 'chave-raia-secreta-123', storeKey: 'loja-36' };
const resposta = (status, corpo) => ({ status, ok: status >= 200 && status < 300, json: async () => (typeof corpo === 'string' ? JSON.parse(corpo) : corpo) });
const pagina = (n, total, ids) => ({ result: { error: false, pages_count: total, page: n, data: ids.map((code) => ({ order: { code } })) } });

function fetchFalso(respostas) {
  const chamadas = [];
  const f = async (url, opcoes) => {
    chamadas.push({ url: new URL(url), opcoes });
    const r = respostas.shift();
    if (!r) throw new Error('sem resposta');
    return typeof r === 'function' ? r(new URL(url)) : r;
  };
  return { f, chamadas };
}
const nova = (respostas, extra = {}) => {
  const fx = fetchFalso(respostas);
  return { raia: criarRaia({ ...CRED, fetch: fx.f, esperar: async () => {}, ...extra }), ...fx };
};

test('listar envia os 3 headers e per_page=50, só GET, e junta as páginas', async () => {
  const { raia, chamadas } = nova([resposta(200, pagina(1, 3, [1, 2])), resposta(200, pagina(2, 3, [3])), resposta(200, pagina(3, 3, [4]))]);
  const pedidos = await raia.listar(5, '2026-11-20', '2026-12-10');
  assert.deepEqual(pedidos.map((o) => o.code), [1, 2, 3, 4]);
  const [c] = chamadas;
  assert.equal(c.url.origin + c.url.pathname, 'https://portal.rdmarketplace.com.br/app/Api/V1/Orders/list');
  assert.equal(c.url.searchParams.get('per_page'), '50');
  assert.equal(c.url.searchParams.get('status'), '5');
  assert.equal(c.url.searchParams.get('start_date'), '2026-11-20');
  assert.equal(c.url.searchParams.get('end_date'), '2026-12-10');
  assert.deepEqual(chamadas.map((x) => x.url.searchParams.get('page')), ['1', '2', '3']);
  assert.equal(c.opcoes.method, 'GET');
  assert.equal(c.opcoes.headers['x-user-email'], CRED.email);
  assert.equal(c.opcoes.headers['x-api-key'], CRED.apiKey);
  assert.equal(c.opcoes.headers['x-store-key'], CRED.storeKey);
});

test('429 duas vezes e depois 200: ok, conta os 429', async () => {
  const { raia } = nova([resposta(429, {}), resposta(429, {}), resposta(200, pagina(1, 1, [9]))]);
  assert.equal((await raia.listar(5, 'a', 'b')).length, 1);
  assert.equal(raia.stats.erros429, 2);
});

test('4 respostas 429 ou 5xx seguidas: lança', async () => {
  const { raia } = nova([resposta(429, {}), resposta(500, {}), resposta(429, {}), resposta(503, {})]);
  await assert.rejects(raia.listar(5, 'a', 'b'), /Orders\/list/);
});

test('result.error true, corpo não-JSON ou HTTP de erro: lança sem a chave na mensagem', async () => {
  for (const r of [resposta(200, { result: { error: true, message: CRED.apiKey } }), resposta(200, 'não é json'), resposta(401, { erro: CRED.apiKey })]) {
    const { raia } = nova([r]);
    await assert.rejects(raia.listar(5, 'a', 'b'), (e) => !e.message.includes(CRED.apiKey) && !e.message.includes('start_date'));
  }
});

test('orçamento esgotado no meio da paginação: lança', async () => {
  let t = 0;
  const { raia } = nova([resposta(200, pagina(1, 3, [1])), resposta(200, pagina(2, 3, [2]))], { relogio: () => (t += 40_000) });
  await assert.rejects(raia.listar(5, 'a', 'b', { prazoMs: 60_000 }), /orçamento da Raia/);
});

test('link: GET /Tracking/{code} devolve só o tracking_url https', async () => {
  const corpo = { success: true, result: { ship_address: { full_name: 'Zeferino' }, tracking: { tracking_url: 'https://status.ondeestameupedido.com/tracking/abc' } } };
  const { raia, chamadas } = nova([resposta(200, corpo), resposta(200, { success: false }), resposta(200, { success: true, result: { tracking: { tracking_url: 'http://x' } } })]);
  assert.equal(await raia.link(4557852), 'https://status.ondeestameupedido.com/tracking/abc');
  assert.equal(chamadas[0].url.pathname, '/app/Api/V1/Tracking/4557852');
  assert.equal(await raia.link(1), null);
  assert.equal(await raia.link(2), null);
});

test('credencial vazia: lança', () => {
  for (const k of ['email', 'apiKey', 'storeKey']) assert.throws(() => criarRaia({ ...CRED, [k]: '' }), /RAIA_/);
});

test('timeout ou erro de rede: tenta de novo', async () => {
  const { raia } = nova([async () => { throw new Error('The operation was aborted due to timeout'); }, resposta(200, pagina(1, 1, [7]))]);
  // fetchFalso devolve funções chamando-as com a URL: uma função que lança simula o timeout
  assert.equal((await raia.listar(5, 'a', 'b')).length, 1);
});

test('erro de rede 3 vezes: lança sem a chave', async () => {
  const falha = async () => { throw new Error(`rede caiu ${CRED.apiKey}`); };
  const { raia } = nova([falha, falha, falha]);
  await assert.rejects(raia.listar(5, 'a', 'b'), (e) => !e.message.includes(CRED.apiKey) && /Orders\/list/.test(e.message));
});

test('orçamento esgotado: o erro leva os pedidos já lidos (parcial) e marca esgotado', async () => {
  let t = 0;
  const { raia } = nova([resposta(200, pagina(1, 3, [1, 2])), resposta(200, pagina(2, 3, [3]))], { relogio: () => (t += 40_000) });
  await assert.rejects(raia.listar(5, 'a', 'b', { prazoMs: 60_000 }), (e) => e.esgotado === true && e.parcial.map((o) => o.code).join() === '1,2');
});
