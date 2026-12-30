import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/_middleware.js';
import { limparCacheUsuarios } from '../functions/_lib/permissoes.js';
import * as resumo from '../functions/api/conciliacao.js';
import * as pedidos from '../functions/api/conciliacao/pedidos.js';
import * as buscar from '../functions/api/conciliacao/buscar.js';
import * as marcar from '../functions/api/conciliacao/marcar.js';
import { numeroDoPedido } from '../functions/_lib/numero-pedido.js';
import { criarD1Falso } from './d1-falso.mjs';

const L = 'http://localhost:8788';
async function pedir(db, rota, handler, corpo, { email = 'fin@exemplo.com', origem = L } = {}) {
  const metodo = corpo === undefined ? 'GET' : 'POST';
  const headers = { Origin: origem, ...(corpo === undefined ? {} : { 'Content-Type': 'application/json' }) };
  const ctx = { request: new Request(`${L}${rota}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) }), env: { DB: db, DEV_EMAIL: email, SUPER_ADMIN: 'chefe@exemplo.com' }, data: {}, params: {}, waitUntil: () => {} };
  ctx.next = () => (metodo === 'GET' ? handler.onRequestGet(ctx) : handler.onRequestPost(ctx));
  const r = await onRequest(ctx);
  return { status: r.status, corpo: await r.json() };
}
async function pedido(db, id, over = {}) {
  const p = { dia: '2026-12-10', canal: 'Loja A', valor: 10000, frete: 2000, cancelado: 0, entrega: 'entrega', nf: null, nf_em: null, grupo: 'Azul', devolucao: null, valor_devolvido: null, motivo: null, dados: true, ...over };
  await db.prepare('INSERT INTO pedidos (id,dia,criado,status,cancelado,valor,frete,desconto,canal,origem,pagamento,entrega,atualizado) VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?)')
    .bind(id, p.dia, `${p.dia}T12:00:00Z`, p.cancelado ? 'canceled' : 'invoiced', p.cancelado, p.valor, p.frete, p.canal, 'x', 'pix', p.entrega, 'x').run();
  if (p.dados) {
    await db.prepare('INSERT INTO conciliacao (pedido_id,numero,total,nf,nf_em,transportadora,grupo,devolucao,valor_devolvido,motivo_devolucao,atualizado) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, numeroDoPedido(id), p.valor, p.nf, p.nf_em ?? (p.nf ? p.dia : null), p.grupo, p.grupo, p.devolucao, p.valor_devolvido, p.motivo, 'x').run();
  }
}
async function banco() {
  const db = await criarD1Falso();
  const iu = 'INSERT INTO usuarios (email, nome, perfil, ajustes, admin, ativo) VALUES (?,?,?,?,0,1)';
  await db.prepare(iu).bind('fin@exemplo.com', 'Fin', 'financeiro', null).run();
  await db.prepare(iu).bind('gestao@exemplo.com', 'G', 'gestao', null).run();
  await db.prepare(iu).bind('semvalor@exemplo.com', 'S', 'financeiro', JSON.stringify({ ver_valores: false })).run();
  return db;
}
const R = '/api/conciliacao?mes=2026-12';
const P = '/api/conciliacao/pedidos?mes=2026-12&visao=';
const marcado = (db, corpo) => pedir(db, '/api/conciliacao/marcar', marcar, corpo);
// Confere como a tela: manda o que está vendo agora.
async function conferir(db, visao, ...ids) {
  const vistos = [];
  for (const id of ids) {
    const l = await db.prepare('SELECT COALESCE(c.total, p.valor) t, p.frete f, c.devolucao d, c.valor_devolvido v FROM pedidos p LEFT JOIN conciliacao c ON c.pedido_id = p.id WHERE p.id = ?').bind(id).first();
    vistos.push([id, l?.t ?? 0, l?.f ?? 0, l?.d ?? null, l?.v ?? null]);
  }
  return marcado(db, { visao, conferir: vistos });
}

beforeEach((t) => {
  limparCacheUsuarios();
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-05T15:00:00Z') });
  t.after?.(() => mock.timers.reset());
});

test('403 sem a aba e sem ver valores, nas quatro rotas', async () => {
  const db = await banco();
  for (const email of ['gestao@exemplo.com', 'semvalor@exemplo.com']) {
    assert.equal((await pedir(db, R, resumo, undefined, { email })).status, 403);
    assert.equal((await pedir(db, `${P}marketplaces`, pedidos, undefined, { email })).status, 403);
    assert.equal((await pedir(db, '/api/conciliacao/buscar', buscar, { visao: 'marketplaces', numeros: ['1'] }, { email })).status, 403);
    assert.equal((await pedir(db, '/api/conciliacao/marcar', marcar, { visao: 'marketplaces', desfazer: ['1'] }, { email })).status, 403);
  }
});

test('mês inválido, futuro ou base inválida: 400', async () => {
  const db = await banco();
  for (const q of ['mes=2026-13', 'mes=2027-02', 'mes=', 'mes=2026-12&base=x']) assert.equal((await pedir(db, `/api/conciliacao?${q}`, resumo)).status, 400, q);
});

test('resumo: canais sem o site, cancelado fora, site e retirada nas transportadoras', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1', { nf: '10' });
  await pedido(db, 'AAA-2', { devolucao: 'total', valor_devolvido: 10000 });
  await pedido(db, 'AAA-3', { cancelado: 1 });
  await pedido(db, 'AAA-4', { dados: false });
  await pedido(db, 'AAA-5', { dia: '2026-11-30' });
  await pedido(db, '1-01', { canal: 'Site', nf: '11' });
  await pedido(db, '2-01', { canal: 'Site', entrega: 'retirada', frete: 0 });
  await pedido(db, '3-01', { canal: 'Site', entrega: 'retirada', frete: 500, grupo: null });
  const { corpo: c } = await pedir(db, R, resumo);
  assert.equal(c.em_andamento, false);
  assert.equal(c.marketplaces.length, 1);
  const a = c.marketplaces[0];
  assert.deepEqual([a.nome, a.pedidos, a.produtos, a.frete, a.total, a.sem_nota, a.devolucoes, a.sem_dados, a.conferidos], ['Loja A', 3, 24000, 6000, 30000, 1, 1, 1, 0]);
  assert.deepEqual(c.cancelados, { pedidos: 1, total: 10000 });
  const t = Object.fromEntries(c.transportadoras.map((x) => [x.nome, [x.pedidos, x.frete, x.pedidos_site, x.frete_site]]));
  assert.deepEqual(t, { Azul: [3, 6000, 1, 2000], 'Sem transportadora': [2, 2500, 1, 500] });
});

test('base nota: mês pela data da nota e os sem nota contados à parte', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1', { dia: '2026-11-30', nf: '10', nf_em: '2026-12-01' });
  await pedido(db, 'AAA-2', { nf: '11', nf_em: '2027-01-02' });
  await pedido(db, 'AAA-3');
  const { corpo: c } = await pedir(db, `${R}&base=nota`, resumo);
  assert.equal(c.marketplaces[0].pedidos, 1);
  assert.equal(c.fora_sem_nota, 1);
});

test('líquido do canal: soma, contagem e null (não zero) sem o dado', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1');
  await pedido(db, 'AAA-2');
  await pedido(db, 'BBB-1', { canal: 'Loja B' });
  await db.prepare("INSERT INTO conciliacao_canal VALUES ('AAA-1', 10000, 1300, 300, 2000, -50, 1, 'x')").run();
  const { corpo: c } = await pedir(db, R, resumo);
  assert.deepEqual(c.marketplaces.map((m) => [m.nome, m.com_liquido, m.liquido, m.divergem]), [['Loja A', 1, -50, 1], ['Loja B', 0, null, 0]]);
  const { corpo: d } = await pedir(db, `${P}marketplaces&item=Loja%20A`, pedidos);
  assert.deepEqual(d.linhas.map((l) => [l.id, l.liquido, l.diverge]), [['AAA-1', -50, 1], ['AAA-2', null, 0]]);
});

test('detalhe: por canal, por transportadora, cancelados e páginas de 500', async () => {
  const db = await banco();
  db.exec('BEGIN');
  for (let i = 1; i <= 501; i++) await pedido(db, `AAA-${i}`, { dados: false });
  db.exec('COMMIT');
  await pedido(db, 'BBB-1', { canal: 'Loja B', cancelado: 1 });
  const p1 = (await pedir(db, `${P}marketplaces`, pedidos)).corpo;
  const p2 = (await pedir(db, `${P}marketplaces&pagina=2`, pedidos)).corpo;
  assert.deepEqual([p1.linhas.length, p1.mais, p2.linhas.length, p2.mais], [500, true, 1, false]);
  assert.equal((await pedir(db, `${P}transportadoras&item=Sem%20transportadora&pagina=2`, pedidos)).corpo.linhas.length, 1);
  assert.deepEqual((await pedir(db, `${P}marketplaces&cancelados=1`, pedidos)).corpo.linhas.map((l) => l.id), ['BBB-1']);
  assert.equal((await pedir(db, `${P}outra`, pedidos)).status, 400);
  assert.equal((await pedir(db, `${P}marketplaces&pagina=0`, pedidos)).status, 400);
});

test('marcar: por visão, desfazer guarda a observação, cancelado não é conferido, auditoria', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1');
  await pedido(db, 'AAA-2');
  await pedido(db, 'AAA-3', { cancelado: 1 });
  assert.equal((await conferir(db, 'marketplaces', 'AAA-1', 'AAA-2', 'AAA-3', 'NADA')).corpo.gravados, 2);
  await marcado(db, { visao: 'marketplaces', ids: ['AAA-1'], obs: ' falta repasse ' });
  let l = (await pedir(db, `${P}marketplaces`, pedidos)).corpo.linhas;
  assert.deepEqual(l.map((x) => [x.id, x.conferido, x.obs, x.quem]), [['AAA-1', 1, 'falta repasse', 'fin@exemplo.com'], ['AAA-2', 1, '', 'fin@exemplo.com']]);
  l = (await pedir(db, `${P}transportadoras`, pedidos)).corpo.linhas;
  assert.ok(l.every((x) => x.conferido === 0 && x.obs === ''));
  await marcado(db, { visao: 'marketplaces', desfazer: ['AAA-1'] });
  l = (await pedir(db, `${P}marketplaces`, pedidos)).corpo.linhas;
  assert.deepEqual([l[0].conferido, l[0].obs], [0, 'falta repasse']);
  const a = (await db.prepare("SELECT acao, alvo FROM auditoria ORDER BY id").all()).results.map((x) => `${x.acao} ${x.alvo}`);
  assert.deepEqual(a, ['conciliacao.conferido 4 pedidos', 'conciliacao.obs AAA-1', 'conciliacao.desconferido AAA-1']);
});

test('observação sem marca não confere; corpo inválido: 400', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1');
  await marcado(db, { visao: 'marketplaces', ids: ['AAA-1'], obs: 'x' });
  const [l] = (await pedir(db, `${P}marketplaces`, pedidos)).corpo.linhas;
  assert.deepEqual([l.conferido, l.mudou, l.obs], [0, 0, 'x']);
  const v = ['1', 1, 0, null, null];
  for (const c of [{ conferir: [v] }, { visao: 'marketplaces', conferir: [] }, { visao: 'marketplaces', ids: ['1'] }, { visao: 'marketplaces', conferir: [["1'", 1, 0, null, null]] },
    { visao: 'marketplaces', conferir: [['1', 1.5, 0, null, null]] }, { visao: 'marketplaces', conferir: [['1', 1]] }, { visao: 'marketplaces', conferir: [v], desfazer: ['1'] },
    { visao: 'marketplaces', ids: ['1'], obs: 'x'.repeat(301) }, { visao: 'marketplaces', desfazer: '1' }]) {
    assert.equal((await marcado(db, c)).status, 400, JSON.stringify(c).slice(0, 80));
  }
});

test('mudou depois de conferido: total, frete, devolução, valor devolvido ou cancelamento', async () => {
  for (const sql of ["UPDATE conciliacao SET total = 9000", "UPDATE pedidos SET frete = 1", "UPDATE conciliacao SET devolucao = 'parcial'", 'UPDATE conciliacao SET valor_devolvido = 5']) {
    limparCacheUsuarios();
    const db = await banco();
    await pedido(db, 'AAA-1');
    await conferir(db, 'marketplaces', 'AAA-1');
    db.exec(sql);
    const [m] = (await pedir(db, R, resumo)).corpo.marketplaces;
    assert.deepEqual([m.conferidos, m.mudaram], [0, 1], sql);
    await conferir(db, 'marketplaces', 'AAA-1');
    assert.equal((await pedir(db, R, resumo)).corpo.marketplaces[0].conferidos, 1);
  }
  limparCacheUsuarios();
  const db = await banco();
  await pedido(db, 'AAA-1');
  await conferir(db, 'marketplaces', 'AAA-1');
  db.exec('UPDATE pedidos SET cancelado = 1');
  assert.equal((await pedir(db, `${P}marketplaces&cancelados=1`, pedidos)).corpo.linhas[0].mudou, 1);
});

test('buscar: por nota, nota dupla, pedido inteiro e número do canal; site só em transportadoras', async () => {
  const db = await banco();
  await pedido(db, 'AAA-123456-01', { nf: '10' });
  await pedido(db, 'AAA-2', { nf: '20, 21', dia: '2026-11-02' });
  await pedido(db, 'MMM-701-0110255-7240225_DBA', { nf: '30' });
  await pedido(db, '9-01', { nf: '10', canal: 'Site' });
  const achar = async (visao, ...numeros) => (await pedir(db, '/api/conciliacao/buscar', buscar, { visao, numeros })).corpo.linhas.map((l) => l.id).sort();
  assert.deepEqual(await achar('marketplaces', '10'), ['AAA-123456-01']);
  assert.deepEqual(await achar('transportadoras', '10'), ['9-01', 'AAA-123456-01']);
  assert.deepEqual(await achar('marketplaces', '21'), ['AAA-2']);
  assert.deepEqual(await achar('marketplaces', '1'), []);
  assert.deepEqual(await achar('marketplaces', '123456'), ['AAA-123456-01']);
  assert.deepEqual(await achar('marketplaces', '123456-01', '701-0110255-7240225'), ['AAA-123456-01', 'MMM-701-0110255-7240225_DBA']);
  assert.equal((await pedir(db, '/api/conciliacao/buscar', buscar, { visao: 'marketplaces', numeros: ['%'] })).status, 400);
});

test('só confere o que a pessoa viu: valor mudou com a tela aberta, ou nota ainda não lida → não grava', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1');
  await pedido(db, 'AAA-2');
  await pedido(db, 'AAA-3', { dados: false });
  db.exec("UPDATE conciliacao SET total = 7000 WHERE pedido_id = 'AAA-1'");
  const r = await marcado(db, { visao: 'marketplaces', conferir: [['AAA-1', 10000, 2000, null, null], ['AAA-2', 10000, 2000, null, null], ['AAA-3', 10000, 2000, null, null]] });
  assert.equal(r.corpo.gravados, 1);
  assert.deepEqual((await pedir(db, `${P}marketplaces`, pedidos)).corpo.linhas.map((l) => l.conferido), [0, 1, 0]);
});

test('cancelado depois de conferido: fora da soma, avisado e listado no canal até dar ciência', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1');
  await pedido(db, 'AAA-2');
  await conferir(db, 'marketplaces', 'AAA-1', 'AAA-2');
  db.exec("UPDATE pedidos SET cancelado = 1 WHERE id = 'AAA-1'");
  let c = (await pedir(db, R, resumo)).corpo;
  assert.deepEqual([c.marketplaces[0].pedidos, c.cancelados_depois.marketplaces, c.cancelados_depois.transportadoras], [1, [{ nome: 'Loja A', pedidos: 1 }], []]);
  const l = (await pedir(db, `${P}marketplaces&item=Loja%20A`, pedidos)).corpo.linhas;
  assert.deepEqual(l.map((x) => [x.id, x.cancelado, x.conferido, x.mudou]), [['AAA-1', 1, 0, 1], ['AAA-2', 0, 1, 0]]);
  await marcado(db, { visao: 'marketplaces', desfazer: ['AAA-1'] });
  c = (await pedir(db, R, resumo)).corpo;
  assert.deepEqual(c.cancelados_depois.marketplaces, []);
  assert.equal((await pedir(db, `${P}marketplaces&item=Loja%20A`, pedidos)).corpo.linhas.length, 1);
});

test('base nota: pedido de até 60 dias antes sem a nota lida é contado à parte nas duas visões', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1', { dia: '2026-11-29', dados: false });
  await pedido(db, '1-01', { dia: '2026-12-02', canal: 'Site', dados: false });
  await pedido(db, 'AAA-9', { dia: '2026-08-01', dados: false });
  await pedido(db, 'AAA-3');
  const { corpo: c } = await pedir(db, `${R}&base=nota`, resumo);
  assert.deepEqual([c.fora_sem_nota, c.fora_sem_dados], [1, { marketplaces: 1, transportadoras: 2 }]);
});

test('observação: CPF e telefone são mascarados antes de gravar', async () => {
  const db = await banco();
  await pedido(db, 'AAA-1');
  const r = await marcado(db, { visao: 'marketplaces', ids: ['AAA-1'], obs: 'ligar 11 9 9999-9999 CLI2026000194' });
  assert.equal(r.corpo.obs, 'ligar *** CLI2026000194');
  assert.ok(!(await db.prepare('SELECT depois FROM auditoria').first()).depois.includes('9999-9999'));
});

test('período personalizado: soma só os dias pedidos (os dois incluídos), cruza meses e valida', async () => {
  const db = await banco();
  for (const [i, dia] of ['2026-11-28', '2026-11-29', '2026-12-02', '2026-12-03'].entries()) await pedido(db, `AAA-${i}`, { dia });
  const q = 'de=2026-11-29&ate=2026-12-02';
  assert.equal((await pedir(db, `/api/conciliacao?${q}`, resumo)).corpo.marketplaces[0].pedidos, 2);
  assert.deepEqual((await pedir(db, `/api/conciliacao/pedidos?${q}&visao=marketplaces`, pedidos)).corpo.linhas.map((l) => l.id), ['AAA-1', 'AAA-2']);
  for (const [de, ate, status] of [['2026-10-06', '2027-01-05', 200], ['2026-10-05', '2027-01-05', 400], ['2026-12-02', '2026-12-01', 400], ['2026-02-30', '2026-03-01', 400], ['2027-02-01', '2027-02-02', 400]]) {
    assert.equal((await pedir(db, `/api/conciliacao?de=${de}&ate=${ate}`, resumo)).status, status, de);
  }
  assert.equal((await pedir(db, '/api/conciliacao?de=2026-12-01', resumo)).status, 400);
});
