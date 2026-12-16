import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rodarAmazon, lerArgs } from '../coletores/coletar-amazon.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const AGORA = Date.parse('2026-12-10T15:00:00.000Z');
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const cfg = { fusoHoras: -3, rastreio: { semIntelipost: ['MZN'], amazon: { marketplaceId: 'A2Q3Y263D00KWC' } } };
const PEDIDOS = JSON.parse(readFileSync(new URL('./fixtures/amazon-pedidos.json', import.meta.url), 'utf8')).orders;
const ped = (n) => structuredClone(PEDIDOS[n - 1]);
const id = (n) => `701-0000000-000000${n}`;
const pid = (orderId) => `MZN-${orderId}_DBA`;
const comEstado = (o, detailedStatus, status = 'IN_TRANSIT') => { o.packages = [{ ...o.packages?.[0], packageStatus: { status, detailedStatus } }]; return o; };

function amazonFalsa({ lote = [], individuais = {}, falha = null, esgota = null } = {}) {
  const chamadas = [];
  return {
    chamadas, stats: { consultas: 0, erros429: 0 },
    async buscar(desde, opcoes) {
      chamadas.push(['buscar', desde, opcoes?.prazoMs]);
      if (falha) throw new Error(falha);
      if (esgota) throw Object.assign(new Error('orçamento da Amazon esgotado'), { esgotado: true, parcial: structuredClone(esgota) });
      return structuredClone(lote);
    },
    async pedido(orderId) {
      chamadas.push(['pedido', orderId]);
      const o = individuais[orderId];
      if (o instanceof Error) throw o;
      return o ? structuredClone(o) : null;
    },
  };
}

// despacho: [orderId, {prazo, faturado}]
async function montar({ despacho = [], anteriores = [], ultimoOk = null, db, ...opcoes } = {}) {
  db ??= await criarD1Falso();
  for (const [orderId, d = {}] of despacho) {
    db.exec(`INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado)
      VALUES ('${pid(orderId)}', 'Amazon', '${d.dia ?? '2026-12-09'}', '2026-12-09T10:00:00.000Z', '2026-12-09T10:00:00.000Z',
      ${d.prazo === null ? 'NULL' : `'${d.prazo ?? '2026-12-11T02:59:59.000Z'}'`}, 'marketplace', '${d.faturado ?? '2026-12-10T10:51:15.636Z'}')`);
  }
  for (const a of anteriores) {
    db.exec(`INSERT INTO rastreio (pedido_id, numero_mkt, canal, situacao, estado, consultado, atualizado, encontrado, nf_emissao, finalizado, coletado_em, historico, fonte)
      VALUES ('${a.pedido_id}', 'x', 'Amazon', '${a.situacao}', '${a.estado ?? 'PENDING_PICK_UP'}', '${a.consultado}', '${a.consultado}', 1,
      '${a.nf_emissao ?? '2026-12-10T10:51:15.636Z'}', ${a.finalizado ? `'${a.finalizado}'` : 'NULL'}, ${a.coletado_em ? `'${a.coletado_em}'` : 'NULL'}, '[]', '${a.fonte ?? 'amazon'}')`);
  }
  if (ultimoOk) db.exec(`INSERT INTO coletas (fonte, quando, ok, registros, erro, ultimo_ok) VALUES ('amazon', '${ultimoOk}', 1, 0, NULL, '${ultimoOk}')`);
  const logs = [];
  const amazon = amazonFalsa(opcoes);
  const deps = {
    amazon, cfg: opcoes.cfg ?? cfg, log: (m) => logs.push(m), relogio: () => AGORA,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { db.exec(sql); },
  };
  return { db, deps, amazon, logs };
}
const rodar = (deps, segredos = []) => rodarAmazon({ agoraMs: AGORA, segredos }, deps);
const linhas = (db) => db.prepare("SELECT * FROM rastreio WHERE fonte = 'amazon' ORDER BY pedido_id").all().then((r) => r.results);
const pedidosConferidos = (amazon) => amazon.chamadas.filter((c) => c[0] === 'pedido').map((c) => c[1]);

test('lerArgs exige --config', () => {
  assert.deepEqual(lerArgs(['--config', 'c.json']), { config: 'c.json' });
  assert.throws(() => lerArgs([]), /--config/);
});

test('desligada sem rastreio.amazon', async () => {
  const { deps, amazon, logs } = await montar({ cfg: { fusoHoras: -3, rastreio: { semIntelipost: ['MZN'] } } });
  assert.equal(await rodar(deps), null);
  assert.deepEqual(logs, ['Amazon desligada (sem rastreio.amazon na config).']);
  assert.equal(amazon.chamadas.length, 0);
});

test('grava os pedidos do lote ligados ao despacho', async () => {
  const { db, deps, logs } = await montar({ lote: [ped(1), ped(2), ped(6)], despacho: [[id(1)], [id(2)]] });
  const r = await rodar(deps);
  const l = await linhas(db);
  assert.deepEqual(l.map((x) => x.pedido_id), [pid(id(1)), pid(id(2))]);
  assert.ok(l.every((x) => x.fonte === 'amazon'));
  assert.equal(r.semLigacao, 1);
  assert.match(logs.at(-1), /^Amazon: 3 no lote/);
  const [c] = await db.prepare("SELECT ok, ultimo_ok FROM coletas WHERE fonte = 'amazon'").all().then((x) => x.results);
  assert.equal(c.ok, 1);
});

test('janela usa ultimo_ok - 2h, limitada a 3 dias', async () => {
  let m = await montar({ ultimoOk: '2026-12-10T14:30:00.000Z' });
  await rodar(m.deps);
  assert.equal(m.amazon.chamadas[0][1], '2026-12-10T12:30:00.000Z');
  m = await montar();
  await rodar(m.deps);
  assert.equal(m.amazon.chamadas[0][1], '2026-12-07T15:00:00.000Z');
  m = await montar({ ultimoOk: iso(AGORA - 10 * 24 * H) });
  await rodar(m.deps);
  assert.equal(m.amazon.chamadas[0][1], '2026-12-07T15:00:00.000Z');
});

test('confere o aguardando com prazo hoje que o lote não trouxe', async () => {
  const { db, deps, amazon } = await montar({
    despacho: [[id(1)]],
    anteriores: [{ pedido_id: pid(id(1)), situacao: 'aguardando', consultado: iso(AGORA - 2 * H) }],
    individuais: { [id(1)]: comEstado(ped(1), 'PICKED_UP') },
  });
  await rodar(deps);
  assert.deepEqual(pedidosConferidos(amazon), [id(1)]);
  const [l] = await linhas(db);
  assert.equal(l.situacao, 'transito');
  assert.ok(l.coletado_em);
});

test('não confere o aguardando consultado há menos de 1 h nem o de prazo amanhã', async () => {
  const { deps, amazon } = await montar({
    despacho: [[id(1)], [id(2), { prazo: '2026-12-12T02:59:59.000Z' }]],
    anteriores: [
      { pedido_id: pid(id(1)), situacao: 'aguardando', consultado: iso(AGORA - 0.5 * H) },
      { pedido_id: pid(id(2)), situacao: 'aguardando', consultado: iso(AGORA - 5 * H) },
    ],
  });
  await rodar(deps);
  assert.deepEqual(pedidosConferidos(amazon), []);
});

test('confere no máximo 20, na ordem de prioridade', async () => {
  const ids = (n, pre) => Array.from({ length: n }, (_, i) => `${pre}-${String(i).padStart(2, '0')}`);
  const vencidos = ids(25, '702-0000000-00000');
  let m = await montar({
    despacho: vencidos.map((o, i) => [o, { prazo: iso(Date.parse('2026-12-09T02:59:59.000Z') + (24 - i) * 60_000) }]),
    anteriores: vencidos.map((o) => ({ pedido_id: pid(o), situacao: 'aguardando', consultado: iso(AGORA - 2 * H) })),
  });
  await rodar(m.deps);
  const c = pedidosConferidos(m.amazon);
  assert.equal(c.length, 20);
  assert.deepEqual(c, vencidos.slice(0, 20)); // prazo mais recente primeiro

  const v15 = vencidos.slice(0, 15);
  const novos = ids(10, '703-0000000-00000');
  m = await montar({
    despacho: [...v15.map((o) => [o]), ...novos.map((o, i) => [o, { faturado: iso(AGORA - (10 - i) * H) }])],
    anteriores: v15.map((o) => ({ pedido_id: pid(o), situacao: 'aguardando', consultado: iso(AGORA - 2 * H) })),
  });
  await rodar(m.deps);
  const c2 = pedidosConferidos(m.amazon);
  assert.equal(c2.length, 20);
  assert.deepEqual(new Set(c2.slice(0, 15)), new Set(v15));
  assert.deepEqual(c2.slice(15), novos.slice(0, 5)); // faturado mais antigo primeiro
});

test('vencido sem consulta há 24 h tem vaga reservada (o mais esquecido primeiro, até 5)', async () => {
  const ids = (n, pre) => Array.from({ length: n }, (_, i) => `${pre}-${String(i).padStart(2, '0')}`);
  const recentes = ids(25, '702-0000000-00000'); // prazo de hoje, consultados há 2 h
  const esquecidos = ids(7, '704-0000000-00000'); // prazo antigo, sem consulta há 2–4 dias
  const { amazon } = await (async () => {
    const m = await montar({
      despacho: [
        ...recentes.map((o, i) => [o, { prazo: iso(Date.parse('2026-12-11T02:59:59.000Z') - i * 60_000) }]),
        ...esquecidos.map((o) => [o, { prazo: '2026-12-08T02:59:59.000Z' }]),
      ],
      anteriores: [
        ...recentes.map((o) => ({ pedido_id: pid(o), situacao: 'aguardando', consultado: iso(AGORA - 2 * H) })),
        ...esquecidos.map((o, i) => ({ pedido_id: pid(o), situacao: 'aguardando', consultado: iso(AGORA - (48 + i * 10) * H) })),
      ],
    });
    await rodar(m.deps);
    return m;
  })();
  const c = pedidosConferidos(amazon);
  assert.equal(c.length, 20);
  assert.deepEqual(c.slice(0, 5), esquecidos.slice(2).reverse()); // consulta mais antiga primeiro
  assert.deepEqual(c.slice(5), recentes.slice(0, 15)); // o resto segue o prazo mais recente
});

test('reconsulta trânsito parado há 24 h', async () => {
  const { deps, amazon } = await montar({
    despacho: [[id(2)], [id(3)]],
    anteriores: [
      { pedido_id: pid(id(2)), situacao: 'transito', estado: 'PICKED_UP', consultado: iso(AGORA - 25 * H), coletado_em: '2026-12-09T18:18:00.265Z' },
      { pedido_id: pid(id(3)), situacao: 'transito', estado: 'PICKED_UP', consultado: iso(AGORA - 23 * H), coletado_em: '2026-12-09T18:18:00.265Z' },
    ],
  });
  await rodar(deps);
  assert.deepEqual(pedidosConferidos(amazon), [id(2)]);
});

test('lote incompleto grava o parcial e não avança a janela', async () => {
  const { db, deps, logs } = await montar({ esgota: [ped(1)], despacho: [[id(1)]], ultimoOk: '2026-12-10T14:30:00.000Z' });
  const r = await rodar(deps);
  assert.equal(r.incompleto, true);
  assert.deepEqual((await linhas(db)).map((x) => x.pedido_id), [pid(id(1))]);
  const [c] = await db.prepare("SELECT ok, erro, ultimo_ok FROM coletas WHERE fonte = 'amazon'").all().then((x) => x.results);
  assert.equal(c.ok, 0);
  assert.match(c.erro, /lote incompleto/);
  assert.equal(c.ultimo_ok, '2026-12-10T14:30:00.000Z');
  assert.match(logs.at(-1), /lote incompleto/);
});

test('falha no lote não vaza segredo e não derruba a conferência', async () => {
  const { db, deps, amazon } = await montar({
    falha: 'GET falhou com segredo-xyz no meio',
    despacho: [[id(1)]],
    anteriores: [{ pedido_id: pid(id(1)), situacao: 'aguardando', consultado: iso(AGORA - 2 * H) }],
    individuais: { [id(1)]: comEstado(ped(1), 'PICKED_UP') },
  });
  const r = await rodar(deps, ['segredo-xyz']);
  assert.equal(r.incompleto, true);
  assert.deepEqual(pedidosConferidos(amazon), [id(1)]);
  assert.equal((await linhas(db))[0].situacao, 'transito');
  const [c] = await db.prepare("SELECT ok, erro FROM coletas WHERE fonte = 'amazon'").all().then((x) => x.results);
  assert.equal(c.ok, 0);
  assert.ok(!c.erro.includes('segredo-xyz'));
});

test('limpa linhas da amazon antigas e não toca nas de outra fonte', async () => {
  const velho = iso(AGORA - 31 * 24 * H);
  const { db, deps } = await montar({
    anteriores: [
      { pedido_id: 'MZN-velho_DBA', situacao: 'entregue', consultado: velho, finalizado: velho },
      { pedido_id: 'RDM-velho', situacao: 'entregue', consultado: velho, finalizado: velho, fonte: 'raia' },
    ],
  });
  await rodar(deps);
  const todas = await db.prepare('SELECT pedido_id FROM rastreio ORDER BY pedido_id').all().then((r) => r.results.map((x) => x.pedido_id));
  assert.deepEqual(todas, ['RDM-velho']);
});

test('mantém coletado_em entre rodadas', async () => {
  const m = await montar({ lote: [ped(2)], despacho: [[id(2)]] });
  await rodar(m.deps);
  const [l1] = await linhas(m.db);
  assert.equal(l1.coletado_em, '2026-12-09T18:18:00.265Z');
  const m2 = await montar({ db: m.db, lote: [comEstado(ped(3), 'OUT_FOR_DELIVERY')].map((o) => ({ ...o, orderId: id(2) })) });
  await rodar(m2.deps);
  const [l2] = await linhas(m.db);
  assert.equal(l2.coletado_em, '2026-12-09T18:18:00.265Z');
  assert.equal(l2.situacao, 'saiu');
  assert.equal(JSON.parse(l2.historico).length, 2);
});

test('ignora despacho com mais de 45 dias', async () => {
  const { deps, amazon } = await montar({ despacho: [[id(1), { dia: '2026-10-01' }], [id(2)]] });
  await rodar(deps);
  assert.deepEqual(pedidosConferidos(amazon), [id(2)]);
});

test('vencido com prazo de mais de 7 dias não é conferido; o de hoje vem primeiro', async () => {
  const { deps, amazon } = await montar({
    despacho: [[id(1), { prazo: '2026-12-01T02:59:59.000Z' }], [id(2), { prazo: '2026-12-08T02:59:59.000Z' }], [id(3)]],
    anteriores: [1, 2, 3].map((n) => ({ pedido_id: pid(id(n)), situacao: 'aguardando', consultado: iso(AGORA - 2 * H) })),
  });
  await rodar(deps);
  assert.deepEqual(pedidosConferidos(amazon), [id(3), id(2)]);
});

test('reconsulta problema parado há 24 h', async () => {
  const { deps, amazon } = await montar({
    despacho: [[id(6)]],
    anteriores: [{ pedido_id: pid(id(6)), situacao: 'problema', estado: 'LOST', consultado: iso(AGORA - 25 * H), coletado_em: '2026-12-09T18:18:00.265Z' }],
  });
  await rodar(deps);
  assert.deepEqual(pedidosConferidos(amazon), [id(6)]);
});

test('liga também o pedido da Amazon sem _DBA (envio pela Total Express)', async () => {
  const db = await criarD1Falso();
  db.exec(`INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado)
    VALUES ('MZN-${id(1)}', 'Amazon', '2026-12-09', '2026-12-09T10:00:00.000Z', '2026-12-09T10:00:00.000Z',
    '2026-12-11T02:59:59.000Z', 'marketplace', '2026-12-10T10:51:15.636Z')`);
  const { deps } = await montar({ db, lote: [ped(1)] });
  await rodar(deps);
  assert.deepEqual((await linhas(db)).map((x) => x.pedido_id), [`MZN-${id(1)}`]);
});
