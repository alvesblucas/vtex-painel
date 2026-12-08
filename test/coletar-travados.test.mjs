import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rodarTravados, lerArgs } from '../coletores/coletar-travados.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const cfg = { fusoHoras: -3, canalSite: '1' };
const AGORA = Date.parse('2026-12-07T15:00:00.000Z'); // segunda 12:00 em Brasília
const HORA = 3_600_000;
const SEGREDOS = ['fulano@exemplo.com', '12345678909', 'Zeferino Quintanilha'];
const iso = (ms) => new Date(ms).toISOString();

function pedido(id, { status = 'handling', criado = iso(AGORA - 3 * HORA), lastChange = criado, canal = '1', itens = [['10', 1]], doc = '12345678909', ...extra } = {}) {
  return {
    orderId: id, status, creationDate: criado, lastChange, salesChannel: canal,
    clientName: 'Zeferino Quintanilha',
    clientProfileData: { email: 'fulano@exemplo.com', document: doc, firstName: 'Zeferino', lastName: 'Quintanilha' },
    items: itens.map(([i, q]) => ({ id: i, quantity: q })),
    ...extra,
  };
}
const faturado = (id, { sla = 'Jadlog', canal = 'delivery', nf = iso(AGORA - 4 * HORA), rastreio = '', ...extra } = {}) => pedido(id, {
  status: 'invoiced', criado: iso(AGORA - 30 * HORA),
  shippingData: { logisticsInfo: [{ selectedSla: sla, selectedDeliveryChannel: canal }] },
  packageAttachment: { packages: [{ issuanceDate: nf, trackingNumber: rastreio }] },
  ...extra,
});

// Listagem da OMS filtrando por status, canal e janela de criação; detalhe por id.
function vtexFalso(pedidos, { semDetalhe = [] } = {}) {
  const chamadas = [];
  return {
    chamadas,
    async get(caminho) {
      chamadas.push(caminho);
      const u = new URL(caminho, 'http://falso');
      if (u.pathname === '/api/oms/pvt/orders') {
        const status = u.searchParams.get('f_status')?.split(',');
        const canal = u.searchParams.get('salesChannelId');
        const [, de, ate] = /\[(.+) TO (.+)\]/.exec(u.searchParams.get('f_creationDate') ?? '[0 TO 9]') ?? [];
        const list = pedidos.filter((p) => (!status || status.includes(p.status)) && (!canal || p.salesChannel === canal)
          && (!de || (p.creationDate >= de && p.creationDate <= ate)))
          .map((p) => ({ orderId: p.orderId, status: p.status, creationDate: p.creationDate, clientName: p.clientName, salesChannel: p.salesChannel }));
        return { list, paging: { pages: 1 } };
      }
      const id = u.pathname.split('/').pop();
      if (semDetalhe.includes(id)) throw new Error(`GET ${u.pathname} -> 500`);
      const achado = pedidos.find((p) => p.orderId === id);
      if (!achado) throw new Error(`GET ${u.pathname} -> 404`);
      return structuredClone(achado);
    },
  };
}

async function montar(vtex, db) {
  db ??= await criarD1Falso();
  const logs = [];
  const deps = {
    vtex, cfg,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { db.exec(sql); },
    feriados: async () => new Set(),
    log: (m) => logs.push(m),
  };
  return { db, deps, logs };
}
const rodar = (deps, agoraMs = AGORA) => rodarTravados({ agoraMs, segredos: SEGREDOS }, deps);
const casos = (db) => db.prepare('SELECT * FROM site_casos ORDER BY pedido_id, tipo').all().then((r) => r.results);

test('lerArgs exige --config', () => {
  assert.deepEqual(lerArgs(['--config', 'c.json']), { config: 'c.json' });
  assert.throws(() => lerArgs([]), /--config/);
});

test('travado em pronto p/ manuseio há 2h úteis vira caso; em manuseio há 2h não', async () => {
  const p1 = pedido('P-01', { status: 'ready-for-handling', lastChange: iso(AGORA - 2 * HORA) });
  const p2 = pedido('P-02', { status: 'handling', lastChange: iso(AGORA - 2 * HORA), doc: '98765432100', itens: [['20', 1]] });
  const { db, deps } = await montar(vtexFalso([p1, p2]));
  await rodar(deps);
  const l = await casos(db);
  assert.equal(l.length, 1);
  assert.equal(l[0].pedido_id, 'P-01');
  assert.equal(l[0].tipo, 'travado');
  assert.equal(l[0].etapa, 'ready-for-handling');
  assert.equal(l[0].horas, 2);
  assert.equal(l[0].desde, iso(AGORA - 2 * HORA));
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='travados'").first()).ok, 1);
});

test('faturado por transportadora sem rastreio vira sem_rastreio; entrega própria vai para resolvidos; Azul só soma', async () => {
  const t = faturado('F-01');
  const e = faturado('F-02', { sla: 'Bisturi Express', doc: '11111111111' });
  const r = faturado('F-03', { sla: 'Retirada', canal: 'pickup-in-point', doc: '22222222222' });
  const a = faturado('F-04', { sla: 'Azul Cargo', doc: '33333333333' });
  const comRastreio = faturado('F-05', { rastreio: 'BR123', doc: '44444444444' });
  const { db, deps } = await montar(vtexFalso([t, e, r, a, comRastreio]));
  await rodar(deps);
  const l = await casos(db);
  assert.deepEqual(l.map((c) => [c.pedido_id, c.tipo, c.etapa, c.frete]), [['F-01', 'sem_rastreio', 'invoiced', 'Jadlog']]);
  const resolvidos = (await db.prepare('SELECT pedido_id FROM site_resolvidos ORDER BY pedido_id').all()).results.map((x) => x.pedido_id);
  assert.deepEqual(resolvidos, ['F-02', 'F-03', 'F-05']);
  assert.equal((await db.prepare("SELECT valor FROM site_resumo WHERE chave='azul'").first()).valor, 1);
});

test('faturado já em site_resolvidos não é aberto de novo', async () => {
  const e = faturado('F-02', { sla: 'Bisturi Express' });
  const vtex = vtexFalso([e]);
  const { deps, db } = await montar(vtex);
  await rodar(deps);
  vtex.chamadas.length = 0;
  await rodar(deps, AGORA + HORA);
  assert.equal(vtex.chamadas.filter((c) => c.endsWith('/F-02')).length, 0);
  assert.equal((await casos(db)).length, 0);
});

test('dois pedidos do mesmo CPF com os mesmos itens em 3h viram 2 linhas duplicado com o mesmo grupo', async () => {
  const a = pedido('D-01', { criado: iso(AGORA - 5 * HORA) });
  const b = pedido('D-02', { criado: iso(AGORA - 2 * HORA) });
  const { db, deps } = await montar(vtexFalso([a, b]));
  await rodar(deps);
  const dup = (await casos(db)).filter((c) => c.tipo === 'duplicado');
  assert.deepEqual(dup.map((c) => [c.pedido_id, c.grupo, c.minutos]), [['D-01', 'D-01+D-02', 180], ['D-02', 'D-01+D-02', 180]]);
});

test('pedido de outro canal não entra', async () => {
  const p = pedido('C-01', { status: 'ready-for-handling', lastChange: iso(AGORA - 2 * HORA), canal: '2' });
  const { db, deps } = await montar(vtexFalso([p]));
  await rodar(deps);
  assert.equal((await casos(db)).length, 0);
});

test('detalhe que falha mantém o caso da coleta anterior; os demais são substituídos', async () => {
  const p1 = pedido('P-01', { status: 'ready-for-handling', lastChange: iso(AGORA - 2 * HORA) });
  const p2 = pedido('P-02', { status: 'ready-for-handling', lastChange: iso(AGORA - 2 * HORA), doc: '98765432100', itens: [['20', 1]] });
  const p3 = pedido('P-03', { status: 'ready-for-handling', lastChange: iso(AGORA - 2 * HORA), doc: '55555555555', itens: [['30', 1]] });
  const { db, deps } = await montar(vtexFalso([p1, p2, p3]));
  await rodar(deps);
  const p2Andou = { ...p2, status: 'invoiced' };
  const { deps: deps2 } = await montar(vtexFalso([p1, p2Andou, p3], { semDetalhe: ['P-01'] }), db);
  await rodar(deps2, AGORA + 10 * 60_000);
  const ids = (await casos(db)).map((c) => c.pedido_id);
  assert.deepEqual(ids, ['P-01', 'P-03']);
});

test('mais da metade dos detalhes falhando registra coleta ok=0 e lança', async () => {
  const p1 = pedido('P-01', { status: 'ready-for-handling' });
  const p2 = pedido('P-02', { status: 'ready-for-handling', doc: '98765432100' });
  const { db, deps } = await montar(vtexFalso([p1, p2], { semDetalhe: ['P-01', 'P-02'] }));
  await assert.rejects(rodar(deps), /falharam/);
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='travados'").first()).ok, 0);
});

test('nada pessoal no banco nem no log', async () => {
  const p1 = pedido('P-01', { status: 'ready-for-handling', lastChange: iso(AGORA - 2 * HORA) });
  const d1 = pedido('D-01', { criado: iso(AGORA - 5 * HORA), itens: [['77', 2]] });
  const d2 = pedido('D-02', { criado: iso(AGORA - 2 * HORA), itens: [['77', 2]] });
  const { db, deps, logs } = await montar(vtexFalso([p1, d1, d2, faturado('F-01')]));
  await rodar(deps);
  const tudo = JSON.stringify(await Promise.all(['site_casos', 'site_resolvidos', 'site_resumo', 'coletas']
    .map((t) => db.prepare(`SELECT * FROM ${t}`).all())));
  for (const s of SEGREDOS) {
    assert.ok(!tudo.includes(s), `banco contém ${s}`);
    assert.ok(!logs.join('\n').includes(s), `log contém ${s}`);
  }
});

test('conferidos com mais de 30 dias são apagados; os novos ficam', async () => {
  const { db, deps } = await montar(vtexFalso([]));
  await db.prepare('INSERT INTO site_conferidos (chave, quem, quando) VALUES (?,?,?), (?,?,?)')
    .bind('V-01:handling', 'a@x.com', iso(AGORA - 31 * 24 * HORA), 'N-01:handling', 'a@x.com', iso(AGORA - 2 * 24 * HORA)).run();
  await rodar(deps);
  const chaves = (await db.prepare('SELECT chave FROM site_conferidos').all()).results.map((r) => r.chave);
  assert.deepEqual(chaves, ['N-01:handling']);
});
