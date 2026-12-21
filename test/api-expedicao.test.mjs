import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/_middleware.js';
import { limparCacheUsuarios } from '../functions/_lib/permissoes.js';
import * as expedicao from '../functions/api/pedidos/expedicao.js';
import { criarD1Falso } from './d1-falso.mjs';

const L = 'http://localhost:8788';
const HORA = 3600000;
const DIA = 24 * HORA;
const iso = (ms) => new Date(ms).toISOString();
const diaLocal = (ms) => new Date(ms - 3 * HORA).toISOString().slice(0, 10);

async function pedir(db, email = 'gestao@exemplo.com', busca = '') {
  const ctx = {
    request: new Request(`${L}/api/pedidos/expedicao${busca}`),
    env: { DB: db, DEV_EMAIL: email, SUPER_ADMIN: 'chefe@exemplo.com' },
    data: {}, params: {}, waitUntil: () => {},
  };
  ctx.next = () => expedicao.onRequestGet(ctx);
  const r = await onRequest(ctx);
  return { status: r.status, corpo: await r.json() };
}

async function banco() {
  const db = await criarD1Falso();
  const iu = 'INSERT INTO usuarios (email, nome, perfil, ajustes, admin, ativo) VALUES (?,?,?,?,?,1)';
  await db.prepare(iu).bind('gestao@exemplo.com', 'Gê', 'gestao', null, 0).run();
  await db.prepare(iu).bind('mkt@exemplo.com', 'Mari', 'marketing', null, 0).run();
  await db.prepare('INSERT INTO coletas (fonte, quando, ok, registros, erro) VALUES (?,?,?,?,?)')
    .bind('despacho', '2026-03-08T03:00:00.000Z', 1, 5, null).run();
  return db;
}
async function aberto(db, id, prazoMs) {
  await db.prepare('INSERT INTO despacho_aberto (pedido_id, marketplace, compra, chegou_vtex, prazo, prazo_fonte, status, chegou_atrasado, avisado, atualizado) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(id, 'AAA', iso(Date.now() - 5 * HORA), iso(Date.now() - 4 * HORA), iso(prazoMs), 'regra', 'handling', 0, '', iso(Date.now())).run();
}
async function hist(db, id, faturadoMs, { prazoMs = faturadoMs + 2 * HORA, nf = null, transportadora = null } = {}) {
  await db.prepare('INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado, folga_min, nf, transportadora) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, 'AAA', diaLocal(faturadoMs), iso(faturadoMs - HORA), iso(faturadoMs - HORA), iso(prazoMs), 'regra', iso(faturadoMs), 0, nf, transportadora).run();
}
async function rastreio(db, id, extra = {}) {
  const l = { pedido_id: id, situacao: 'aguardando', fonte: 'intelipost', atualizado: iso(Date.now()), historico: '[]', ...extra };
  const cols = Object.keys(l);
  await db.prepare(`INSERT INTO rastreio (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...Object.values(l)).run();
}

beforeEach(() => limparCacheUsuarios());

test('marketing sem aba pedidos recebe 403', async () => {
  assert.equal((await pedir(await banco(), 'mkt@exemplo.com')).status, 403);
});

test('aberto e faturado aparecem, faturado vencido não some', async () => {
  const db = await banco();
  await aberto(db, 'A-1', Date.now() + 5 * HORA);
  await hist(db, 'F-1', Date.now() - 2 * DIA);
  await rastreio(db, 'F-1');
  const { status, corpo } = await pedir(db);
  assert.equal(status, 200);
  const etapas = Object.fromEntries(corpo.linhas.map((l) => [l.pedido_id, l.etapa]));
  assert.deepEqual(etapas, { 'A-1': 'a_faturar', 'F-1': 'aguardando' });
  assert.equal(corpo.contagem.pendentes, 2);
  assert.equal(corpo.atualizado, '2026-03-08T03:00:00.000Z');
});

test('janela de 15 dias', async () => {
  const db = await banco();
  await hist(db, 'F-14', Date.now() - 14 * DIA);
  await hist(db, 'F-16', Date.now() - 16 * DIA);
  const { corpo } = await pedir(db);
  assert.deepEqual(corpo.linhas.map((l) => l.pedido_id), ['F-14']);
});

test('nf do histórico, senão do rastreio', async () => {
  const db = await banco();
  await hist(db, 'F-1', Date.now() - HORA, { nf: '404968', transportadora: 'ECTBR' });
  await hist(db, 'F-2', Date.now() - HORA);
  await rastreio(db, 'F-2', { nf: '777', transportadora: 'Transp R' });
  const { corpo } = await pedir(db);
  const por = Object.fromEntries(corpo.linhas.map((l) => [l.pedido_id, l]));
  assert.equal(por['F-1'].nf, '404968');
  assert.equal(por['F-1'].transportadora, 'ECTBR');
  assert.equal(por['F-2'].nf, '777');
  assert.equal(por['F-2'].transportadora, 'Transp R');
});

test('aberto que também está no histórico aparece uma vez só, como a faturar', async () => {
  const db = await banco();
  await aberto(db, 'X-1', Date.now() + 5 * HORA);
  await hist(db, 'X-1', Date.now() - HORA);
  const { corpo } = await pedir(db);
  assert.deepEqual(corpo.linhas.map((l) => [l.pedido_id, l.etapa]), [['X-1', 'a_faturar']]);
});

test('resposta sem campos internos', async () => {
  const db = await banco();
  await hist(db, 'F-1', Date.now() - HORA);
  await rastreio(db, 'F-1', { estado: 'PENDING_PICK_UP' });
  const { corpo } = await pedir(db);
  for (const l of corpo.linhas) {
    for (const k of ['ras_situacao', 'ras_estado', 'fonte', 'historico', 'ras_nf', 'ras_transportadora', 'noites_sem_baixa']) {
      assert.equal(k in l, false, `campo interno ${k}`);
    }
  }
});

test('faturado leva o rastreio: código da VTEX e link do canal quando a VTEX não tem', async () => {
  const db = await banco();
  await hist(db, 'F-1', Date.now() - HORA);
  await db.prepare("UPDATE despacho_historico SET rastreio_codigo = 'AB1' WHERE pedido_id = 'F-1'").run();
  await rastreio(db, 'F-1', { link: 'https://status.ondeestameupedido.com/x' });
  const { corpo } = await pedir(db);
  const l = corpo.linhas.find((x) => x.pedido_id === 'F-1');
  assert.deepEqual(l.rastreio, { codigo: 'AB1', link: 'https://status.ondeestameupedido.com/x' });
});

test('faturado Amazon leva o código e o link do rastreio do canal', async () => {
  const db = await banco();
  await hist(db, 'MZN-1_DBA', Date.now() - HORA);
  await rastreio(db, 'MZN-1_DBA', { fonte: 'amazon', codigo: 'TBR1', link: 'https://sellercentral.amazon.com.br/orders-v3/order/1' });
  const { corpo } = await pedir(db);
  const l = corpo.linhas.find((x) => x.pedido_id === 'MZN-1_DBA');
  assert.deepEqual(l.rastreio, { codigo: 'TBR1', link: 'https://sellercentral.amazon.com.br/orders-v3/order/1' });
});

test('?desde igual à última coleta responde só mudou:false; diferente devolve a lista', async () => {
  const db = await banco();
  await aberto(db, 'A-1', Date.now() + 5 * HORA);
  const igual = await pedir(db, undefined, '?desde=' + encodeURIComponent('2026-03-08T03:00:00.000Z'));
  assert.equal(igual.status, 200);
  assert.deepEqual(igual.corpo, { mudou: false, atualizado: '2026-03-08T03:00:00.000Z' });
  const outro = await pedir(db, undefined, '?desde=2026-03-08T02:55:00.000Z');
  assert.equal(outro.corpo.linhas.length, 1);
  assert.equal(outro.corpo.atualizado, '2026-03-08T03:00:00.000Z');
});

test('?desde sem permissão continua 403', async () => {
  assert.equal((await pedir(await banco(), 'mkt@exemplo.com', '?desde=x')).status, 403);
});
