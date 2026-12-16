import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rodarBisturiExpress, lerArgs } from '../coletores/coletar-bisturi-express.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const FX = JSON.parse(readFileSync(new URL('./fixtures/be-pedidos.json', import.meta.url), 'utf8'));
const cfg = { fusoHoras: -3, canalSite: '1', afiliados: { VNC: 'Venâncio' }, rastreio: { semIntelipost: [], bisturiExpress: {} } };
const DIA = '2026-12-10T12:00:00.000Z'; // 09:00 local: noite a reler = 09/12
const NOITE = '2026-12-10T23:45:00.000Z'; // 20:45 local: noite = 10/12

function vtexFalsa({ pedidos = FX.pedidos, detalhes = {}, falhaLista = false, falham = [] } = {}) {
  const chamadas = [];
  return {
    chamadas,
    async get(caminho) {
      chamadas.push(caminho);
      if (caminho.startsWith('/api/oms/pvt/orders?')) {
        if (falhaLista) throw new Error('GET /api/oms/pvt/orders -> 503');
        return { list: pedidos.map((x) => ({ orderId: x.orderId, creationDate: x.creationDate, affiliateId: x.affiliateId })), paging: { pages: 1 } };
      }
      const id = caminho.split('/').pop();
      if (falham.includes(id)) throw new Error('GET -> 500');
      const p = detalhes[id] ?? pedidos.find((x) => x.orderId === id);
      if (!p) throw new Error('404');
      return structuredClone(p);
    },
  };
}

async function montar({ vtex = vtexFalsa(), linhas = [], noites = [], vistos = [], conf = cfg, bisturiApi = null } = {}) {
  const db = await criarD1Falso();
  for (const l of linhas) {
    db.exec(`INSERT INTO rastreio (pedido_id, canal, situacao, estado, atualizado, encontrado, nf_emissao, previsao, previsao_original, finalizado, historico, fonte, noites_sem_baixa, entregue_em, link, api_consultado)
      VALUES ('${l.pedido_id}', 'Site', '${l.situacao ?? 'transito'}', '${l.estado ?? 'em_entrega'}', '2026-12-09T10:00:00Z', ${l.encontrado ?? 1},
      '${l.nf_emissao ?? '2026-12-09T15:00:00Z'}', '${l.previsao ?? '2026-12-11T02:59:59Z'}', '${l.previsao ?? '2026-12-11T02:59:59Z'}',
      ${l.finalizado ? `'${l.finalizado}'` : 'NULL'}, '${l.historico ?? '[]'}', '${l.fonte ?? 'bisturi_express'}', ${l.noites ?? 0}, ${l.entregue_em ? `'${l.entregue_em}'` : 'NULL'},
      ${l.link === undefined ? 'NULL' : l.link === null ? 'NULL' : `'${l.link}'`}, ${l.api_consultado ? `'${l.api_consultado}'` : 'NULL'})`);
  }
  for (const n of noites) db.exec(`INSERT INTO be_noites (dia, lote, relido) VALUES ('${n}', 1, '2026-12-10T23:40:00Z')`);
  for (const v of vistos) db.exec(`INSERT INTO be_vistos (pedido_id, criado) VALUES ('${v}', '2026-12-09T10:00:00Z')`);
  const logs = [];
  const aplicados = [];
  const deps = {
    vtex, bisturiApi, cfg: conf, log: (m) => logs.push(m), relogio: () => 0,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { aplicados.push(sql); db.exec(sql); },
  };
  return { db, deps, vtex, logs, aplicados };
}
const rodar = (deps, agora, extra = {}) => rodarBisturiExpress({ agoraMs: Date.parse(agora), segredos: [], ...extra }, deps);
const todas = async (db, sql) => (await db.prepare(sql).all()).results.map((r) => ({ ...r }));
const linha = async (db, id) => (await todas(db, `SELECT * FROM rastreio WHERE pedido_id = '${id}'`))[0];
const detalhes = (vtex) => vtex.chamadas.filter((c) => /^\/api\/oms\/pvt\/orders\/[^?]+$/.test(c));

test('lerArgs exige --config', () => {
  assert.deepEqual(lerArgs(['--config', 'x.json']), { config: 'x.json' });
  assert.throws(() => lerArgs([]), /Uso/);
});

test('desligada: log e null, sem VTEX', async () => {
  const { deps, vtex, logs } = await montar({ conf: { ...cfg, rastreio: { semIntelipost: [] } } });
  assert.equal(await rodar(deps, DIA), null);
  assert.deepEqual(logs, ['Bisturi Express desligada (sem rastreio.bisturiExpress na config).']);
  assert.equal(vtex.chamadas.length, 0);
});

test('1ª rodada: grava os BE, separa os outros e registra a noite', async () => {
  const { db, deps, logs, aplicados, vtex } = await montar();
  const r = await rodar(deps, DIA);
  const ids = (await todas(db, "SELECT pedido_id FROM rastreio WHERE fonte = 'bisturi_express' ORDER BY pedido_id")).map((x) => x.pedido_id);
  assert.deepEqual(ids, ['p1', 'p2', 'p5', 'p6', 'p7', 'p8']);
  assert.deepEqual((await todas(db, 'SELECT pedido_id FROM be_vistos ORDER BY pedido_id')).map((x) => x.pedido_id), ['p3', 'p4']);
  assert.deepEqual(await todas(db, 'SELECT dia, lote FROM be_noites'), [{ dia: '2026-12-09', lote: 0 }]);
  assert.equal((await linha(db, 'p1')).canal, 'Venâncio');
  assert.equal(r.novos, 6);
  assert.match(logs.at(-1), /^Bisturi Express: \d+ faturados, 8 abertos, 6 novos BE, 0 relidos, 1 baixas, noite 09\/12 sem lote, \d+ s$/);
  const coleta = (await todas(db, "SELECT ok FROM coletas WHERE fonte = 'bisturi_express'"))[0];
  assert.equal(coleta.ok, 1);
  assert.ok(!aplicados.join('\n').match(/customer|address|api\.bisturi/i));
  assert.ok(vtex.chamadas.every((c) => c.startsWith('/api/oms/pvt/orders')));
});

test('2ª rodada no mesmo horário: nenhum detalhe aberto', async () => {
  const { deps, vtex } = await montar();
  await rodar(deps, DIA);
  vtex.chamadas.length = 0;
  await rodar(deps, DIA);
  assert.equal(detalhes(vtex).length, 0);
});

test('noite com lote: incrementa a aberta, e só uma vez por noite', async () => {
  const p1Aberto = { pedido_id: 'p1', nf_emissao: '2026-12-09T13:00:00Z' };
  const { db, deps } = await montar({ linhas: [p1Aberto, { pedido_id: 'p2' }], vistos: ['p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
  const r = await rodar(deps, NOITE);
  assert.equal(r.lote, true);
  assert.equal((await linha(db, 'p1')).situacao, 'entregue');
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 1);
  assert.deepEqual(await todas(db, 'SELECT dia, lote FROM be_noites'), [{ dia: '2026-12-10', lote: 1 }]);
  await rodar(deps, '2026-12-11T00:30:00.000Z');
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 1);
});

test('noite sem lote: não incrementa', async () => {
  const { db, deps } = await montar({ linhas: [{ pedido_id: 'p2' }], vistos: ['p1', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
  await rodar(deps, NOITE);
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 0);
  assert.deepEqual(await todas(db, 'SELECT dia, lote FROM be_noites'), [{ dia: '2026-12-10', lote: 0 }]);
});

test('releitura cortada: não incrementa nem registra; a próxima conta uma vez (lote visto antes vale)', async () => {
  const p1Aberto = { pedido_id: 'p1', nf_emissao: '2026-12-09T13:00:00Z' };
  const { db, deps } = await montar({ linhas: [p1Aberto, { pedido_id: 'p2' }], vistos: ['p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
  const r = await rodar(deps, NOITE, { releituraMax: 1 });
  assert.equal(r.incompleto, true);
  assert.equal((await linha(db, 'p1')).situacao, 'entregue');
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 0);
  assert.deepEqual(await todas(db, 'SELECT dia FROM be_noites'), []);
  await rodar(deps, '2026-12-10T23:55:00.000Z');
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 1);
  await rodar(deps, '2026-12-11T00:10:00.000Z');
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 1);
});

test('linha de outra fonte: só a Intelipost sem dado é sobrescrita', async () => {
  const { db, deps } = await montar({ linhas: [{ pedido_id: 'p2', fonte: 'intelipost', encontrado: 0, situacao: 'fora' }, { pedido_id: 'p5', fonte: 'raia', situacao: 'transito' }] });
  await rodar(deps, DIA);
  assert.equal((await linha(db, 'p2')).fonte, 'bisturi_express');
  assert.equal((await linha(db, 'p5')).fonte, 'raia');
});

test('BE com NF de mais de 10 dias vai para os vistos', async () => {
  const velho = structuredClone(FX.pedidos.find((x) => x.orderId === 'p2'));
  velho.orderId = 'p9';
  velho.packageAttachment.packages[0].issuanceDate = '2026-11-29T12:00:00Z';
  const { db, deps } = await montar({ vtex: vtexFalsa({ pedidos: [velho] }) });
  await rodar(deps, DIA);
  assert.equal(await linha(db, 'p9'), undefined);
  assert.deepEqual((await todas(db, 'SELECT pedido_id FROM be_vistos')).map((x) => x.pedido_id), ['p9']);
});

test('falha na lista: registra a falha e rejeita', async () => {
  const { db, deps } = await montar({ vtex: vtexFalsa({ falhaLista: true }) });
  await assert.rejects(rodar(deps, DIA), /503/);
  const c = (await todas(db, "SELECT ok, erro FROM coletas WHERE fonte = 'bisturi_express'"))[0];
  assert.equal(c.ok, 0);
});

test('limpeza só da Bisturi Express', async () => {
  const { db, deps } = await montar({ linhas: [
    { pedido_id: 'velhoBE', finalizado: '2026-10-01T00:00:00Z', situacao: 'entregue' },
    { pedido_id: 'velhoMGZ', finalizado: '2026-10-01T00:00:00Z', situacao: 'entregue', fonte: 'magalu' },
  ], vistos: FX.pedidos.map((x) => x.orderId) });
  await rodar(deps, DIA);
  assert.equal(await linha(db, 'velhoBE'), undefined);
  assert.ok(await linha(db, 'velhoMGZ'));
});

// ---------- API própria (Task 2B) ----------
const RESP = JSON.parse(readFileSync(new URL('./fixtures/be-api-69343776.json', import.meta.url), 'utf8'));
const cfgApi = { ...cfg, rastreio: { semIntelipost: [], bisturiExpress: { api: { base: 'https://api.exemplo.com.br', porRodada: 30 } } } };
const link = (n) => `https://rastreamento.bisturi.com.br/#/tracking/${n}`;
function apiFalsa(porCodigo) {
  const chamadas = [];
  return {
    chamadas,
    async consultar(codigo) {
      chamadas.push(codigo);
      const r = porCodigo[codigo];
      if (r instanceof Error) throw r;
      return r === undefined ? null : structuredClone(r);
    },
  };
}
const resposta = (orderWeb, status) => ({ ...structuredClone(RESP), orderWeb, status });
const SAIU = RESP.status.slice(1);
const SO_FATURADO = RESP.status.slice(2);
// Noite 09/12 já relida: a rodada das 9h não relê, só passa pela API. Os pedidos da fixture fora do teste ficam nos vistos.
const semReleitura = { noites: ['2026-12-09'], vistos: FX.pedidos.map((x) => x.orderId) };

test('API: teto por rodada, os sem despacho primeiro', async () => {
  const api = apiFalsa({ 1: resposta('p2', SAIU), 2: resposta('p5', SO_FATURADO), 3: resposta('p7', SO_FATURADO) });
  const { db, deps, logs } = await montar({ ...semReleitura, conf: { ...cfgApi, rastreio: { semIntelipost: [], bisturiExpress: { api: { base: 'https://a.b', porRodada: 2 } } } }, bisturiApi: api,
    linhas: [{ pedido_id: 'p2', link: link(1), situacao: 'saiu', estado: 'saiu' }, { pedido_id: 'p5', link: link(2) }, { pedido_id: 'p7', link: link(3) }] });
  const r = await rodar(deps, DIA);
  assert.deepEqual(api.chamadas.sort(), ['2', '3']);
  assert.deepEqual(r.api, { consultas: 2, ok: 2, ignoradas: 0, parou: false });
  assert.equal((await linha(db, 'p5')).estado, 'aguardando_saida');
  assert.ok((await linha(db, 'p5')).api_consultado);
  assert.match(logs.at(-1), /, API: 2 consultas \(2 ok\)/);
  assert.match(logs.at(-1), /noite 09\/12 já relida/); // releitura feita numa rodada anterior
});

test('API: despachado vira saiu com coletado_em; consultado há 30 min não repete', async () => {
  const api = apiFalsa({ 1: resposta('p2', SAIU), 2: resposta('p5', SAIU) });
  const { db, deps } = await montar({ ...semReleitura, conf: cfgApi, bisturiApi: api,
    linhas: [{ pedido_id: 'p2', link: link(1) }, { pedido_id: 'p5', link: link(2), api_consultado: '2026-12-10T11:30:00.000Z' }] });
  await rodar(deps, DIA);
  assert.deepEqual(api.chamadas, ['1']);
  const l = await linha(db, 'p2');
  assert.equal(l.situacao, 'saiu');
  assert.equal(l.coletado_em, '2026-12-14T11:46:26.000Z');
});

test('API fora do ar: para na 1ª falha, a rodada termina ok', async () => {
  const api = apiFalsa({ 1: Object.assign(new Error('timeout'), { indisponivel: true }), 2: resposta('p5', SAIU) });
  const { db, deps, logs } = await montar({ ...semReleitura, conf: cfgApi, bisturiApi: api,
    linhas: [{ pedido_id: 'p2', link: link(1) }, { pedido_id: 'p5', link: link(2) }] });
  const r = await rodar(deps, DIA);
  assert.equal(api.chamadas.length, 1);
  assert.equal(r.api.parou, true);
  assert.match(logs.at(-1), /API parou: timeout/);
  assert.equal((await todas(db, "SELECT ok FROM coletas WHERE fonte = 'bisturi_express'"))[0].ok, 1);
  assert.equal((await linha(db, 'p5')).estado, 'em_entrega');
});

test('API: resposta de outro pedido não muda a linha', async () => {
  const api = apiFalsa({ 1: resposta('9999999999999-01', SAIU) });
  const { db, deps } = await montar({ ...semReleitura, conf: cfgApi, bisturiApi: api, linhas: [{ pedido_id: 'p2', link: link(1) }] });
  const r = await rodar(deps, DIA);
  assert.equal(r.api.ignoradas, 1);
  const l = await linha(db, 'p2');
  assert.equal(l.situacao, 'transito');
  assert.equal(l.estado, 'em_entrega');
  assert.equal(l.historico, '[]');
});

test('API: sem api na config ou sem link, nenhuma consulta', async () => {
  const api = apiFalsa({ 1: resposta('p2', SAIU) });
  const a = await montar({ ...semReleitura, bisturiApi: api, linhas: [{ pedido_id: 'p2', link: link(1) }] });
  await rodar(a.deps, DIA);
  const b = await montar({ ...semReleitura, conf: cfgApi, bisturiApi: api, linhas: [{ pedido_id: 'p2', link: null }] });
  await rodar(b.deps, DIA);
  assert.deepEqual(api.chamadas, []);
});

test('API: entregue antes do lote fecha a linha e não soma noite', async () => {
  const api = apiFalsa({ 69343894: resposta('p2', RESP.status) });
  const pk = structuredClone(FX.pedidos.find((x) => x.orderId === 'p2'));
  pk.packageAttachment.packages[0].trackingUrl = link(69343894);
  const p1Aberto = { pedido_id: 'p1', nf_emissao: '2026-12-09T13:00:00Z' };
  const { db, deps } = await montar({ vtex: vtexFalsa({ detalhes: { p2: pk } }), conf: cfgApi, bisturiApi: api,
    linhas: [p1Aberto, { pedido_id: 'p2', link: link(69343894) }], vistos: ['p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
  const r = await rodar(deps, NOITE);
  assert.equal(r.lote, true);
  const l = await linha(db, 'p2');
  assert.equal(l.situacao, 'entregue');
  assert.ok(l.finalizado);
  assert.equal(l.noites_sem_baixa, 0);
});

test('releitura da VTEX não apaga o que veio da API', async () => {
  const { db, deps } = await montar({ linhas: [{ pedido_id: 'p2', situacao: 'saiu', estado: 'saiu',
    historico: JSON.stringify([{ em: '2026-12-10T11:46:26.000Z', estado: 'saiu', mensagem: 'Saiu para entrega' }]) }],
    vistos: ['p1', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
  await db.prepare("UPDATE rastreio SET coletado_em = '2026-12-10T11:46:26.000Z', estado_rotulo = 'Saiu para entrega' WHERE pedido_id = 'p2'").run();
  await rodar(deps, NOITE);
  const l = await linha(db, 'p2');
  assert.equal(l.situacao, 'saiu');
  assert.equal(l.coletado_em, '2026-12-10T11:46:26.000Z');
  assert.match(l.historico, /Saiu para entrega/);
});

// ---------- revisão final ----------
test('releitura cortada avança a cada rodada e fecha a noite quando termina', async () => {
  const p1Aberto = { pedido_id: 'p1', nf_emissao: '2026-12-09T13:00:00Z' };
  const { db, deps } = await montar({ linhas: [p1Aberto, { pedido_id: 'p2' }, { pedido_id: 'p7' }], vistos: ['p3', 'p4', 'p5', 'p6', 'p8'] });
  await rodar(deps, '2026-12-10T23:45:00.000Z', { releituraMax: 1 });
  await rodar(deps, '2026-12-10T23:50:00.000Z', { releituraMax: 1 });
  await rodar(deps, '2026-12-10T23:55:00.000Z', { releituraMax: 1 });
  assert.deepEqual(await todas(db, 'SELECT dia, lote FROM be_noites'), [{ dia: '2026-12-10', lote: 1 }]);
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 1);
  assert.equal((await linha(db, 'p7')).noites_sem_baixa, 1);
});

test('pedido que sempre falha na OMS não trava a noite dos outros', async () => {
  const p1Aberto = { pedido_id: 'p1', nf_emissao: '2026-12-09T13:00:00Z' };
  const { db, deps } = await montar({ vtex: vtexFalsa({ falham: ['p2'] }), linhas: [p1Aberto, { pedido_id: 'p2' }, { pedido_id: 'p7' }], vistos: ['p3', 'p4', 'p5', 'p6', 'p8'] });
  await rodar(deps, NOITE);
  assert.deepEqual(await todas(db, 'SELECT dia, lote FROM be_noites'), [{ dia: '2026-12-10', lote: 1 }]);
  assert.equal((await linha(db, 'p7')).noites_sem_baixa, 1);
  assert.equal((await linha(db, 'p2')).noites_sem_baixa, 0);
});

test('API: aguardando saída e nunca consultados na frente; já saiu só a cada 3 h', async () => {
  const api = apiFalsa({});
  const conf = { ...cfgApi, rastreio: { semIntelipost: [], bisturiExpress: { api: { base: 'https://a.b', porRodada: 3 } } } };
  const { deps } = await montar({ ...semReleitura, conf, bisturiApi: api,
    linhas: [
      // em entrega consultado há 5 h (mais antigo de todos), mas atrás dos parados no estoque e dos nunca consultados
      { pedido_id: 'p1', link: link(1), api_consultado: '2026-12-10T07:00:00.000Z' },
      { pedido_id: 'p2', link: link(2), situacao: 'saiu', estado: 'saiu', api_consultado: '2026-12-10T10:00:00.000Z' }, // saiu há 2 h: espera
      { pedido_id: 'p3', link: link(3), estado: 'aguardando_saida', api_consultado: '2026-12-10T10:30:00.000Z' },
      { pedido_id: 'p4', link: link(4) }, // nunca consultado
      { pedido_id: 'p5', link: link(5), estado: 'aguardando_saida', api_consultado: '2026-12-10T09:00:00.000Z' },
    ] });
  await rodar(deps, DIA);
  assert.deepEqual(api.chamadas, ['4', '5', '3']);
});

test('API: já saiu volta à fila depois de 3 h', async () => {
  const api = apiFalsa({});
  const { deps } = await montar({ ...semReleitura, conf: cfgApi, bisturiApi: api,
    linhas: [{ pedido_id: 'p2', link: link(2), situacao: 'saiu', estado: 'saiu', api_consultado: '2026-12-10T08:30:00.000Z' }] });
  await rodar(deps, DIA);
  assert.deepEqual(api.chamadas, ['2']);
});

test('API: já saiu consultado há 2 h não repete, mesmo com vaga', async () => {
  const api = apiFalsa({});
  const { deps } = await montar({ ...semReleitura, conf: cfgApi, bisturiApi: api,
    linhas: [{ pedido_id: 'p2', link: link(2), situacao: 'saiu', estado: 'saiu', api_consultado: '2026-12-10T10:00:00.000Z' }] });
  await rodar(deps, DIA);
  assert.deepEqual(api.chamadas, []);
});
