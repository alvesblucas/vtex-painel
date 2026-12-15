import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/_middleware.js';
import { limparCacheUsuarios } from '../functions/_lib/permissoes.js';
import * as rastreio from '../functions/api/pedidos/rastreio.js';
import { criarD1Falso } from './d1-falso.mjs';

const L = 'http://localhost:8788';
const HORA = 3_600_000;
const DIA = 24 * HORA;
const iso = (ms) => new Date(ms).toISOString();

async function pedir(db, rota, { email = 'gestao@exemplo.com' } = {}) {
  const ctx = {
    request: new Request(`${L}${rota}`, { method: 'GET', headers: { Origin: L } }),
    env: { DB: db, DEV_EMAIL: email, SUPER_ADMIN: 'chefe@exemplo.com' },
    data: {}, params: {}, waitUntil: () => {},
  };
  ctx.next = () => rastreio.onRequestGet(ctx);
  const r = await onRequest(ctx);
  return { status: r.status, corpo: await r.json() };
}

async function banco() {
  const db = await criarD1Falso();
  const iu = 'INSERT INTO usuarios (email, nome, perfil, ajustes, admin, ativo) VALUES (?,?,?,?,?,1)';
  await db.prepare(iu).bind('gestao@exemplo.com', 'Gê', 'gestao', null, 0).run();
  await db.prepare(iu).bind('mkt@exemplo.com', 'Mari', 'marketing', null, 0).run();
  return db;
}

async function linha(db, id, extra = {}) {
  const agora = Date.now();
  const l = {
    pedido_id: id, numero_mkt: null, canal: 'Site', nf: '000400001', nf_emissao: iso(agora - 2 * DIA), transportadora: 'Azul Cargo',
    metodo: 'Azul Cargo Standard', estado: 'IN_TRANSIT', estado_rotulo: 'Em trânsito', situacao: 'transito', ultimo_evento: 'Campinas - Em transferência',
    ultimo_evento_em: iso(agora - HORA), previsao: iso(agora + DIA), previsao_original: iso(agora + DIA), entregue_em: null,
    link: 'https://status.ondeestameupedido.com/tracking/x', comprovante: null, historico: JSON.stringify([{ em: iso(agora - HORA), estado: 'Em trânsito', mensagem: 'Campinas' }]),
    encontrado: 1, consultado: iso(agora - 10 * 60_000), finalizado: null, atualizado: iso(agora), ...extra,
  };
  const cols = Object.keys(l);
  await db.prepare(`INSERT INTO rastreio (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map((c) => l[c])).run();
}

async function cenario() {
  const db = await banco();
  const agora = Date.now();
  await linha(db, 'AG-01', { situacao: 'aguardando', estado: 'READY_FOR_SHIPPING', nf_emissao: iso(agora - DIA) });
  await linha(db, 'AG-02', { situacao: 'aguardando', estado: 'NEW', nf_emissao: iso(agora - 3 * DIA) });
  await linha(db, 'TR-01');
  await linha(db, 'TR-ATR', { previsao: iso(agora - HORA) });
  await linha(db, 'SA-01', { situacao: 'saiu', estado: 'TO_BE_DELIVERED' });
  await linha(db, 'PR-01', { situacao: 'problema', estado: 'DELIVERY_FAILED' });
  await linha(db, 'EN-HOJE', { situacao: 'entregue', estado: 'DELIVERED', entregue_em: iso(agora - 60_000), previsao_original: iso(agora - 2 * DIA), finalizado: iso(agora) });
  await linha(db, 'EN-VELHO', { situacao: 'entregue', estado: 'DELIVERED', entregue_em: iso(agora - 5 * DIA), finalizado: iso(agora - 5 * DIA) });
  await linha(db, 'PVL-1682190785653-01', { canal: 'Panvel', numero_mkt: '9988776655', nf: '000403581' });
  return db;
}

beforeEach(() => limparCacheUsuarios());

test('sem a aba pedidos: 403', async () => {
  const db = await banco();
  assert.equal((await pedir(db, '/api/pedidos/rastreio', { email: 'mkt@exemplo.com' })).status, 403);
});

test('contagens: atrasado só não entregue; entregue hoje com atraso conta só em entregues_hoje', async () => {
  const db = await cenario();
  const { status, corpo } = await pedir(db, '/api/pedidos/rastreio');
  assert.equal(status, 200);
  assert.deepEqual(corpo.contagem, { aguardando: 2, transito: 3, saiu: 1, atrasado: 1, problema: 1, entregues_hoje: 1, alerta: 2 });
  const ids = corpo.pedidos.map((p) => p.pedido_id);
  assert.ok(!ids.includes('EN-VELHO'));
  assert.ok(ids.includes('EN-HOJE'));
  assert.deepEqual(ids.slice(0, 2), ['AG-02', 'AG-01'], 'aguardando do mais antigo para o mais novo');
  const hoje = corpo.pedidos.find((p) => p.pedido_id === 'EN-HOJE');
  assert.equal(hoje.entregue_com_atraso, true);
  assert.equal(hoje.atrasado, false);
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'TR-ATR').atrasado, true);
  const ag = corpo.pedidos.find((p) => p.pedido_id === 'AG-02');
  assert.equal(typeof ag.horas_uteis, 'number');
  assert.ok(ag.horas_uteis > 0);
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'TR-01').horas_uteis, null);
  const permitidos = ['pedido_id', 'canal', 'transportadora', 'nf', 'situacao', 'rotulo', 'ultimo_evento', 'ultimo_evento_em', 'previsao', 'atrasado', 'entregue_com_atraso', 'nf_emissao', 'consultado', 'horas_uteis', 'fonte', 'be', 'coletado_em', 'devolucao'];
  for (const p of corpo.pedidos) assert.deepEqual(Object.keys(p).sort(), [...permitidos].sort());
  assert.ok('atualizado' in corpo);
});

test('busca por pedido exato, prefixo, número do marketplace e NF com ou sem zeros', async () => {
  const db = await cenario();
  const achar = async (q) => (await pedir(db, `/api/pedidos/rastreio?q=${encodeURIComponent(q)}`)).corpo.resultados.map((r) => r.pedido_id);
  assert.deepEqual(await achar('PVL-1682190785653-01'), ['PVL-1682190785653-01']);
  assert.deepEqual(await achar('PVL-1682'), ['PVL-1682190785653-01']);
  assert.deepEqual(await achar('88776'), ['PVL-1682190785653-01']);
  assert.deepEqual(await achar('000403581'), ['PVL-1682190785653-01']);
  assert.deepEqual(await achar('403581'), ['PVL-1682190785653-01']);
  assert.deepEqual(await achar(' en-velho '), ['EN-VELHO'], 'busca ignora espaços e caixa');
  const r = (await pedir(db, '/api/pedidos/rastreio?q=PVL-1682190785653-01')).corpo.resultados[0];
  assert.equal(r.link, 'https://status.ondeestameupedido.com/tracking/x');
  assert.equal(r.metodo, 'Azul Cargo Standard');
  assert.deepEqual(r.historico, [{ em: r.historico[0].em, estado: 'Em trânsito', mensagem: 'Campinas' }]);
});

test('busca curta ou com curinga/aspas não devolve nada', async () => {
  const db = await cenario();
  for (const q of ['%', "'", '12', '____', '%%%%', "' OR 1=1 --"]) {
    const { status, corpo } = await pedir(db, `/api/pedidos/rastreio?q=${encodeURIComponent(q)}`);
    assert.equal(status, 200);
    assert.deepEqual(corpo.resultados, [], q);
  }
});

test('contagem.alerta: pedido em problema e atrasado conta uma vez', async () => {
  const db = await banco();
  const agora = Date.now();
  await linha(db, 'PB-01', { situacao: 'problema', previsao: iso(agora - DIA) });
  await linha(db, 'AT-01', { previsao: iso(agora - DIA) });
  const { corpo } = await pedir(db, '/api/pedidos/rastreio');
  assert.equal(corpo.contagem.atrasado, 2);
  assert.equal(corpo.contagem.problema, 1);
  assert.equal(corpo.contagem.alerta, 2);
});

// ---------- Bisturi Express ----------
import { rastreioResumo, rastreioBusca } from '../functions/_lib/consultas.js';

const AGORA_BE = Date.parse('2026-12-12T12:00:00Z');
async function cenarioBE() {
  const db = await banco();
  const be = (id, extra) => linha(db, id, {
    transportadora: 'Bisturi Express NIT', metodo: 'Bisturi Express NIT', estado: 'em_entrega', estado_rotulo: 'Em entrega',
    situacao: 'transito', ultimo_evento: null, ultimo_evento_em: null, historico: '[]', fonte: 'bisturi_express',
    link: 'https://rastreamento.bisturi.com.br/#/tracking/1', nf_emissao: '2026-12-08T13:00:00Z',
    previsao: '2026-12-09T19:00:00Z', previsao_original: '2026-12-09T19:00:00Z', noites_sem_baixa: 0, ...extra,
  });
  await be('BE-0', {});
  await be('BE-1', { noites_sem_baixa: 1 });
  await be('BE-2', { noites_sem_baixa: 2 });
  const baixa = (em) => ({ situacao: 'entregue', estado: 'entregue', estado_rotulo: 'Entregue', entregue_em: em, finalizado: em,
    ultimo_evento: 'Baixa no Winthor', ultimo_evento_em: em, historico: JSON.stringify([{ em, estado: 'entregue', mensagem: 'Baixa no Winthor' }]) });
  await be('BE-E11', baixa('2026-12-11T23:03:00Z'));
  await be('BE-E10', baixa('2026-12-10T23:03:00Z'));
  await linha(db, 'IP-ATR', { previsao: '2026-12-11T19:00:00Z' });
  return db;
}

test('resumo com Bisturi Express: noites mandam no atrasado, baixa do último lote conta como de hoje', async () => {
  const db = await cenarioBE();
  const { contagem, pedidos } = await rastreioResumo(db, AGORA_BE, -3, rastreio.REGRAS);
  assert.equal(contagem.transito, 4);
  assert.equal(contagem.atrasado, 2);
  assert.equal(contagem.alerta, 2);
  assert.equal(contagem.entregues_hoje, 1);
  const p = Object.fromEntries(pedidos.map((x) => [x.pedido_id, x]));
  assert.equal(p['IP-ATR'].atrasado, true);
  assert.equal(p['IP-ATR'].be, null);
  assert.equal(p['BE-2'].atrasado, true);
  assert.equal(p['BE-2'].be, 'atrasado');
  assert.equal(p['BE-1'].be, 'sem_baixa');
  assert.equal(p['BE-1'].rotulo, 'Sem baixa');
  assert.equal(p['BE-0'].atrasado, false);
  assert.equal(p['BE-0'].rotulo, 'Em entrega');
  assert.equal(p['BE-0'].fonte, 'bisturi_express');
  assert.equal(p['BE-E11'].entregue_com_atraso, false);
  assert.ok(!('BE-E10' in p));
});

test('busca de um Bisturi Express traz be, fonte, link e a baixa no histórico', async () => {
  const db = await cenarioBE();
  const [r] = await rastreioBusca(db, 'BE-E11', AGORA_BE, rastreio.REGRAS, -3);
  assert.equal(r.be, 'entregue');
  assert.equal(r.fonte, 'bisturi_express');
  assert.equal(r.link, 'https://rastreamento.bisturi.com.br/#/tracking/1');
  assert.equal(r.historico[0].mensagem, 'Baixa no Winthor');
  assert.equal(r.entregue_com_atraso, false);
});

test('entregue só pela API ontem não conta como entregue hoje', async () => {
  const db = await banco();
  await linha(db, 'BE-API', { transportadora: 'Bisturi Express NIT', fonte: 'bisturi_express', situacao: 'entregue', estado: 'entregue',
    entregue_em: '2026-12-11T15:00:00.000Z', finalizado: '2026-12-11T16:00:00.000Z', previsao: '2026-12-11T19:00:00Z', nf_emissao: '2026-12-10T13:00:00Z',
    historico: JSON.stringify([{ em: '2026-12-11T15:00:00.000Z', estado: 'entregue', mensagem: 'Entregue (Bisturi Express)' }]) });
  const { contagem, pedidos } = await rastreioResumo(db, AGORA_BE, -3, rastreio.REGRAS);
  assert.equal(contagem.entregues_hoje, 0);
  assert.equal(pedidos.length, 0);
});

test('devolução: total aparece como Devolvido por 7 dias, fora das contagens; parcial conta normal com a marca; busca acha sempre', async () => {
  const db = await banco();
  const agora = Date.now();
  const dev = (id, tipo, detectado) => db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)').bind(id, tipo, 100, 50, detectado, iso(agora)).run();
  await linha(db, 'DV-NOVO', { situacao: 'aguardando', estado: 'LABEL_CREATED', previsao: iso(agora - DIA) });
  await dev('DV-NOVO', 'total', iso(agora - 2 * DIA));
  await linha(db, 'DV-VELHO', { situacao: 'aguardando', estado: 'LABEL_CREATED', nf_emissao: iso(agora - 12 * DIA) });
  await dev('DV-VELHO', 'total', iso(agora - 8 * DIA));
  await linha(db, 'DV-BE', { fonte: 'bisturi_express', situacao: 'transito', estado: 'em_entrega', noites_sem_baixa: 3, previsao: iso(agora - 3 * DIA) });
  await dev('DV-BE', 'total', iso(agora - DIA));
  await linha(db, 'PA-1', { situacao: 'aguardando', estado: 'LABEL_CREATED' });
  await dev('PA-1', 'parcial', iso(agora - DIA));
  await linha(db, 'SEM', { situacao: 'aguardando', estado: 'NEW' });
  await dev('SEM', null, null);
  const { corpo } = await pedir(db, '/api/pedidos/rastreio');
  assert.deepEqual(corpo.contagem, { aguardando: 2, transito: 0, saiu: 0, atrasado: 0, problema: 0, entregues_hoje: 0, alerta: 0 });
  const ids = corpo.pedidos.map((p) => p.pedido_id);
  assert.ok(!ids.includes('DV-VELHO'));
  assert.deepEqual(ids.slice(-2).sort(), ['DV-BE', 'DV-NOVO'], 'devolvidos no fim');
  const p = Object.fromEntries(corpo.pedidos.map((x) => [x.pedido_id, x]));
  for (const id of ['DV-NOVO', 'DV-BE']) {
    assert.equal(p[id].situacao, 'devolvido', id);
    assert.equal(p[id].rotulo, 'Devolvido', id);
    assert.equal(p[id].atrasado, false, id);
    assert.equal(p[id].be, null, id);
    assert.equal(p[id].devolucao, 'total', id);
  }
  assert.equal(p['PA-1'].devolucao, 'parcial');
  assert.equal(p['PA-1'].situacao, 'aguardando');
  assert.equal(p.SEM.devolucao, null);
  const busca = await pedir(db, '/api/pedidos/rastreio?q=DV-VELHO');
  assert.equal(busca.corpo.resultados[0].rotulo, 'Devolvido');
  assert.equal(busca.corpo.resultados[0].situacao, 'devolvido');
  assert.equal(busca.corpo.resultados[0].devolucao, 'total');
});

test('devolução total com rastreio em problema não conta no alerta', async () => {
  const db = await banco();
  const agora = Date.now();
  await linha(db, 'DV-PR', { situacao: 'problema', estado: 'DELIVERY_FAILED' });
  await db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)').bind('DV-PR', 'total', 1, 1, iso(agora), iso(agora)).run();
  const { corpo } = await pedir(db, '/api/pedidos/rastreio');
  assert.equal(corpo.contagem.alerta, 0);
  assert.equal(corpo.contagem.problema, 0);
});

test('NF do despacho quando o rastreio não traz (Amazon, Raia, Magalu): na lista e na busca, inclusive 2 notas', async () => {
  const db = await banco();
  const agora = Date.now();
  await linha(db, 'MZN-701-1_DBA', { canal: 'Amazon', nf: null, situacao: 'aguardando', estado: 'PENDING', fonte: 'amazon' });
  await linha(db, 'RDM-2', { canal: 'Drogasil/Raia', nf: null, fonte: 'raia' });
  const h = 'INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado, nf) VALUES (?,?,?,?,?,?,?,?,?)';
  await db.prepare(h).bind('MZN-701-1_DBA', 'Amazon', '2026-12-15', iso(agora), iso(agora), iso(agora + DIA), 'marketplace', iso(agora), '404968').run();
  await db.prepare(h).bind('RDM-2', 'Drogasil/Raia', '2026-12-15', iso(agora), iso(agora), iso(agora + DIA), 'regra', iso(agora), '404970, 404971').run();
  const lista = (await pedir(db, '/api/pedidos/rastreio')).corpo.pedidos;
  assert.equal(lista.find((p) => p.pedido_id === 'MZN-701-1_DBA').nf, '404968');
  const achar = async (q) => (await pedir(db, `/api/pedidos/rastreio?q=${encodeURIComponent(q)}`)).corpo.resultados.map((r) => [r.pedido_id, r.nf]);
  assert.deepEqual(await achar('404968'), [['MZN-701-1_DBA', '404968']]);
  assert.deepEqual(await achar('000404971'), [['RDM-2', '404970, 404971']]);
});
