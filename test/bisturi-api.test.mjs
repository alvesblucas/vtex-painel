import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { criarBisturiApi, eventosDaApi, aplicarApi, codigoDoLink } from '../coletores/bisturi-api.mjs';

const RESP = JSON.parse(readFileSync(new URL('./fixtures/be-api-69343776.json', import.meta.url), 'utf8'));
const F = -3;
const AGORA = '2026-12-14T18:00:00.000Z';
const resp = (status) => ({ ...structuredClone(RESP), status });
const LINHA = {
  pedido_id: '1683201043633-01', situacao: 'transito', estado: 'em_entrega', estado_rotulo: 'Em entrega', coletado_em: null,
  entregue_em: null, finalizado: null, historico: '[]', ultimo_evento: null, ultimo_evento_em: null,
};

test('eventosDaApi lê só orderWeb e status, no horário local', () => {
  const e = eventosDaApi(structuredClone(RESP), F);
  assert.equal(e.orderWeb, '1683201043633-01');
  assert.equal(e.despachado_em, '2026-12-14T11:46:26.000Z');
  assert.equal(e.entregue_dia, '2026-12-14');
  assert.equal(e.eventos.find((x) => x.mensagem === 'Faturado').em, '2026-12-14T10:59:00.000Z');
  assert.equal(e.eventos.find((x) => x.mensagem === 'Pedido realizado').em, '2026-12-13T16:05:00.000Z');
  assert.deepEqual(e.eventos.map((x) => x.mensagem), ['Entregue (Bisturi Express)', 'Saiu para entrega', 'Faturado', 'Pedido realizado']);
  assert.deepEqual(e.semRegra, []);
  const texto = JSON.stringify(e);
  assert.ok(!/customer|amount/i.test(texto));
});

test('status desconhecido vai a semRegra e ao histórico com o texto original', () => {
  const e = eventosDaApi(resp([{ status: 'EXTRAVIADO', date: '2026-12-14T15:00:00.000Z', hour: null, minute: null }]), F);
  assert.deepEqual(e.semRegra, ['EXTRAVIADO']);
  assert.equal(e.eventos[0].mensagem, 'EXTRAVIADO');
  assert.equal(e.despachado_em, null);
  assert.equal(e.entregue_dia, null);
});

test('codigoDoLink', () => {
  assert.equal(codigoDoLink('https://rastreamento.bisturi.com.br/#/tracking/69343776'), '69343776');
  assert.equal(codigoDoLink(null), null);
  assert.equal(codigoDoLink('https://exemplo.com/x'), null);
});

test('aplicarApi: despachado vira saiu com a hora', () => {
  const ev = eventosDaApi(resp(RESP.status.slice(1)), F);
  const l = aplicarApi({ ...LINHA }, ev, AGORA, F);
  assert.equal(l.situacao, 'saiu');
  assert.equal(l.estado, 'saiu');
  assert.equal(l.estado_rotulo, 'Saiu para entrega');
  assert.equal(l.coletado_em, '2026-12-14T11:46:26.000Z');
  assert.equal(l.finalizado, null);
  assert.equal(l.ultimo_evento, 'Saiu para entrega');
  assert.equal(JSON.parse(l.historico).length, 3);
});

test('aplicarApi: só faturado vira aguardando saída, situação mantida', () => {
  const ev = eventosDaApi(resp(RESP.status.slice(2)), F);
  const l = aplicarApi({ ...LINHA }, ev, AGORA, F);
  assert.equal(l.situacao, 'transito');
  assert.equal(l.estado, 'aguardando_saida');
  assert.equal(l.estado_rotulo, 'Aguardando saída');
});

test('aplicarApi: entregue fecha a linha ao meio-dia local', () => {
  const l = aplicarApi({ ...LINHA }, eventosDaApi(structuredClone(RESP), F), AGORA, F);
  assert.equal(l.situacao, 'entregue');
  assert.equal(l.estado, 'entregue');
  assert.equal(l.entregue_em, '2026-12-14T15:00:00.000Z');
  assert.equal(l.finalizado, AGORA);
  assert.equal(l.coletado_em, '2026-12-14T11:46:26.000Z');
});

test('aplicarApi: entregue pela VTEX não volta atrás e mantém a hora da VTEX', () => {
  const vtex = { ...LINHA, situacao: 'entregue', estado: 'entregue', estado_rotulo: 'Entregue', entregue_em: '2026-12-14T23:03:00Z',
    finalizado: '2026-12-14T23:40:00.000Z', historico: JSON.stringify([{ em: '2026-12-14T23:03:00Z', estado: 'entregue', mensagem: 'Baixa no Winthor' }]) };
  const l = aplicarApi(vtex, eventosDaApi(resp(RESP.status.slice(1)), F), AGORA, F);
  assert.equal(l.situacao, 'entregue');
  assert.equal(l.entregue_em, '2026-12-14T23:03:00Z');
  assert.equal(l.finalizado, '2026-12-14T23:40:00.000Z');
  const h = JSON.parse(l.historico);
  assert.equal(h[0].mensagem, 'Baixa no Winthor');
  assert.equal(h.length, 4);
});

test('aplicarApi: histórico sem repetir e até 20', () => {
  const ev = eventosDaApi(structuredClone(RESP), F);
  const uma = aplicarApi({ ...LINHA }, ev, AGORA, F);
  const duas = aplicarApi(uma, ev, AGORA, F);
  assert.equal(JSON.parse(duas.historico).length, 4);
  const muitos = Array.from({ length: 30 }, (_, i) => ({ em: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 3_600_000).toISOString(), estado: 'x', mensagem: `m${i}` }));
  assert.equal(JSON.parse(aplicarApi({ ...LINHA, historico: JSON.stringify(muitos) }, ev, AGORA, F).historico).length, 20);
});

test('aplicarApi: cancelado fica como está', () => {
  const c = { ...LINHA, situacao: 'cancelado', estado: 'cancelado', finalizado: AGORA };
  assert.deepEqual(aplicarApi({ ...c }, eventosDaApi(structuredClone(RESP), F), AGORA, F), c);
});

function fetchFalso(respostas) {
  const urls = [];
  const fn = async (url, opcoes) => {
    urls.push(url);
    assert.equal(opcoes?.method ?? 'GET', 'GET');
    const r = respostas.shift();
    if (r instanceof Error) throw r;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.corpo };
  };
  fn.urls = urls;
  return fn;
}

test('cliente: URL, espera entre consultas e 404', async () => {
  const esperas = [];
  const f = fetchFalso([{ status: 200, corpo: RESP }, { status: 404 }, { status: 200, corpo: RESP }]);
  const api = criarBisturiApi({ base: 'https://api.exemplo.com.br/', fetch: f, esperar: async (ms) => esperas.push(ms) });
  assert.equal((await api.consultar('69343776')).orderWeb, '1683201043633-01');
  assert.equal(await api.consultar('1'), null);
  await api.consultar('2');
  assert.deepEqual(esperas, [2000, 2000]);
  assert.equal(f.urls[0], 'https://api.exemplo.com.br/api/v1/order/tracking/69343776');
});

test('cliente: 503, rede e timeout ficam indisponíveis', async () => {
  for (const r of [{ status: 503 }, new TypeError('fetch failed'), Object.assign(new Error('x'), { name: 'TimeoutError' })]) {
    const api = criarBisturiApi({ base: 'https://api.exemplo.com.br', fetch: fetchFalso([r]), esperar: async () => {} });
    await assert.rejects(api.consultar('1'), (e) => e.indisponivel === true);
  }
});
