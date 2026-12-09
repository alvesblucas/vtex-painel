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
  const permitidos = ['pedido_id', 'canal', 'transportadora', 'nf', 'situacao', 'rotulo', 'ultimo_evento', 'ultimo_evento_em', 'previsao', 'atrasado', 'entregue_com_atraso', 'nf_emissao', 'consultado', 'horas_uteis'];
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
