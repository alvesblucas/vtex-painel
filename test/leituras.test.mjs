// O D1 grátis conta cada linha lida: estas consultas não podem voltar a ler a tabela inteira.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarD1Falso } from './d1-falso.mjs';
import { sqlComecaCom } from '../coletores/d1.mjs';
import { rastreioResumo } from '../functions/_lib/consultas.js';
import { REGRAS } from '../functions/api/pedidos/rastreio.js';

const plano = async (db, sql, p = []) => (await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...p).all()).results.map((r) => r.detail).join('\n');

test('prefixo do pedido usa o índice da chave e não pega outro canal', async () => {
  const db = await criarD1Falso();
  assert.equal(sqlComecaCom('pedido_id', 'RDM'), "pedido_id >= 'RDM-' AND pedido_id < 'RDM.'");
  for (const t of ['rastreio', 'despacho_historico']) {
    assert.match(await plano(db, `SELECT * FROM ${t} WHERE ${sqlComecaCom('pedido_id', 'RDM')}`), /SEARCH/);
  }
  const ins = (id) => db.prepare("INSERT INTO rastreio (pedido_id, situacao, atualizado) VALUES (?, 'transito', 'x')").bind(id).run();
  for (const id of ['RDM-1', 'RDM-261212569699', 'RDMX-1', 'RDL-1', 'MGZ-1']) await ins(id);
  const { results } = await db.prepare(`SELECT pedido_id FROM rastreio WHERE ${sqlComecaCom('pedido_id', 'RDM')} ORDER BY 1`).all();
  assert.deepEqual(results.map((r) => r.pedido_id), ['RDM-1', 'RDM-261212569699']);
});

test('rastreio por canal usa índice', async () => {
  const db = await criarD1Falso();
  assert.match(await plano(db, "SELECT * FROM rastreio WHERE fonte = 'raia'"), /rastreio_fonte/);
  assert.match(await plano(db, "SELECT * FROM rastreio WHERE fonte = 'bisturi_express' AND finalizado IS NULL"), /rastreio_fonte/);
});

test('tela Rastreio: não varre a tabela; situação desconhecida continua aparecendo e entregue antigo não', async () => {
  const db = await criarD1Falso();
  const agora = Date.parse('2026-12-22T18:00:00.000Z');
  const ins = (id, situacao, entregue = null) => db.prepare("INSERT INTO rastreio (pedido_id, situacao, entregue_em, atualizado) VALUES (?, ?, ?, 'x')").bind(id, situacao, entregue).run();
  await ins('A', 'aguardando'); await ins('Z', 'zzz_nova'); await ins('D', 'despachado'); await ins('C', 'cancelado');
  await ins('E1', 'entregue', '2026-12-22T12:00:00.000Z'); await ins('E2', 'entregue', '2026-12-01T12:00:00.000Z');
  await ins('E4', 'entregue', '2026-12-22T00:30:00.000-03:00'); // hoje de madrugada, com fuso
  await ins('E3', 'entregue', '2026-12-01T12:00:00.000Z');
  await db.prepare("INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES ('E3','total',1,1,?,?)")
    .bind('2026-12-21T12:00:00.000Z', '2026-12-21T12:00:00.000Z').run();
  let visto;
  const espiao = { ...db, prepare: (s) => { visto = s; return db.prepare(s); } };
  const r = await rastreioResumo(espiao, agora, -3, REGRAS);
  assert.deepEqual(r.pedidos.map((p) => p.pedido_id).sort(), ['A', 'D', 'E1', 'E3', 'E4', 'Z']);
  const pl = await plano(db, visto, ['a', 'b']);
  assert.doesNotMatch(pl, /SCAN rastreio/);
  assert.match(pl, /rastreio_entregue \(situacao=\? AND entregue_em>\?\)/);
});
