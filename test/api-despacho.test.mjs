import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/_middleware.js';
import { limparCacheUsuarios } from '../functions/_lib/permissoes.js';
import * as lista from '../functions/api/pedidos/despacho.js';
import * as historico from '../functions/api/pedidos/despacho/historico.js';
import { situacao } from '../coletores/despacho-regras.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const L = 'http://localhost:8788';
const HORA = 3600000;

async function pedir(db, rota, handler, email = 'gestao@exemplo.com') {
  const ctx = {
    request: new Request(`${L}${rota}`),
    env: { DB: db, DEV_EMAIL: email, SUPER_ADMIN: 'chefe@exemplo.com' },
    data: {},
    params: {},
    waitUntil: () => {},
  };
  ctx.next = () => handler.onRequestGet(ctx);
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

const iso = (ms) => new Date(ms).toISOString();
async function aberto(db, id, mkt, prazo, { fonte = 'regra', chegouAtrasado = 0 } = {}) {
  await db.prepare('INSERT INTO despacho_aberto (pedido_id, marketplace, compra, chegou_vtex, prazo, prazo_fonte, status, chegou_atrasado, avisado, atualizado) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(id, mkt, iso(Date.now() - 5 * HORA), iso(Date.now() - 4 * HORA), prazo, prazo ? fonte : 'sem_regra', 'ready-for-handling', chegouAtrasado, '', iso(Date.now())).run();
}
async function hist(db, id, mkt, dia, folga, { fonte = 'regra', compra = '2026-03-01T10:00:00.000Z', faturado = '2026-03-01T20:00:00.000Z', prazo = null } = {}) {
  await db.prepare('INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado, folga_min) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, mkt, dia, compra, compra, prazo, fonte, faturado, folga).run();
}

beforeEach(() => limparCacheUsuarios());

test('sem a aba pedidos: 403', async () => {
  const db = await banco();
  assert.equal((await pedir(db, '/api/pedidos/despacho', lista, 'mkt@exemplo.com')).status, 403);
  assert.equal((await pedir(db, '/api/pedidos/despacho/historico', historico, 'mkt@exemplo.com')).status, 403);
});

test('lista ordena sem regra primeiro e depois por prazo; contagem por situação', async () => {
  const db = await banco();
  const agora = Date.now();
  const prazos = { p1: agora - HORA, p2: agora + 3 * 24 * HORA, p3: agora + 24 * HORA, p4: null, p5: agora + 2 * HORA };
  await aberto(db, 'p1', 'AAA', iso(prazos.p1), { chegouAtrasado: 1 });
  await aberto(db, 'p2', 'BBB', iso(prazos.p2));
  await aberto(db, 'p3', 'AAA', iso(prazos.p3));
  await aberto(db, 'p4', 'CCC', null);
  await aberto(db, 'p5', 'AAA', iso(prazos.p5));
  const { status, corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  assert.equal(status, 200);
  const ordem = corpo.pedidos.map((p) => p.pedido_id);
  assert.equal(ordem[0], 'p4');
  assert.deepEqual(ordem.slice(1), ['p1', 'p5', 'p3', 'p2']);
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'p1').chegou_atrasado, true);
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'p4').chegou_atrasado, false);
  const esp = { atrasado: 0, hoje: 0, amanha: 0, sem_regra: 0, chegou_atrasado: 1, faturado: 0, coletado: 0, nao_coletado: 0, nao_entregue_agencia: 0, levar_agencia_hoje: 0, be_atrasado: 0, be_sem_baixa: 0 };
  for (const [id, ms] of Object.entries(prazos)) {
    const s = ms === null ? 'sem_regra' : situacao(iso(ms), agora, -3);
    assert.equal(corpo.pedidos.find((p) => p.pedido_id === id).situacao, s);
    if (s in esp) esp[s]++;
  }
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'p1').situacao, 'atrasado');
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'p2').situacao, 'no_prazo');
  assert.deepEqual(corpo.contagem, esp);
  assert.equal(corpo.atualizado, '2026-03-08T03:00:00.000Z');
});

test('histórico agrega por marketplace', async () => {
  const db = await banco();
  await hist(db, 'h1', 'AAA', '2026-03-01', 300);
  await hist(db, 'h2', 'AAA', '2026-03-01', 60, { faturado: '2026-03-01T12:00:00.000Z' });
  await hist(db, 'h3', 'AAA', '2026-03-02', -30, { faturado: '2026-03-01T14:00:00.000Z' });
  await hist(db, 'h4', 'AAA', '2026-03-02', null, { fonte: 'sem_regra', faturado: '2026-03-01T16:00:00.000Z' });
  await hist(db, 'h5', 'BBB', '2026-03-02', 500);
  const { corpo } = await pedir(db, '/api/pedidos/despacho/historico?de=2026-03-01&ate=2026-03-07', historico);
  assert.equal(corpo.dadosAte, '2026-03-08T03:00:00.000Z');
  assert.deepEqual(corpo.marketplaces.map((m) => m.marketplace), ['AAA', 'BBB']);
  const a = corpo.marketplaces[0];
  assert.equal(a.pedidos, 4);
  assert.equal(a.pctUltimas2h, 33.3);
  assert.equal(a.pctAtrasados, 33.3);
  // horas compra->faturado: 10, 2, 4, 6 -> mediana 5
  assert.equal(a.medianaHoras, 5);
});

test('histórico: só sem_regra dá porcentagens nulas; respeita o período', async () => {
  const db = await banco();
  await hist(db, 'h1', 'AAA', '2026-03-01', null, { fonte: 'sem_regra' });
  await hist(db, 'h2', 'BBB', '2026-02-01', 10);
  const { corpo } = await pedir(db, '/api/pedidos/despacho/historico?de=2026-03-01&ate=2026-03-07', historico);
  assert.equal(corpo.marketplaces.length, 1);
  assert.equal(corpo.marketplaces[0].pctAtrasados, null);
  assert.equal(corpo.marketplaces[0].pctUltimas2h, null);
});

test('lista desempata por pedido_id (sem prazo e prazos iguais)', async () => {
  const db = await banco();
  const igual = iso(Date.now() + 5 * HORA);
  await aberto(db, 'z9', 'CCC', null);
  await aberto(db, 'a1', 'CCC', null);
  await aberto(db, 'y8', 'AAA', igual);
  await aberto(db, 'b2', 'AAA', igual);
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  assert.deepEqual(corpo.pedidos.map((p) => p.pedido_id), ['a1', 'z9', 'b2', 'y8']);
});

test('faturados visíveis entram no fim (o mais recente primeiro), sem duplicar aberto, e contam em faturado', async (t) => {
  // relógio fixo ao meio-dia local: sem isso o teste falhava entre 00:00 e 00:30 (f2 faturado no dia anterior)
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-08T15:00:00Z') });
  t.after(() => mock.timers.reset());
  const db = await banco();
  const agora = Date.now();
  const hoje = new Date(agora - 3 * HORA).toISOString().slice(0, 10);
  await aberto(db, 'a1', 'AAA', iso(agora + 2 * HORA));
  await hist(db, 'f1', 'AAA', hoje, 600, { prazo: iso(agora + 10 * HORA), faturado: iso(agora - HORA) });
  await hist(db, 'f2', 'BBB', hoje, -60, { prazo: iso(agora - 2 * HORA), faturado: iso(agora - HORA / 2) });
  await hist(db, 'a1', 'AAA', hoje, 10, { prazo: iso(agora + 2 * HORA), faturado: iso(agora - HORA) }); // duplicado
  await hist(db, 'velho', 'AAA', '2026-01-01', 10, { prazo: '2026-01-01T20:00:00.000Z', faturado: '2026-01-01T12:00:00.000Z' });
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  assert.deepEqual(corpo.pedidos.map((p) => p.pedido_id), ['a1', 'f2', 'f1']);
  assert.notEqual(corpo.pedidos[0].situacao, 'faturado');
  assert.equal(corpo.pedidos[2].situacao, 'faturado');
  assert.equal(corpo.pedidos[1].situacao, 'faturado_atrasado');
  assert.equal(corpo.pedidos[2].status, 'invoiced');
  assert.equal(corpo.pedidos[2].faturado, iso(agora - HORA));
  assert.equal(corpo.pedidos[2].chegou_atrasado, false);
  assert.equal(corpo.contagem.faturado, 2);
  assert.equal(corpo.contagem.atrasado, 0);
});

test('Amazon em aberto traz quando a etiqueta libera; outros marketplaces e faturados não', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-16T20:00:00Z') }); // seg 17h local
  t.after(() => mock.timers.reset());
  const db = await banco();
  await aberto(db, 'MZN-701-1_DBA', 'Amazon', '2026-11-18T02:59:59.000Z', { fonte: 'marketplace' }); // envio ter
  await aberto(db, 'MZN-701-2_DBA', 'Amazon', '2026-11-19T02:59:59.000Z', { fonte: 'marketplace' }); // envio qua
  await aberto(db, 'RDM-1', 'Drogasil/Raia', '2026-11-18T02:59:59.000Z');
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  const por = Object.fromEntries(corpo.pedidos.map((p) => [p.pedido_id, p]));
  assert.deepEqual(por['MZN-701-1_DBA'].etiqueta, { libera: '2026-11-16T19:00:00.000Z', liberada: true });
  assert.deepEqual(por['MZN-701-2_DBA'].etiqueta, { libera: '2026-11-17T19:00:00.000Z', liberada: false });
  assert.equal(por['RDM-1'].etiqueta, null);
});

test('faturados cruzam com o rastreio: coletado, não coletado depois do prazo, contagens', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-08T15:00:00Z') });
  t.after(() => mock.timers.reset());
  const db = await banco();
  const agora = Date.now();
  const hoje = new Date(agora - 3 * HORA).toISOString().slice(0, 10);
  const ras = (id, situacao, coletado = null) => db.prepare('INSERT INTO rastreio (pedido_id, situacao, coletado_em, atualizado) VALUES (?,?,?,?)').bind(id, situacao, coletado, iso(agora)).run();
  await hist(db, 'col', 'AAA', hoje, 600, { prazo: iso(agora + 10 * HORA), faturado: iso(agora - 3 * HORA) });
  await ras('col', 'transito', iso(agora - HORA));
  await hist(db, 'esp', 'AAA', hoje, 600, { prazo: iso(agora + 10 * HORA), faturado: iso(agora - 2 * HORA) });
  await ras('esp', 'aguardando');
  await hist(db, 'nc', 'BBB', '2026-03-05', 600, { prazo: '2026-03-05T20:00:00.000Z', faturado: '2026-03-05T12:00:00.000Z' });
  await ras('nc', 'aguardando');
  await hist(db, 'proprio', 'BBB', '2026-03-05', 600, { prazo: '2026-03-05T20:00:00.000Z', faturado: '2026-03-05T12:00:00.000Z' });
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  const sit = Object.fromEntries(corpo.pedidos.map((p) => [p.pedido_id, p.situacao]));
  assert.deepEqual(sit, { col: 'coletado', esp: 'faturado', nc: 'nao_coletado' });
  assert.deepEqual(corpo.pedidos.map((p) => p.pedido_id), ['nc', 'esp', 'col'], 'não coletado à frente dos faturados');
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'col').coletado_em, iso(agora - HORA));
  assert.equal(corpo.contagem.faturado, 2);
  assert.equal(corpo.contagem.coletado, 1);
  assert.equal(corpo.contagem.nao_coletado, 1);
});

test('Magalu: agência e retirada na lista, na ordem e na contagem; sem coleta recente vira "sem dado"', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T17:30:00Z') }); // sex 11/12 14:30
  t.after(() => mock.timers.reset());
  const db = await banco();
  const agora = Date.now();
  const ras = (id, situacao, { na = null, col = null } = {}) => db.prepare("INSERT INTO rastreio (pedido_id, situacao, coletado_em, na_agencia_em, atualizado, fonte) VALUES (?,?,?,?,?,'magalu')").bind(id, situacao, col, na, iso(agora)).run();
  const mgz = (id, prazo) => hist(db, id, 'Magalu', '2026-12-11', 600, { prazo, faturado: '2026-12-11T12:00:00.000Z' });
  await mgz('MGZ-levar', '2026-12-14T17:00:00.000Z'); // seg 14h: ainda longe do aviso
  await ras('MGZ-levar', 'aguardando');
  await mgz('MGZ-nao', '2026-12-11T17:00:00.000Z'); // sex 14h: passou
  await ras('MGZ-nao', 'aguardando');
  await mgz('MGZ-ag', '2026-12-11T17:00:00.000Z');
  await ras('MGZ-ag', 'aguardando', { na: '2026-12-11T13:10:00.000Z' });
  await db.prepare('INSERT INTO coletas (fonte, quando, ok, registros, erro, ultimo_ok) VALUES (?,?,?,?,?,?)').bind('magalu', iso(agora - 20 * 60000), 1, 3, null, iso(agora - 20 * 60000)).run();
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  const sit = Object.fromEntries(corpo.pedidos.map((p) => [p.pedido_id, p.situacao]));
  assert.deepEqual(sit, { 'MGZ-levar': 'levar_agencia', 'MGZ-nao': 'nao_entregue_agencia', 'MGZ-ag': 'na_agencia' });
  assert.equal(corpo.pedidos[0].pedido_id, 'MGZ-nao', 'não entregue na agência à frente');
  assert.equal(corpo.pedidos.find((p) => p.pedido_id === 'MGZ-ag').na_agencia_em, '2026-12-11T13:10:00.000Z');
  assert.equal(corpo.contagem.nao_entregue_agencia, 1);
  assert.equal(corpo.contagem.faturado, 3);
  assert.ok(!corpo.pedidos.some((p) => 'fonte' in p));

  // Coleta da Magalu parada há 3 h (sem agenda: horas corridas): o alerta vira "sem dado".
  await db.prepare('UPDATE coletas SET quando = ?, ultimo_ok = ? WHERE fonte = ?').bind(iso(agora - 3 * HORA), iso(agora - 3 * HORA), 'magalu').run();
  const velho = (await pedir(db, '/api/pedidos/despacho', lista)).corpo;
  assert.equal(velho.pedidos.find((p) => p.pedido_id === 'MGZ-nao').situacao, 'magalu_sem_dado');
});

test('nenhuma rota do painel lê a tabela credenciais', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const raiz = new URL('../functions/', import.meta.url);
  const arquivos = [];
  const andar = (dir) => {
    for (const n of readdirSync(dir)) {
      const c = join(dir, n);
      if (statSync(c).isDirectory()) andar(c);
      else if (/\.(m?js)$/.test(n)) arquivos.push(c);
    }
  };
  andar(raiz.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  assert.ok(arquivos.length > 5);
  for (const a of arquivos) assert.ok(!/credenciais/.test(readFileSync(a, 'utf8')), a);
});

test('Bisturi Express: entrega atrasada depois dos alertas da Magalu, fora da contagem de faturados', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-12T12:00:00Z') });
  t.after(() => mock.timers.reset());
  const db = await banco();
  const agora = Date.now();
  await hist(db, 'MGZ-nao', 'Magalu', '2026-12-11', 600, { prazo: '2026-12-11T17:00:00.000Z', faturado: '2026-12-11T12:00:00.000Z' });
  await db.prepare("INSERT INTO rastreio (pedido_id, situacao, atualizado, fonte) VALUES ('MGZ-nao','aguardando',?,'magalu')").bind(iso(agora)).run();
  await db.prepare('INSERT INTO coletas (fonte, quando, ok, registros, erro, ultimo_ok) VALUES (?,?,?,?,?,?)').bind('magalu', iso(agora - 20 * 60000), 1, 1, null, iso(agora - 20 * 60000)).run();
  await hist(db, 'VNC-be', 'Venâncio', '2026-12-09', 600, { prazo: '2026-12-09T20:00:00.000Z', faturado: '2026-12-09T15:00:00.000Z' });
  await db.prepare("INSERT INTO rastreio (pedido_id, situacao, estado, atualizado, fonte, noites_sem_baixa, previsao, nf_emissao) VALUES ('VNC-be','transito','em_entrega',?,'bisturi_express',2,'2026-12-11T02:59:59Z','2026-12-09T15:00:00Z')").bind(iso(agora)).run();
  await hist(db, 'RDM-fat', 'Raia', '2026-12-12', 600, { prazo: '2026-12-12T20:00:00.000Z', faturado: '2026-12-12T11:00:00.000Z' });
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  assert.deepEqual(corpo.pedidos.map((p) => [p.pedido_id, p.situacao]), [['MGZ-nao', 'nao_entregue_agencia'], ['VNC-be', 'be_atrasado'], ['RDM-fat', 'faturado']]);
  assert.equal(corpo.contagem.faturado, 2);
  assert.equal(corpo.contagem.be_atrasado, 1);
  assert.equal(corpo.contagem.be_sem_baixa, 0);
  assert.ok(!corpo.pedidos.some((p) => 'noites_sem_baixa' in p || 'ras_estado' in p || 'fonte' in p));
});

test('devolução: total vira "devolvido" fora das contagens e some depois do prazo; parcial segue com a marca', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-08T15:00:00Z') });
  t.after(() => mock.timers.reset());
  const db = await banco();
  const agora = Date.now();
  const hoje = new Date(agora - 3 * HORA).toISOString().slice(0, 10);
  const ras = (id) => db.prepare('INSERT INTO rastreio (pedido_id, situacao, atualizado) VALUES (?,?,?)').bind(id, 'aguardando', iso(agora)).run();
  const dev = (id, tipo) => db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)').bind(id, tipo, 100, tipo === 'total' ? 100 : 40, iso(agora), iso(agora)).run();
  await hist(db, 'dv', 'AAA', hoje, 600, { prazo: iso(agora + 10 * HORA), faturado: iso(agora - 2 * HORA) });
  await ras('dv'); await dev('dv', 'total');
  await hist(db, 'dv-velho', 'BBB', '2026-03-05', 600, { prazo: '2026-03-05T20:00:00.000Z', faturado: '2026-03-05T12:00:00.000Z' });
  await ras('dv-velho'); await dev('dv-velho', 'total');
  await hist(db, 'pa', 'BBB', '2026-03-05', 600, { prazo: '2026-03-05T20:00:00.000Z', faturado: '2026-03-05T12:00:00.000Z' });
  await ras('pa'); await dev('pa', 'parcial');
  const { corpo } = await pedir(db, '/api/pedidos/despacho', lista);
  const por = Object.fromEntries(corpo.pedidos.map((p) => [p.pedido_id, p]));
  assert.deepEqual(Object.keys(por).sort(), ['dv', 'pa']);
  assert.equal(por.dv.situacao, 'devolvido');
  assert.equal(por.dv.devolucao, 'total');
  assert.equal(por.pa.situacao, 'nao_coletado');
  assert.equal(por.pa.devolucao, 'parcial');
  assert.equal(corpo.contagem.faturado, 1);
  assert.equal(corpo.contagem.nao_coletado, 1);
});
