import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarMagalu, DESCONECTADA } from '../coletores/magalu.mjs';

const resposta = (status, corpo, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => corpo, text: async () => JSON.stringify(corpo),
});
const TOKEN = () => resposta(200, { access_token: 'SEGREDO-ACESSO-1', expires_in: 7200, refresh_token: 'SEGREDO-REFRESH-NOVO' });

function montar(respostas, { refresh = 'SEGREDO-REFRESH-VELHO', gravar, relogio } = {}) {
  const ordem = [];
  const chamadas = [];
  const gravados = [];
  const f = async (url, opcoes = {}) => {
    const u = new URL(url);
    chamadas.push({ url: u, opcoes });
    ordem.push(`${opcoes.method ?? 'GET'} ${u.host}${u.pathname}`);
    const r = respostas.shift();
    if (!r) throw new Error('sem resposta');
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(u) : r;
  };
  const esperas = [];
  const magalu = criarMagalu({
    clientId: 'SEGREDO-CLIENT-ID', clientSecret: 'SEGREDO-CLIENT-SECRET',
    lerRefresh: async () => refresh,
    gravarRefresh: gravar ?? (async (v) => { ordem.push('gravarRefresh'); gravados.push(v); }),
    fetch: f, esperar: async (ms) => { esperas.push(ms); }, ...(relogio ? { relogio } : {}),
  });
  return { magalu, chamadas, ordem, gravados, esperas };
}
const semSegredo = (texto) => assert.ok(!/SEGREDO-/.test(String(texto)), `vazou segredo: ${texto}`);
const ent = (code, purchased_at) => ({ id: code, code, purchased_at });

test('entrar renova uma vez e grava o refresh novo antes de qualquer GET', async () => {
  const { magalu, ordem, gravados, chamadas } = montar([TOKEN(), resposta(200, { results: [] })]);
  await magalu.entrar();
  await magalu.historico('x');
  assert.deepEqual(ordem, ['POST id.magalu.com/oauth/token', 'gravarRefresh', 'GET api.magalu.com/seller/v1/deliveries/x/histories']);
  assert.deepEqual(gravados, ['SEGREDO-REFRESH-NOVO']);
  const corpo = new URLSearchParams(chamadas[0].opcoes.body);
  assert.equal(corpo.get('grant_type'), 'refresh_token');
  assert.equal(corpo.get('refresh_token'), 'SEGREDO-REFRESH-VELHO');
  assert.equal(chamadas[1].opcoes.headers.Authorization, 'Bearer SEGREDO-ACESSO-1');
});

test('falha ao gravar o refresh novo: erro explícito e nenhum GET', async () => {
  const { magalu, chamadas } = montar([TOKEN()], { gravar: async () => { throw new Error('D1 HTTP 500 SEGREDO-REFRESH-NOVO'); } });
  await assert.rejects(magalu.entrar(), (e) => {
    assert.match(e.message, /pode ser preciso autorizar de novo/);
    semSegredo(e.message);
    return true;
  });
  assert.equal(chamadas.length, 1);
});

test('invalid_grant ou sem refresh guardado: Magalu desconectada', async () => {
  const eco = resposta(400, { error: 'invalid_grant', error_description: 'grant SEGREDO-REFRESH-VELHO SEGREDO-CLIENT-SECRET' });
  const { magalu } = montar([eco]);
  await assert.rejects(magalu.entrar(), (e) => {
    assert.equal(e.desconectada, true);
    assert.equal(e.message, DESCONECTADA);
    semSegredo(e.message);
    return true;
  });
  const sem = montar([], { refresh: null });
  await assert.rejects(sem.magalu.entrar(), (e) => e.desconectada === true && e.message === DESCONECTADA);
  assert.equal(DESCONECTADA, 'Magalu desconectada: a responsável legal precisa autorizar de novo (ver README)');
});

test('outro erro do token não vaza segredo', async () => {
  const { magalu } = montar([resposta(500, { msg: 'SEGREDO-CLIENT-SECRET' }), resposta(500, {}), resposta(500, {})]);
  await assert.rejects(magalu.entrar(), (e) => {
    semSegredo(e.message);
    assert.ok(!e.desconectada);
    return true;
  });
});

test('GET: 429 respeita Retry-After, 5xx e timeout repetem, 3 tentativas no total', async () => {
  const a = montar([TOKEN(), resposta(429, {}, { 'retry-after': '1' }), resposta(200, { results: [{ description: 'x', created_at: 'y' }] })]);
  await a.magalu.entrar();
  assert.equal((await a.magalu.historico('x')).length, 1);
  assert.deepEqual(a.esperas, [1000]);
  const b = montar([TOKEN(), resposta(500, {}), new Error('timeout'), resposta(200, { results: [] })]);
  await b.magalu.entrar();
  assert.deepEqual(await b.magalu.historico('x'), []);
  const c = montar([TOKEN(), resposta(500, {}), resposta(502, {}), resposta(503, {})]);
  await c.magalu.entrar();
  await assert.rejects(c.magalu.historico('x'), /503/);
  for (const ch of [...a.chamadas, ...b.chamadas, ...c.chamadas]) assert.ok(['id.magalu.com', 'api.magalu.com'].includes(ch.url.host));
});

test('entregas pagina de 50 em 50 e para quando a página inteira é mais velha que desdeIso', async () => {
  const pag = (offset, itens, temProxima = true) => resposta(200, { meta: { page: { limit: 50, offset }, links: temProxima ? { next: `?_offset=${offset + 50}&limit=50` } : {} }, results: itens });
  const { magalu, chamadas } = montar([TOKEN(),
    pag(0, [ent('a', '2026-12-11T10:00:00Z'), ent('b', '2026-12-10T10:00:00Z')]),
    pag(50, [ent('c', '2026-11-30T10:00:00Z'), ent('d', '2026-11-10T10:00:00Z')]),
    pag(100, [ent('e', '2026-11-05T10:00:00Z')]),
  ]);
  await magalu.entrar();
  const r = await magalu.entregas({ desdeIso: '2026-11-21T00:00:00Z' });
  assert.deepEqual(r.map((e) => e.code), ['a', 'b', 'c', 'd']);
  const gets = chamadas.filter((c) => c.url.pathname === '/seller/v1/deliveries');
  assert.deepEqual(gets.map((c) => c.url.searchParams.get('_offset')), ['0', '50', '100']);
  assert.ok(gets.every((c) => c.url.searchParams.get('_limit') === '50'));
});

test('entregas para sem links.next e sem resultados', async () => {
  const { magalu } = montar([TOKEN(), resposta(200, { meta: { links: {} }, results: [ent('a', '2026-12-11T10:00:00Z')] })]);
  await magalu.entrar();
  assert.equal((await magalu.entregas({ desdeIso: '2026-11-21T00:00:00Z' })).length, 1);
});

test('entregas com orçamento esgotado devolve o parcial', async () => {
  let t = 0;
  const pag = resposta(200, { meta: { links: { next: '?_offset=50' } }, results: [ent('a', '2026-12-11T10:00:00Z')] });
  const { magalu } = montar([TOKEN(), pag], { relogio: () => (t += 1000) });
  await magalu.entrar();
  await assert.rejects(magalu.entregas({ desdeIso: '2026-11-21T00:00:00Z', prazoMs: 1500 }), (e) => e.esgotado === true && e.parcial.length === 1);
});

test('entrar: banco sem gravação para ANTES de renovar o token (conexão preservada)', async () => {
  const { SEM_GRAVACAO } = await import('../coletores/magalu.mjs');
  const chamadas = [];
  const ordem = [];
  const base = {
    clientId: 'SEGREDO-CLIENT-ID', clientSecret: 'SEGREDO-CLIENT-SECRET',
    lerRefresh: async () => 'r1',
    gravarRefresh: async () => { ordem.push('gravarRefresh'); },
    fetch: async (url) => { chamadas.push(url); return TOKEN(); },
  };
  const falha = criarMagalu({ ...base, testarGravacao: async () => { ordem.push('teste'); throw new Error('D1 HTTP 400: too many rows written'); } });
  await assert.rejects(falha.entrar(), (e) => e.message === SEM_GRAVACAO && !e.desconectada);
  assert.deepEqual(ordem, ['teste']);
  assert.equal(chamadas.length, 0);

  const ok = criarMagalu({ ...base, testarGravacao: async () => { ordem.push('teste-ok'); } });
  await ok.entrar();
  assert.deepEqual(ordem, ['teste', 'teste-ok', 'gravarRefresh']);
  assert.equal(chamadas.length, 1);
});
