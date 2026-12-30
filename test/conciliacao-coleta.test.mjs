import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diasEntre, diasParaReler, rodar } from '../coletores/coletar-pedidos.mjs';
import { gravarValoresDaRaia } from '../coletores/conciliacao-raia.mjs';
import { carregar, lerArgs } from '../coletores/carregar-conciliacao.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/pedido.json', import.meta.url), 'utf8'));
const cfg = { fusoHoras: -3, faturamento: { comFrete: true, statusExcluidos: ['canceled'] }, canalSite: '1', afiliados: { RRR: 'Raia' }, origens: [], transportadoras: [['Azul', '^azul']], rastreio: { raia: { prefixo: 'RRR', status: [5, 6] } } };
const AGORA = '2026-12-30T15:00:00.000Z';
function pedido(id, criado, packages = [{ type: 'Output', invoiceNumber: '10', courier: 'AZUL 1', issuanceDate: criado, invoiceValue: 100 }]) {
  return Object.assign(structuredClone(fixture), { orderId: id, creationDate: criado, affiliateId: 'RRR', packageAttachment: { packages } });
}
async function montar(pedidos, { falhaConciliacao = false } = {}) {
  const db = await criarD1Falso();
  const sqls = [];
  const logs = [];
  const vtex = { async get(caminho) {
    const u = new URL(caminho, 'http://falso');
    if (u.pathname !== '/api/oms/pvt/orders') return structuredClone(pedidos.find((p) => u.pathname.endsWith(`/${p.orderId}`)));
    if (u.searchParams.has('q')) return { list: [], paging: { pages: 1 } };
    const [, de, ate] = /\[(.+) TO (.+)\]/.exec(u.searchParams.get('f_creationDate'));
    return { list: pedidos.filter((p) => Date.parse(p.creationDate) >= Date.parse(de) && Date.parse(p.creationDate) <= Date.parse(ate)), paging: { pages: 1 } };
  } };
  const deps = {
    vtex, cfg, agora: () => AGORA, esperar: async () => {}, log: (m) => logs.push(m), logErro: (m) => logs.push(m),
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => {
      if (falhaConciliacao && sql.includes('INTO conciliacao')) throw new Error('banco cheio');
      sqls.push(sql); db.exec(sql);
    },
  };
  const ler = async (s) => (await db.prepare(s).all()).results.map((r) => ({ ...r }));
  return { db, deps, sqls, logs, ler };
}

test('a coleta grava a conciliação do mesmo pedido e não regrava o que não mudou', async () => {
  const p = pedido('RRR-1', '2026-12-29T15:00:00Z');
  const { deps, sqls, ler } = await montar([p]);
  await rodar({ dias: 2, hoje: '2026-12-30' }, deps);
  const [l] = await ler('SELECT * FROM conciliacao');
  assert.deepEqual([l.pedido_id, l.nf, l.nf_em, l.grupo, l.total], ['RRR-1', '10', '2026-12-29', 'Entrega pelo canal · Raia', fixture.value]);
  const n = sqls.length;
  await rodar({ dias: 2, hoje: '2026-12-30' }, deps);
  assert.equal(sqls.length, n);
  p.packageAttachment.packages.push({ type: 'Input', invoiceNumber: 'cancelou', invoiceValue: 100 });
  await rodar({ dias: 2, hoje: '2026-12-30' }, deps);
  assert.equal((await ler('SELECT devolucao, motivo_devolucao m FROM conciliacao'))[0].m, 'cancelou');
});

test('falha ao gravar a conciliação não derruba a coleta de pedidos e fica registrada à parte', async () => {
  const { deps, ler, logs } = await montar([pedido('RRR-1', '2026-12-29T15:00:00Z')], { falhaConciliacao: true });
  const r = await rodar({ dias: 2, hoje: '2026-12-30' }, deps);
  assert.equal(r.ok, true);
  assert.equal((await ler('SELECT id FROM pedidos')).length, 1);
  const c = Object.fromEntries((await ler('SELECT fonte, ok FROM coletas')).map((x) => [x.fonte, x.ok]));
  assert.deepEqual(c, { pedidos: 1, 'interno:conciliacao': 0 });
  assert.ok(logs.some((l) => /conciliação de 2026-12-29 não gravada/.test(l)));
});

test('relê 5 dias antigos por vez, os nunca relidos primeiro, e em 9 execuções cobre do 16º ao 60º', async () => {
  const { deps, ler } = await montar([]);
  const vistos = new Set();
  for (let i = 0; i < 9; i++) {
    const dias = await diasParaReler(deps.d1, '2026-12-30');
    assert.equal(dias.length, 5);
    dias.forEach((d) => assert.ok(!vistos.has(d), d));
    await rodar({ dias: 15, hoje: '2026-12-30' }, { ...deps, agora: () => `2026-12-30T15:00:0${i}.000Z` });
    dias.forEach((d) => vistos.add(d));
  }
  assert.equal([...vistos].sort()[0], '2026-11-01');
  assert.equal([...vistos].sort().at(-1), '2026-12-15');
  assert.equal((await ler('SELECT dia FROM conciliacao_dias')).length, 45);
});

const order = (n, liquido = 20.86) => ({ code: n, marketplace_number: String(n), payments: { gross_amount: 51.1, net_amount: liquido }, shipping: { seller_shipping_cost: 23.6 }, items: [{ product_fee: 3.57, freight_service_fee: 3.07 }], customer: { name: 'Zeferino' } });
test('valores da Raia: liga com e sem -01, não liga desmembrado, respeita 6 h e só grava o que mudou', async () => {
  const { deps, ler, sqls } = await montar([]);
  for (const id of ['RRR-1', 'RRR-2-01', 'RRR-3-01', 'RRR-3-02']) {
    await deps.aplicar(`INSERT INTO pedidos (id,dia,criado,status,cancelado,valor,frete,desconto,canal,origem,pagamento,entrega,atualizado) VALUES ('${id}','2026-12-10','x','invoiced',0,1,0,0,'Raia','x','x','entrega','x')`);
  }
  const base = { d1: deps.d1, aplicar: deps.aplicar, prefixo: 'RRR', agoraMs: Date.parse(AGORA) };
  assert.deepEqual(await gravarValoresDaRaia([order(1), order(2, 51.1), order(3), order(4)], base), { gravados: 2, semLigacao: 2, divergentes: 1 });
  assert.deepEqual((await ler('SELECT pedido_id, liquido, diverge FROM conciliacao_canal ORDER BY 1')), [{ pedido_id: 'RRR-1', liquido: 2086, diverge: 0 }, { pedido_id: 'RRR-2-01', liquido: 5110, diverge: 1 }]);
  assert.equal(await gravarValoresDaRaia([order(1)], base), null);
  assert.equal((await gravarValoresDaRaia([order(1)], { ...base, agoraMs: base.agoraMs + 7 * 3_600_000 })).gravados, 0);
  assert.ok(!sqls.join().includes('Zeferino'));
});

test('carga: argumentos, intervalo de dias e status extra da Raia', async () => {
  assert.deepEqual(diasEntre('2026-12-30', '2027-01-01'), ['2026-12-30', '2026-12-31', '2027-01-01']);
  assert.throws(() => lerArgs(['--config', 'c', '--de', '2026-12-02', '--ate', '2026-12-01']), /Uso/);
  const { deps, ler } = await montar([pedido('RRR-1', '2026-12-10T15:00:00Z')]);
  const pedidos = [];
  const raia = { listar: async (s, a, b) => { pedidos.push([s, a, b]); return s === 4 ? [order(1)] : []; } };
  const r = await carregar({ de: '2026-12-01', ate: '2026-12-15' }, { ...deps, raia, agoraMs: Date.parse(AGORA) });
  assert.equal(r.ok, true);
  assert.deepEqual(pedidos.map((p) => p.join(' ')).slice(0, 2), ['5 2026-12-01 2026-12-10', '5 2026-12-11 2026-12-15']);
  assert.equal((await ler('SELECT * FROM conciliacao_canal')).length, 1);
});

test('releitura: um dia antigo que sempre falha não trava os outros e a falha fica registrada', async () => {
  const { deps, ler } = await montar([]);
  const get = deps.vtex.get;
  deps.vtex.get = async (u) => {
    if (decodeURIComponent(u).includes('2026-12-15T03')) throw new Error('listagem fora do ar');
    return get(u);
  };
  const r = await rodar({ dias: 15, hoje: '2026-12-30' }, deps);
  assert.equal(r.ok, true);
  assert.equal((await ler('SELECT dia FROM conciliacao_dias')).length, 5);
  assert.equal((await ler("SELECT ok FROM coletas WHERE fonte = 'interno:conciliacao'"))[0].ok, 0);
  assert.ok(!(await diasParaReler(deps.d1, '2026-12-30')).includes('2026-12-15'));
});
