import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/_middleware.js';
import { limparCacheUsuarios } from '../functions/_lib/permissoes.js';
import * as lista from '../functions/api/pedidos/site.js';
import * as contagem from '../functions/api/pedidos/site/contagem.js';
import * as conferido from '../functions/api/pedidos/site/conferido.js';
import { criarD1Falso } from './d1-falso.mjs';

const L = 'http://localhost:8788';

async function pedir(db, rota, handler, { email = 'gestao@exemplo.com', metodo = 'GET', corpo, origem = L, env = {} } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (origem) headers.Origin = origem;
  const ctx = {
    request: new Request(`${L}${rota}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) }),
    env: { DB: db, DEV_EMAIL: email, SUPER_ADMIN: 'chefe@exemplo.com', ...env },
    data: {},
    params: {},
    waitUntil: () => {},
  };
  ctx.next = () => (metodo === 'GET' ? handler.onRequestGet(ctx) : handler.onRequestPost(ctx));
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
async function caso(db, id, tipo, { etapa = '', horas = null, grupo = null, minutos = null, desde = '2026-12-08T12:00:00.000Z', frete = null } = {}) {
  await db.prepare('INSERT INTO site_casos (pedido_id, tipo, etapa, horas, desde, frete, grupo, minutos, atualizado) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, tipo, etapa, horas, desde, frete, grupo, minutos, '2026-12-08T15:00:00.000Z').run();
}
const conferir = (db, chave) => db.prepare('INSERT INTO site_conferidos (chave, quem, quando) VALUES (?,?,?)')
  .bind(chave, 'gestao@exemplo.com', '2026-12-08T14:10:00.000Z').run();

beforeEach(() => limparCacheUsuarios());

test('sem a aba pedidos: 403 nas três rotas', async () => {
  const db = await banco();
  const o = { email: 'mkt@exemplo.com' };
  assert.equal((await pedir(db, '/api/pedidos/site', lista, o)).status, 403);
  assert.equal((await pedir(db, '/api/pedidos/site/contagem', contagem, o)).status, 403);
  assert.equal((await pedir(db, '/api/pedidos/site/conferido', conferido, { ...o, metodo: 'POST', corpo: { chave: 'A-01:handling', conferido: true } })).status, 403);
});

test('lista separa casos e duplicados agrupados; contagem ignora conferidos', async () => {
  const db = await banco();
  await caso(db, 'T-01', 'travado', { etapa: 'handling', horas: 7 });
  await caso(db, 'T-02', 'travado', { etapa: 'ready-for-handling', horas: 2 });
  await caso(db, 'S-01', 'sem_rastreio', { etapa: 'invoiced', horas: 4, frete: 'Jadlog' });
  for (const id of ['D-01', 'D-02', 'D-03']) await caso(db, id, 'duplicado', { grupo: 'D-01+D-02+D-03', minutos: 180 });
  await conferir(db, 'T-02:ready-for-handling');
  const { status, corpo } = await pedir(db, '/api/pedidos/site', lista);
  assert.equal(status, 200);
  assert.deepEqual(corpo.casos.map((c) => c.pedido_id), ['T-01', 'S-01', 'T-02']);
  assert.equal(corpo.casos[0].rotulo, 'Em manuseio (separação/NF)');
  assert.equal(corpo.casos[0].chave, 'T-01:handling');
  assert.equal(corpo.casos[2].conferido.quem, 'gestao@exemplo.com');
  assert.equal(corpo.duplicados.length, 1);
  assert.deepEqual(corpo.duplicados[0].pedidos, ['D-01', 'D-02', 'D-03']);
  assert.equal(corpo.duplicados[0].chave, 'dup:D-01+D-02+D-03');
  assert.equal(corpo.duplicados[0].minutos, 180);
  assert.deepEqual(corpo.contagem, { travado: 1, sem_rastreio: 1, duplicado: 1 });
  assert.equal((await pedir(db, '/api/pedidos/site/contagem', contagem)).corpo.total, 3);
});

test('conferido do travado não vale se a etapa mudou', async () => {
  const db = await banco();
  await caso(db, '1-01', 'travado', { etapa: 'handling', horas: 7 });
  await conferir(db, '1-01:ready-for-handling');
  const { corpo } = await pedir(db, '/api/pedidos/site', lista);
  assert.equal(corpo.casos[0].conferido, null);
  assert.equal(corpo.contagem.travado, 1);
});

test('POST conferido grava, desfaz e audita', async () => {
  const db = await banco();
  await caso(db, 'T-01', 'travado', { etapa: 'handling', horas: 7 });
  const marcado = await pedir(db, '/api/pedidos/site/conferido', conferido, { metodo: 'POST', corpo: { chave: 'T-01:handling', conferido: true } });
  assert.equal(marcado.status, 200);
  assert.equal(marcado.corpo.conferido.quem, 'gestao@exemplo.com');
  assert.equal((await pedir(db, '/api/pedidos/site/contagem', contagem)).corpo.total, 0);
  assert.equal((await pedir(db, '/api/pedidos/site', lista)).corpo.casos[0].conferido.quem, 'gestao@exemplo.com');
  const desfeito = await pedir(db, '/api/pedidos/site/conferido', conferido, { metodo: 'POST', corpo: { chave: 'T-01:handling', conferido: false } });
  assert.equal(desfeito.corpo.conferido, null);
  assert.equal((await pedir(db, '/api/pedidos/site/contagem', contagem)).corpo.total, 1);
  const acoes = (await db.prepare('SELECT acao, alvo FROM auditoria ORDER BY rowid').all()).results.filter((a) => a.acao.startsWith('site.')).map((a) => ({ ...a }));
  assert.deepEqual(acoes, [{ acao: 'site.conferido', alvo: 'T-01:handling' }, { acao: 'site.desconferido', alvo: 'T-01:handling' }]);
});

test('POST com chave inválida: 400 e nada gravado; sem Origin: 403', async () => {
  const db = await banco();
  for (const chave of ['', 'T-01', "x'; DROP TABLE site_casos", 'dup:A-01', 'a'.repeat(201) + ':handling']) {
    assert.equal((await pedir(db, '/api/pedidos/site/conferido', conferido, { metodo: 'POST', corpo: { chave, conferido: true } })).status, 400, chave);
  }
  assert.equal((await pedir(db, '/api/pedidos/site/conferido', conferido, { metodo: 'POST', corpo: { chave: 'T-01:handling', conferido: 'sim' } })).status, 400);
  assert.equal((await pedir(db, '/api/pedidos/site/conferido', conferido, { metodo: 'POST', corpo: { chave: 'T-01:handling', conferido: true }, origem: null })).status, 403);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM site_conferidos').first()).n, 0);
});

test('admin vem de VTEX_CONTA; sem ela, null', async () => {
  const db = await banco();
  assert.equal((await pedir(db, '/api/pedidos/site', lista, { env: { VTEX_CONTA: 'tfchmj' } })).corpo.admin, 'https://tfchmj.myvtex.com/admin/orders/');
  assert.equal((await pedir(db, '/api/pedidos/site', lista)).corpo.admin, null);
  assert.equal((await pedir(db, '/api/pedidos/site', lista, { env: { VTEX_CONTA: 'x.evil.com/' } })).corpo.admin, null);
});

test('azul vem de site_resumo; sem coleta, atualizado null', async () => {
  const db = await banco();
  let { corpo } = await pedir(db, '/api/pedidos/site', lista);
  assert.equal(corpo.azul, 0);
  assert.equal(corpo.atualizado, null);
  await db.prepare("INSERT INTO site_resumo (chave, valor) VALUES ('azul', 4)").run();
  await db.prepare('INSERT INTO coletas (fonte, quando, ok, registros, erro) VALUES (?,?,?,?,?)').bind('travados', '2026-12-08T15:00:00.000Z', 1, 3, null).run();
  ({ corpo } = await pedir(db, '/api/pedidos/site', lista));
  assert.equal(corpo.azul, 4);
  assert.ok(corpo.atualizado);
});

test('grupo de duplicados já conferido continua conferido se encolher (pedido saiu da janela)', async () => {
  const db = await banco();
  for (const id of ['D-02', 'D-03']) await caso(db, id, 'duplicado', { grupo: 'D-02+D-03', minutos: 60 });
  await conferir(db, 'dup:D-01+D-02+D-03');
  const { corpo } = await pedir(db, '/api/pedidos/site', lista);
  assert.equal(corpo.duplicados[0].conferido.quem, 'gestao@exemplo.com');
  assert.equal(corpo.duplicados[0].conferido.chave, 'dup:D-01+D-02+D-03'); // o Desfazer apaga o conferido de origem
  assert.equal(corpo.contagem.duplicado, 0);
});

test('grupo de 3 conferido zera a contagem de duplicados', async () => {
  const db = await banco();
  for (const id of ['D-01', 'D-02', 'D-03']) await caso(db, id, 'duplicado', { grupo: 'D-01+D-02+D-03', minutos: 180 });
  await pedir(db, '/api/pedidos/site/conferido', conferido, { metodo: 'POST', corpo: { chave: 'dup:D-01+D-02+D-03', conferido: true } });
  assert.equal((await pedir(db, '/api/pedidos/site/contagem', contagem)).corpo.total, 0);
});

test('grupo novo com pedido fora do conferido continua contando', async () => {
  const db = await banco();
  for (const id of ['D-02', 'D-04']) await caso(db, id, 'duplicado', { grupo: 'D-02+D-04', minutos: 60 });
  await conferir(db, 'dup:D-01+D-02+D-03');
  assert.equal((await pedir(db, '/api/pedidos/site', lista)).corpo.contagem.duplicado, 1);
});
