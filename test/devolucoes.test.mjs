import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devolucaoDoPedido, conferirDevolucoes } from '../coletores/devolucoes.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const saida = (v) => ({ type: 'Output', invoiceNumber: '402037', invoiceValue: v });
const entrada = (v) => ({ type: 'Input', invoiceNumber: 'Solicitado cancelamento', invoiceValue: v, restitutions: { Refund: { value: v } } });
const ped = (id, pacotes) => ({ orderId: id, packageAttachment: { packages: pacotes } });

test('devolucaoDoPedido: total, parcial e nenhuma', () => {
  assert.deepEqual(devolucaoDoPedido(ped('A', [saida(5318), entrada(5318)])), { tipo: 'total', valor_saida: 5318, valor_entrada: 5318 });
  assert.deepEqual(devolucaoDoPedido(ped('B', [saida(3584), entrada(1335)])), { tipo: 'parcial', valor_saida: 3584, valor_entrada: 1335 });
  assert.equal(devolucaoDoPedido(ped('C', [saida(100)])), null);
  assert.equal(devolucaoDoPedido(ped('D', [])), null);
  assert.equal(devolucaoDoPedido({}), null);
});

test('devolucaoDoPedido: todos os itens voltaram é total mesmo sem o frete (casos Raia 21/12)', () => {
  const itens = (...q) => q.map(([i, n, p]) => ({ itemIndex: i, quantity: n, price: p }));
  // RDM-261212569699: 1 item de 13,35 + frete 22,49; a nota de entrada devolve só o item.
  const s1 = { ...saida(3584), items: itens([0, 1, 1335]) };
  const e1 = { ...entrada(1335), items: itens([0, 1, 1335]) };
  assert.deepEqual(devolucaoDoPedido(ped('R1', [s1, e1])), { tipo: 'total', valor_saida: 3584, valor_entrada: 1335 });
  // Parte da quantidade de volta: parcial.
  const e2 = { ...entrada(518), items: itens([0, 2, 259]) };
  assert.equal(devolucaoDoPedido(ped('R2', [{ ...saida(4494), items: itens([0, 3, 259]) }, e2])).tipo, 'parcial');
  // Um de dois itens de volta: parcial; os dois (em duas notas): total.
  const s3 = { ...saida(5000), items: itens([0, 1, 1000], [1, 2, 1500]) };
  assert.equal(devolucaoDoPedido(ped('R3', [s3, { ...entrada(1000), items: itens([0, 1, 1000]) }])).tipo, 'parcial');
  assert.equal(devolucaoDoPedido(ped('R4', [s3, { ...entrada(1000), items: itens([0, 1, 1000]) }, { ...entrada(3000), items: itens([1, 2, 1500]) }])).tipo, 'total');
  // Entrada sem itens: volta à comparação por valor.
  assert.equal(devolucaoDoPedido(ped('R5', [s1, entrada(1335)])).tipo, 'parcial');
});

test('devolucaoDoPedido: sem nota de saída é total; valor ausente conta 0; nota sem type é saída', () => {
  assert.deepEqual(devolucaoDoPedido(ped('E', [entrada(50)])), { tipo: 'total', valor_saida: 0, valor_entrada: 50 });
  assert.equal(devolucaoDoPedido(ped('F', [saida(100), { type: 'Input' }])), null);
  assert.deepEqual(devolucaoDoPedido(ped('G', [{ invoiceValue: 100 }, entrada(40)])), { tipo: 'parcial', valor_saida: 100, valor_entrada: 40 });
});

// ---------- conferência ----------
const AGORA = Date.parse('2026-12-14T18:00:00.000Z');
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

function vtexFalso(pedidos, falhar = []) {
  const chamadas = [];
  return {
    chamadas,
    async get(caminho) {
      chamadas.push(caminho);
      const id = caminho.split('/').pop();
      if (falhar.includes(id)) throw new Error(`GET ${caminho} -> 500`);
      const p = pedidos[id];
      if (!p) throw new Error(`GET ${caminho} -> 404`);
      return structuredClone({ orderId: id, ...p });
    },
  };
}

async function montar() {
  const db = await criarD1Falso();
  const d1 = { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) };
  return { db, d1 };
}
async function rastreio(db, id, extra = {}) {
  const l = { pedido_id: id, situacao: 'aguardando', fonte: 'intelipost', encontrado: 1, finalizado: null, coletado_em: null, nf_emissao: iso(AGORA - 48 * H), atualizado: iso(AGORA), ...extra };
  const cols = Object.keys(l);
  await db.prepare(`INSERT INTO rastreio (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...Object.values(l)).run();
}
async function historico(db, id, dia) {
  await db.prepare('INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado, folga_min) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, 'PGM', dia, iso(AGORA), iso(AGORA), null, 'sem_regra', iso(AGORA), null).run();
}
async function aplicar(db, r) { for (const s of r.sql) db.exec(s); }
const tabela = (db) => db.prepare('SELECT * FROM devolucoes ORDER BY pedido_id').all().then((r) => r.results.map((x) => ({ ...x })));

test('conferirDevolucoes: escolhe quem ainda não saiu e grava total, parcial e sem devolução', async () => {
  const { db, d1 } = await montar();
  await rastreio(db, 'AG-1');
  await rastreio(db, 'PE-1', { situacao: 'pendente' });
  await rastreio(db, 'FO-1', { situacao: 'fora', encontrado: 0 });
  await rastreio(db, 'BE-1', { situacao: 'transito', fonte: 'bisturi_express' });
  await rastreio(db, 'BE-2', { situacao: 'saiu', fonte: 'bisturi_express', coletado_em: iso(AGORA - H) });
  await rastreio(db, 'TR-1', { situacao: 'transito' });
  await rastreio(db, 'EN-1', { situacao: 'entregue', finalizado: iso(AGORA - H) });
  await historico(db, 'HI-1', '2026-12-10');
  await historico(db, 'HI-VELHO', '2026-12-01');
  await historico(db, 'AG-1', '2026-12-12'); // já no rastreio: não duplica
  const pedidos = {
    'AG-1': { packageAttachment: { packages: [saida(100), entrada(100)] } },
    'PE-1': { packageAttachment: { packages: [saida(100), entrada(30)] } },
    'FO-1': { packageAttachment: { packages: [saida(100)] } },
    'BE-1': { packageAttachment: { packages: [saida(200), entrada(200)] } },
    'HI-1': { packageAttachment: { packages: [saida(100)] } },
  };
  const vtex = vtexFalso(pedidos);
  const r = await conferirDevolucoes({ agoraMs: AGORA }, { vtex, d1, log: () => {} });
  assert.deepEqual(vtex.chamadas.map((c) => c.split('/').pop()).sort(), ['AG-1', 'BE-1', 'FO-1', 'HI-1', 'PE-1']);
  assert.deepEqual([r.conferidos, r.total, r.parcial, r.falhas], [5, 2, 1, 0]);
  await aplicar(db, r);
  const t = await tabela(db);
  assert.deepEqual(t.map((x) => [x.pedido_id, x.tipo, x.detectado ? 'sim' : null]), [
    ['AG-1', 'total', 'sim'], ['BE-1', 'total', 'sim'], ['FO-1', null, null], ['HI-1', null, null], ['PE-1', 'parcial', 'sim'],
  ]);
  assert.ok(t.every((x) => x.conferido === iso(AGORA)));
  assert.equal(t.find((x) => x.pedido_id === 'PE-1').valor_entrada, 30);
});

test('conferirDevolucoes: pula total já marcado e conferido há menos de 3 h; mantém detectado; limite com nunca conferidos primeiro', async () => {
  const { db, d1 } = await montar();
  for (const id of ['A', 'B', 'C', 'D']) await rastreio(db, id);
  const ins = (id, tipo, conferido, detectado = null) => db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)')
    .bind(id, tipo, 100, tipo ? 50 : 0, detectado, conferido).run();
  await ins('A', 'total', iso(AGORA - 10 * H), iso(AGORA - 10 * H)); // final: não confere mais
  await ins('B', null, iso(AGORA - H)); // recente: espera
  await ins('C', 'parcial', iso(AGORA - 5 * H), '2026-12-13T10:00:00.000Z'); // vencido: confere de novo
  const pedidos = { C: { packageAttachment: { packages: [saida(100), entrada(60)] } }, D: { packageAttachment: { packages: [saida(100)] } } };
  const vtex = vtexFalso(pedidos);
  const r = await conferirDevolucoes({ agoraMs: AGORA, max: 1 }, { vtex, d1, log: () => {} });
  assert.deepEqual(vtex.chamadas.map((c) => c.split('/').pop()), ['D']); // nunca conferido vem antes de C
  await aplicar(db, r);
  const r2 = await conferirDevolucoes({ agoraMs: AGORA }, { vtex: vtexFalso(pedidos), d1, log: () => {} });
  await aplicar(db, r2);
  const c = (await tabela(db)).find((x) => x.pedido_id === 'C');
  assert.equal(c.tipo, 'parcial');
  assert.equal(c.valor_entrada, 60);
  assert.equal(c.detectado, '2026-12-13T10:00:00.000Z');
});

test('conferirDevolucoes: falha da OMS não grava o pedido; limpa conferidos de mais de 30 dias', async () => {
  const { db, d1 } = await montar();
  await rastreio(db, 'OK-1');
  await rastreio(db, 'ERR-1');
  await db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)')
    .bind('VELHO', 'total', 1, 1, iso(AGORA - 40 * 24 * H), iso(AGORA - 31 * 24 * H)).run();
  const logs = [];
  const r = await conferirDevolucoes({ agoraMs: AGORA }, { vtex: vtexFalso({ 'OK-1': { packageAttachment: { packages: [saida(1)] } } }, ['ERR-1']), d1, log: (m) => logs.push(m) });
  assert.equal(r.falhas, 1);
  await aplicar(db, r);
  assert.deepEqual((await tabela(db)).map((x) => x.pedido_id), ['OK-1']);
});

test('limpeza não apaga devolução total enquanto o pedido ainda está no rastreio', async () => {
  const { db, d1 } = await montar();
  await rastreio(db, 'TOT-VIVO');
  const ins = (id) => db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)')
    .bind(id, 'total', 1, 1, iso(AGORA - 31 * 24 * H), iso(AGORA - 31 * 24 * H)).run();
  await ins('TOT-VIVO');
  await ins('TOT-SUMIU');
  const r = await conferirDevolucoes({ agoraMs: AGORA }, { vtex: vtexFalso({}), d1, log: () => {} });
  await aplicar(db, r);
  assert.deepEqual((await tabela(db)).map((x) => x.pedido_id), ['TOT-VIVO']);
});

test('parcial que vira total ganha nova data de detecção', async () => {
  const { db, d1 } = await montar();
  await rastreio(db, 'P');
  await db.prepare('INSERT INTO devolucoes (pedido_id, tipo, valor_saida, valor_entrada, detectado, conferido) VALUES (?,?,?,?,?,?)')
    .bind('P', 'parcial', 100, 40, '2026-12-01T10:00:00.000Z', iso(AGORA - 5 * H)).run();
  const r = await conferirDevolucoes({ agoraMs: AGORA }, { vtex: vtexFalso({ P: { packageAttachment: { packages: [saida(100), entrada(100)] } } }), d1, log: () => {} });
  await aplicar(db, r);
  const [p] = await tabela(db);
  assert.equal(p.tipo, 'total');
  assert.equal(p.detectado, iso(AGORA));
});
