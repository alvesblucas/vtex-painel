import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/_middleware.js';
import { limparCacheUsuarios } from '../functions/_lib/permissoes.js';
import * as lista from '../functions/api/estoque.js';
import * as contagem from '../functions/api/estoque/contagem.js';
import * as pedido from '../functions/api/estoque/pedido.js';
import { criarD1Falso } from './d1-falso.mjs';

const L = 'http://localhost:8788';

async function pedir(db, rota, handler, { email = 'compras@exemplo.com', metodo = 'GET', corpo, origem = L } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (origem) headers.Origin = origem;
  const ctx = {
    request: new Request(`${L}${rota}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) }),
    env: { DB: db, DEV_EMAIL: email, SUPER_ADMIN: 'chefe@exemplo.com' },
    data: {}, params: {}, waitUntil: () => {},
  };
  ctx.next = () => (metodo === 'GET' ? handler.onRequestGet(ctx) : handler.onRequestPost(ctx));
  const r = await onRequest(ctx);
  return { status: r.status, corpo: await r.json() };
}

async function banco() {
  const db = await criarD1Falso();
  const iu = 'INSERT INTO usuarios (email, nome, perfil, ajustes, admin, ativo) VALUES (?,?,?,?,?,1)';
  await db.prepare(iu).bind('compras@exemplo.com', 'Cris', 'compras', null, 0).run();
  await db.prepare(iu).bind('sem@exemplo.com', 'Sem', 'compras', JSON.stringify({ abas: { estoque: false } }), 0).run();
  await db.prepare('INSERT INTO coletas (fonte, quando, ok, registros, erro) VALUES (?,?,?,?,?)').bind('estoque', '2026-12-08T10:31:00.000Z', 1, 3, null).run();
  return db;
}
async function top(db, posicao, id, desde, minimo = 0) {
  await db.prepare('INSERT INTO estoque_top (posicao, produto_id, nome, marca, ref, ean, categoria, preco, url) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(posicao, id, `Produto ${id}`, 'Marca', `R${id}`, `789${id}`, 'Dep > Sub', 1990, `https://loja/${id}/p`).run();
  await db.prepare('INSERT INTO estoque_zerados (produto_id, desde, desde_minimo) VALUES (?,?,?)').bind(id, desde, minimo).run();
}
async function comPedido(db, id, previsao, { fora = 0 } = {}) {
  await db.prepare('INSERT INTO compras_pedidos (produto_id, previsao, obs, quem, quando, nome, marca, ref, url, fora_do_site) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(id, previsao, 'Pedido 1', 'compras@exemplo.com', '2026-12-01T12:00:00.000Z', `Produto ${id}`, 'Marca', `R${id}`, 'u', fora).run();
}
const todas = async (db, sql) => (await db.prepare(sql).all()).results.map((r) => ({ ...r }));

beforeEach((t) => {
  limparCacheUsuarios();
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T15:00:00Z') }); // 12:00 local
  t.after?.(() => mock.timers.reset());
});

test('sem a aba estoque: 403 nas três rotas', async () => {
  const db = await banco();
  const o = { email: 'sem@exemplo.com' };
  assert.equal((await pedir(db, '/api/estoque', lista, o)).status, 403);
  assert.equal((await pedir(db, '/api/estoque/contagem', contagem, o)).status, 403);
  assert.equal((await pedir(db, '/api/estoque/pedido', pedido, { ...o, metodo: 'POST', corpo: { produto_id: '1', previsao: '2026-12-20', pedido: true } })).status, 403);
  assert.equal((await todas(db, 'SELECT * FROM compras_pedidos')).length, 0);
});

test('lista: comprar sem os pedidos, pedidos com situação, voltaram e cartões', async () => {
  const db = await banco();
  await top(db, 1, '1', '2026-11-01');           // 37 dias, sem pedido
  await top(db, 2, '2', '2026-12-01');           // 7 dias, com pedido atrasado
  await top(db, 3, '3', '2026-10-26', 1);        // 43+ dias, sem pedido
  await comPedido(db, '2', '2026-12-05');
  await comPedido(db, '9', '2026-12-10', { fora: 1 }); // fora do top, chega em 2 dias
  await db.prepare("INSERT INTO estoque_voltaram (produto_id, voltou, nome, tinha_pedido, previsao) VALUES ('7', '2026-12-07', 'P7', 1, '2026-12-09'), ('8', '2026-11-28', 'P8', 0, NULL)").run();
  const { status, corpo } = await pedir(db, '/api/estoque', lista);
  assert.equal(status, 200);
  assert.deepEqual(corpo.comprar.map((c) => c.produto_id), ['1', '3']);
  assert.equal(corpo.comprar[0].texto_dias, '37 dias');
  assert.equal(corpo.comprar[1].texto_dias, '43+ dias');
  assert.equal(corpo.comprar[0].preco, 1990);
  const porId = Object.fromEntries(corpo.pedidos.map((p) => [p.produto_id, p]));
  assert.equal(porId['2'].situacao, 'atrasado');
  assert.equal(porId['2'].dias_situacao, 3);
  assert.equal(porId['2'].texto_dias, '7 dias');
  assert.equal(porId['9'].situacao, 'chega');
  assert.equal(porId['9'].fora_do_site, true);
  assert.equal(porId['9'].texto_dias, null);
  assert.deepEqual(corpo.pedidos.map((p) => p.produto_id), ['2', '9']); // atrasado primeiro, depois por previsão
  assert.deepEqual(corpo.voltaram.map((v) => v.produto_id), ['7', '8']);
  assert.deepEqual(corpo.cartoes, { falta_pedir: 2, zerados_30: 2, pedido_feito: 2, atrasados: 1, voltaram_7: 1 });
  assert.deepEqual(corpo.contagem, { comprar: 2, pedido_feito: 2, voltaram: 1 });
  assert.equal(corpo.atualizado, '2026-12-08T10:31:00.000Z');
});

test('contagem = falta pedir', async () => {
  const db = await banco();
  await top(db, 1, '1', '2026-11-01');
  await top(db, 2, '2', '2026-11-01');
  await comPedido(db, '2', '2026-12-20');
  assert.deepEqual((await pedir(db, '/api/estoque/contagem', contagem)).corpo, { total: 1 });
});

test('POST marca pedido com retrato do top, quem e auditoria; editar e desfazer', async () => {
  const db = await banco();
  await top(db, 1, '1', '2026-11-01');
  const r = await pedir(db, '/api/estoque/pedido', pedido, { metodo: 'POST', corpo: { produto_id: '1', previsao: '2026-12-20', obs: ' Pedido 4512 ', pedido: true } });
  assert.equal(r.status, 200);
  const [p] = await todas(db, 'SELECT produto_id, previsao, obs, quem, nome, ref, fora_do_site FROM compras_pedidos');
  assert.deepEqual(p, { produto_id: '1', previsao: '2026-12-20', obs: 'Pedido 4512', quem: 'compras@exemplo.com', nome: 'Produto 1', ref: 'R1', fora_do_site: 0 });
  await pedir(db, '/api/estoque/pedido', pedido, { metodo: 'POST', corpo: { produto_id: '1', previsao: '2026-12-22', pedido: true } });
  assert.equal((await todas(db, 'SELECT previsao FROM compras_pedidos'))[0].previsao, '2026-12-22');
  await pedir(db, '/api/estoque/pedido', pedido, { metodo: 'POST', corpo: { produto_id: '1', pedido: false } });
  assert.equal((await todas(db, 'SELECT * FROM compras_pedidos')).length, 0);
  const acoes = (await todas(db, "SELECT acao, alvo FROM auditoria WHERE acao LIKE 'estoque.%' ORDER BY rowid")).map((a) => `${a.acao} ${a.alvo}`);
  assert.deepEqual(acoes, ['estoque.pedido 1', 'estoque.pedido 1', 'estoque.pedido-desfeito 1']);
});

test('POST editar pedido de produto que já saiu do top mantém o retrato', async () => {
  const db = await banco();
  await comPedido(db, '9', '2026-12-20', { fora: 1 });
  const r = await pedir(db, '/api/estoque/pedido', pedido, { metodo: 'POST', corpo: { produto_id: '9', previsao: '2026-12-28', pedido: true } });
  assert.equal(r.status, 200);
  assert.deepEqual(await todas(db, 'SELECT previsao, nome, fora_do_site FROM compras_pedidos'), [{ previsao: '2026-12-28', nome: 'Produto 9', fora_do_site: 1 }]);
});

test('POST inválido: 400 e nada gravado', async () => {
  const db = await banco();
  await top(db, 1, '1', '2026-11-01');
  const ruins = [
    { produto_id: '1', previsao: '2026-13-01', pedido: true },
    { produto_id: '1', previsao: '2026-11-30', pedido: true },
    { produto_id: '1', previsao: '2026-12-20', obs: 'x'.repeat(201), pedido: true },
    { produto_id: '1', previsao: '2026-12-20', pedido: true, extra: 1 },
    { produto_id: '1', previsao: '2026-12-20', pedido: 'sim' },
    { produto_id: "1' OR 1=1", previsao: '2026-12-20', pedido: true },
    { produto_id: '5', previsao: '2026-12-20', pedido: true }, // fora do top e sem pedido
  ];
  for (const corpo of ruins) {
    assert.equal((await pedir(db, '/api/estoque/pedido', pedido, { metodo: 'POST', corpo })).status, 400, JSON.stringify(corpo).slice(0, 60));
  }
  assert.equal((await todas(db, 'SELECT * FROM compras_pedidos')).length, 0);
});

test('POST sem Origin: 403', async () => {
  const db = await banco();
  await top(db, 1, '1', '2026-11-01');
  const r = await pedir(db, '/api/estoque/pedido', pedido, { metodo: 'POST', origem: null, corpo: { produto_id: '1', previsao: '2026-12-20', pedido: true } });
  assert.equal(r.status, 403);
  assert.equal((await todas(db, 'SELECT * FROM compras_pedidos')).length, 0);
});
